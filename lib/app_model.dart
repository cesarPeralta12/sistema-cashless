/// Lógica de la app: sesión, evento, lectura de manillas, cobro, recarga, canje de entradas y registro de chips.
/// Modo sin internet: el saldo firmado vive en el chip; las operaciones se guardan en una cola y se suben al volver la red.
library;

import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:nfc_manager/nfc_manager.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';

import 'api.dart';
import 'chip.dart';
import 'modelo.dart';
import 'sonido.dart';

enum Pantalla { cargando, servidor, ingreso, evento, inicio }

/// Pestañas, en este orden: Ingreso (manillas y entradas), Recarga (cajas) y Cobro (puntos de consumo).
enum Seccion { ingreso, recarga, cobro }

/// Lo que identificó a la manilla: su chip (uid y la etiqueta, para grabarla) o su código (QR o escrito).
class Lectura {
  Lectura({this.uid, this.cod, this.tag});
  final String? uid, cod;
  final NfcTag? tag;
}

/// Se espera que el cliente acerque su manilla; al leerla se ejecuta la acción.
class Espera {
  Espera(this.titulo, this.detalle, this.accion, {this.conCodigo = true});
  final String titulo, detalle;
  final bool conCodigo;
  final Future<void> Function(Lectura) accion;
}

class Registro {
  Registro(this.cod, this.ok, this.texto);
  final String cod, texto;
  final bool ok;
}

class Serie {
  Serie(this.siguiente, [this.hechos = const []]);
  final int siguiente;
  final List<Registro> hechos;
}

/// Resultado de una operación. Si "reintentar" no es nulo, no sabemos si se registró: se reintenta con el mismo id.
class Resultado {
  Resultado(this.ok, this.titulo, this.lineas, {this.reintentar});
  final bool ok;
  final String titulo;
  final List<String> lineas;
  final VoidCallback? reintentar;
}

class AppModel extends ChangeNotifier {
  AppModel(this._prefs) : api = Api(_prefs) {
    _cola = _leerLista('cola');
    conflictos = _leerLista('conflictos');
    _reloj = Timer.periodic(const Duration(seconds: 20), (_) {
      if (yo != null && (_cola.isNotEmpty || sinRed)) sincronizar();
    });
  }
  final SharedPreferences _prefs;
  final Api api;
  final sonido = Sonido();
  final _uuid = const Uuid();
  Timer? _reloj;

  Pantalla pantalla = Pantalla.cargando;
  Seccion seccion = Seccion.ingreso;
  List<Usuario> usuarios = [];
  Usuario? yo;
  Estado? estado;
  Espera? espera;
  bool leyendo = false;
  Resultado? resultado;
  Manilla? manilla;
  String? aviso;
  bool ocupado = false;
  bool hayNfc = true;
  Serie? serie;
  bool _procesando = false;

  /// Sin conexión con el servidor (se trabaja con lo guardado en el celular y en los chips).
  bool sinRed = false;
  List<Map<String, dynamic>> _cola = [];
  List<Map<String, dynamic>> conflictos = [];
  bool _sincronizando = false;
  int get pendientes => _cola.length;

  /// Lo pone la interfaz: abre la cámara y devuelve el texto del QR (o null si se cancela).
  Future<String?> Function()? escanear;

  String get moneda => estado?.moneda ?? 'Bs';
  void _n() => notifyListeners();

  @override
  void dispose() {
    _reloj?.cancel();
    super.dispose();
  }

  void set(void Function() f) {
    f();
    _n();
  }

  // ---------- almacenamiento local ----------
  List<Map<String, dynamic>> _leerLista(String k) {
    try {
      return (jsonDecode(_prefs.getString(k) ?? '[]') as List).map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (_) {
      return [];
    }
  }

  void _guardarCola() {
    _prefs.setString('cola', jsonEncode(_cola));
    _prefs.setString('conflictos', jsonEncode(conflictos));
  }

  /// Trae el estado del servidor y guarda una copia liviana (sin manillas ni movimientos) para trabajar sin red.
  Future<Estado> _traerEstado() async {
    final j = await api.get('estado');
    final liviano = Map<String, dynamic>.from(j)..removeWhere((k, _) => const {'manillas', 'movs', 'turnos', 'usuarios', 'resumen'}.contains(k));
    _prefs.setString('estado_cache', jsonEncode(liviano));
    sinRed = false;
    return Estado.de(j);
  }

  Estado? _estadoGuardado() {
    final s = _prefs.getString('estado_cache');
    if (s == null) return null;
    try {
      return Estado.de(jsonDecode(s) as Map<String, dynamic>);
    } catch (_) {
      return null;
    }
  }

  String _huella(String sal, String clave) => sha256.convert(utf8.encode('$sal|$clave')).toString();

  /// Tras un ingreso con internet se guarda una huella de la clave: permite volver a entrar sin red en este celular.
  void _recordarIngreso(Usuario u, String clave) {
    final r = Random.secure();
    final sal = List.generate(16, (_) => r.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
    _prefs.setString('cred_${u.id}', jsonEncode({'id': u.id, 'nombre': u.nombre, 'rol': u.rol, 'sal': sal, 'h': _huella(sal, clave)}));
  }

  void _recordarYo() {
    final u = yo;
    if (u != null) _prefs.setString('yo_cache', jsonEncode({'id': u.id, 'nombre': u.nombre, 'rol': u.rol}));
  }

  Usuario? _yoGuardado() {
    try {
      final j = jsonDecode(_prefs.getString('yo_cache') ?? '') as Map<String, dynamic>;
      return Usuario('${j['id']}', '${j['nombre']}', '${j['rol']}');
    } catch (_) {
      return null;
    }
  }

  // ---------- trabajo con el servidor ----------
  Future<void> _trabajo<T>(Future<T> Function() accion, [void Function(T)? listo]) async {
    if (ocupado) return;
    ocupado = true;
    _n();
    try {
      final r = await accion();
      listo?.call(r);
    } on ApiError catch (e) {
      if (e.status == 401) {
        _salirLocal();
      } else if (e.elegirEvento) {
        _irAElegirEvento();
      }
      if (e.red) sinRed = true;
      aviso = e.red ? 'Sin internet: esta acción necesita conexión. Cobros y recargas con manilla sí funcionan.' : e.message;
    } catch (e) {
      aviso = '$e';
    } finally {
      ocupado = false;
      _n();
    }
  }

  Future<void> iniciar() async {
    pantalla = Pantalla.cargando;
    _n();
    try {
      if (api.conSesion) {
        await _cargarYo();
        pantalla = _trasIngreso();
        _n();
        sincronizar();
      } else {
        await _cargarUsuarios();
      }
    } on ApiError catch (e) {
      if (e.status == 401) {
        await _cargarUsuarios();
      } else if (e.red && _entrarSinRed(_yoGuardado())) {
        _n();
      } else {
        aviso = e.message;
        pantalla = Pantalla.servidor;
        _n();
      }
    }
  }

  /// Entra con lo guardado en el celular (usuario y estado del evento).
  bool _entrarSinRed(Usuario? u) {
    final e = _estadoGuardado();
    if (u == null || e == null || e.evento == null) return false;
    yo = u;
    estado = e;
    sinRed = true;
    _elegirSeccion();
    pantalla = Pantalla.inicio;
    return true;
  }

  Future<void> _cargarUsuarios() async {
    try {
      final a = await api.getLista('usuarios');
      _prefs.setString('usuarios_cache', jsonEncode(a));
      _ponerUsuarios(a);
      pantalla = Pantalla.ingreso;
    } on ApiError catch (e) {
      final guardados = _prefs.getString('usuarios_cache');
      if (e.red && guardados != null) {
        sinRed = true;
        _ponerUsuarios(jsonDecode(guardados) as List);
        pantalla = Pantalla.ingreso;
      } else {
        aviso = e.message;
        pantalla = Pantalla.servidor;
      }
    }
    _n();
  }

  void _ponerUsuarios(List a) {
    final roles = {...Roles.cobrar, ...Roles.recargar, ...Roles.manillas};
    usuarios = a
        .cast<Map>()
        .where((u) => u['activo'] == true && roles.contains(u['rol']))
        .map((u) => Usuario('${u['id']}', '${u['nombre']}', '${u['rol']}', pin: u['pin'] == true))
        .toList();
  }

  Future<void> _cargarYo() async {
    final u = await api.get('yo');
    yo = Usuario('${u['id']}', '${u['nombre']}', '${u['rol']}');
    _recordarYo();
    estado = await _traerEstado();
    _elegirSeccion();
  }

  void _elegirSeccion() {
    final rol = yo!.rol;
    seccion = (rol == 'admin' || Roles.manillas.contains(rol))
        ? Seccion.ingreso
        : Roles.recargar.contains(rol)
            ? Seccion.recarga
            : Seccion.cobro;
  }

  Pantalla _trasIngreso() => estado?.evento == null ? Pantalla.evento : Pantalla.inicio;

  Future<void> _irAElegirEvento() async {
    try {
      estado = await _traerEstado();
    } catch (_) {}
    pantalla = Pantalla.evento;
    _n();
  }

  List<Seccion> get secciones {
    final r = yo?.rol ?? '';
    return [
      if (Roles.manillas.contains(r)) Seccion.ingreso,
      if (Roles.recargar.contains(r)) Seccion.recarga,
      if (Roles.cobrar.contains(r)) Seccion.cobro,
    ];
  }

  void cambiarEvento() {
    if (_cola.isNotEmpty) {
      set(() => aviso = 'Hay $pendientes operaciones sin subir. Conéctate a internet antes de cambiar de evento.');
      return;
    }
    _trabajo(() async => estado = await _traerEstado(), (_) => pantalla = Pantalla.evento);
  }

  void elegirEvento(Evento ev) => _trabajo(() async {
        await api.post('sesion/evento', {'id': ev.id});
        estado = await _traerEstado();
        manilla = null;
      }, (_) => pantalla = _trasIngreso());

  void refrescar() => _trabajo(() async {
        estado = await _traerEstado();
        await sincronizar();
      });

  void guardarServidor(String url) {
    api.servidor = url;
    api.olvidarSesion();
    iniciar();
  }

  void ingresar(Usuario u, String clave) {
    if (ocupado) return;
    ocupado = true;
    _n();
    () async {
      try {
        await api.post('login', {'usuario': u.id, 'clave': clave});
        _recordarIngreso(u, clave);
        await _cargarYo();
        pantalla = _trasIngreso();
        sincronizar();
      } on ApiError catch (e) {
        if (e.red) {
          // Sin internet: se acepta si coincide con la huella del último ingreso con red en este celular.
          final s = _prefs.getString('cred_${u.id}');
          final j = s == null ? null : jsonDecode(s) as Map<String, dynamic>;
          if (j == null) {
            aviso = 'Sin internet. Este usuario nunca entró con internet en este celular: la primera vez necesita conexión.';
          } else if (_huella('${j['sal']}', clave) != j['h']) {
            aviso = 'Clave incorrecta.';
          } else if (!_entrarSinRed(Usuario('${j['id']}', '${j['nombre']}', '${j['rol']}'))) {
            aviso = 'Sin internet y sin datos del evento guardados. Entra una vez con internet.';
          } else {
            _recordarYo();
          }
        } else {
          aviso = e.message;
        }
      } catch (e) {
        aviso = '$e';
      } finally {
        ocupado = false;
        _n();
      }
    }();
  }

  void salir() {
    if (_cola.isNotEmpty) {
      set(() => aviso = 'Hay $pendientes operaciones sin subir al servidor. Conéctate a internet y espera a que se suban antes de salir.');
      return;
    }
    _trabajo(() async {
      try {
        await api.post('logout');
      } catch (_) {}
    }, (_) => _salirLocal());
  }

  void _salirLocal() {
    api.olvidarSesion();
    _prefs.remove('yo_cache');
    yo = null;
    serie = null;
    espera = null;
    manilla = null;
    _cargarUsuarios();
  }

  // ---------- cola sin internet ----------
  void _encolar(String ruta, Map<String, dynamic> body) {
    _cola.add({'ruta': ruta, 'body': body, 't': DateTime.now().millisecondsSinceEpoch});
    _guardarCola();
    sincronizar();
  }

  /// Sube las operaciones pendientes en orden. Si el servidor rechaza una, pasa a «conflictos» para revisarla.
  Future<void> sincronizar() async {
    if (_sincronizando) return;
    _sincronizando = true;
    try {
      if (_cola.isEmpty && sinRed) {
        try {
          estado = await _traerEstado();
        } catch (_) {}
      }
      while (_cola.isNotEmpty) {
        final op = _cola.first;
        try {
          await api.post('${op['ruta']}', Map<String, dynamic>.from(op['body'] as Map));
          sinRed = false;
        } on ApiError catch (e) {
          if (e.red) {
            sinRed = true;
            break;
          }
          if (e.status == 401) {
            aviso = 'La sesión venció: entra de nuevo con internet para subir $pendientes operaciones pendientes.';
            break;
          }
          conflictos.add({...op, 'error': e.message});
        }
        _cola.removeAt(0);
        _guardarCola();
      }
    } finally {
      _sincronizando = false;
      _n();
    }
  }

  void borrarConflictos() => set(() {
        conflictos = [];
        _guardarCola();
      });

  // ---------- lectura de manillas ----------
  void pedirManilla(String titulo, String detalle, Future<void> Function(Lectura) accion, {bool conCodigo = true}) {
    resultado = null;
    espera = Espera(titulo, detalle, accion, conCodigo: conCodigo);
    _n();
  }

  void cancelarEspera() {
    if (!_procesando) set(() => espera = null);
  }

  /// Llega desde el lector NFC.
  void alLeerChip(NfcTag tag) {
    final uid = uidDe(tag);
    if (uid == null) return;
    if (serie != null && espera == null) {
      _registrarEnSerie(tag, uid);
      return;
    }
    _procesar(Lectura(uid: uid, tag: tag));
  }

  /// QR escaneado o código escrito a mano.
  void alLeerCodigo(String texto) {
    final cod = codDeQr(texto);
    if (cod == null) {
      set(() => aviso = 'Ese QR no es de una manilla.');
      return;
    }
    if (espera?.conCodigo != true) return;
    _procesar(Lectura(cod: cod));
  }

  Future<void> _procesar(Lectura l) async {
    final e = espera;
    if (e == null || _procesando) return;
    _procesando = true;
    leyendo = true;
    sonido.detectado();
    _n();
    try {
      await e.accion(l);
      espera = null;
      if (resultado?.ok == true) sonido.ok();
      if (resultado?.ok == false) sonido.error();
    } on ApiError catch (x) {
      espera = null;
      if (x.status == 401) {
        _salirLocal();
      } else if (x.elegirEvento) {
        _irAElegirEvento();
      }
      if (x.red) sinRed = true;
      resultado ??= Resultado(false, 'No se pudo completar', [x.message]);
      sonido.error();
    } catch (x) {
      espera = null;
      resultado = Resultado(false, 'No se pudo completar', ['$x']);
      sonido.error();
    } finally {
      leyendo = false;
      _procesando = false;
      _n();
    }
  }

  /// Datos de la manilla leída. Por código: la ficha si el perfil puede verla; si no, solo el código.
  Future<Map<String, dynamic>> _manillaDe(Lectura l) async {
    if (l.cod != null) {
      try {
        return await api.get('manillas/${l.cod}');
      } on ApiError catch (e) {
        if (e.status == 403) return {'cod': l.cod};
        rethrow;
      }
    }
    return api.get('chip/${l.uid}');
  }

  // ---------- datos en el chip ----------
  List<int>? get _clave {
    final h = estado?.chipClave ?? '';
    if (h.length < 32) return null;
    return [for (var i = 0; i + 1 < h.length; i += 2) int.parse(h.substring(i, i + 2), radix: 16)];
  }

  int get _eventoId => estado?.evento?.id ?? 0;

  /// Datos firmados del chip. null si el chip aún no tiene bloque. Error si está manipulado, es de otro evento o es una copia vieja.
  DatosChip? _datosDe(Lectura l) {
    final tag = l.tag, clave = _clave;
    if (tag == null || clave == null) return null;
    final b = bloqueDe(tag);
    if (b == null) return null;
    final d = DatosChip.de(b, clave, l.uid!);
    if (d == null) throw ApiError('Los datos del chip no son válidos (modificados, copiados de otro chip o de otro evento).');
    if (d.evento != _eventoId) throw ApiError('Esta manilla es de otro evento.');
    final visto = _prefs.getInt('cont_${d.cod}');
    if (visto != null && d.contador < visto && visto - d.contador < 30000) {
      throw ApiError('El chip tiene datos más viejos que los que ya vio este celular (posible copia). No se usa: revisa la manilla con un supervisor.');
    }
    return d;
  }

  /// Graba la nueva versión de los datos en el chip. Devuelve el motivo si falló.
  Future<String?> _grabar(Lectura l, DatosChip d) async {
    final clave = _clave;
    if (l.tag == null || clave == null) return 'sin clave del evento';
    final url = await _enlaceDe(d.cod);
    final err = await grabarDatos(l.tag!, d.bytes(clave, l.uid!), url: url);
    if (err == null) _prefs.setInt('cont_${d.cod}', d.contador);
    return err;
  }

  int _centavos(double v) => (v * 100).round();
  double _unidades(int c) => c / 100;

  /// Primera vez que se ve el chip con internet: se le graba lo que dice el servidor. Si ya tiene datos, se ajusta solo
  /// el estado (activación, bloqueo): el saldo del chip manda porque puede llevar operaciones sin subir.
  Future<DatosChip?> _ajustarChip(Lectura l, Map<String, dynamic> srv, DatosChip? d) async {
    if (l.tag == null || _clave == null || srv['est'] == null) return d;
    final est = '${srv['est']}';
    final saldoSrv = _centavos(num0(srv['saldo']));
    DatosChip? nuevo;
    if (d == null) {
      nuevo = DatosChip(evento: _eventoId, cod: '${srv['cod']}', saldo: saldoSrv, est: est, contador: 1);
    } else if (d.est == 'Disponible' && est != 'Disponible') {
      nuevo = d.con(saldo: saldoSrv, est: est);
    } else if (d.est != est) {
      nuevo = d.con(est: est);
    }
    if (nuevo == null) return d;
    return await _grabar(l, nuevo) == null ? nuevo : d;
  }

  /// Puntos donde puedo operar: del tipo pedido, abiertos y (si tengo puntos asignados) solo los míos.
  List<String> misPuntos(String tipo) {
    final e = estado;
    if (e == null) return [];
    final id = yo?.id;
    final delTipo = e.puntosInfo.where((p) => p.tipo == tipo && p.abierto);
    if (yo?.rol == 'admin') return delTipo.map((p) => p.nombre).toList();
    final asignado = e.puntosInfo.any((p) => p.operadores.contains(id));
    return (asignado ? delTipo.where((p) => p.operadores.contains(id)) : delTipo).map((p) => p.nombre).toList();
  }

  /// Con internet, el servidor confirma el estado de la manilla (por si la bloquearon) y se corrige el chip.
  Future<DatosChip> _confirmarConServidor(Lectura l, DatosChip d) async {
    if (sinRed) return d;
    try {
      return await _ajustarChip(l, await _manillaDe(l), d) ?? d;
    } on ApiError catch (e) {
      if (e.red) sinRed = true;
      return d;
    }
  }

  // ---------- cobro ----------
  void cobrar(String punto, Map<int, int> items, double? monto) {
    final idem = _uuid.v4();
    pedirManilla('Acerca la manilla', monto != null ? 'Cobro de ${dinero(moneda, monto)} en $punto' : 'Cobro en $punto', (l) async {
      final d = _datosDe(l);
      if (d != null) {
        await _cobrarConChip(l, await _confirmarConServidor(l, d), punto, items, monto, idem);
        return;
      }
      if (sinRed && l.tag != null) {
        throw ApiError('Sin internet y esta manilla aún no tiene su saldo grabado en el chip. Necesita pasar una vez con internet.');
      }
      final srv = await _manillaDe(l);
      await _enviarCobro('${srv['cod']}', punto, items, monto, idem, l);
    });
  }

  Future<void> _cobrarConChip(Lectura l, DatosChip d, String punto, Map<int, int> items, double? monto, String idem) async {
    if (d.est != 'Activa') {
      resultado = Resultado(false, 'Rechazado', ['Manilla #${d.cod} ${d.est.toLowerCase()}.']);
      return;
    }
    final precios = {for (final p in estado?.productos ?? const <Producto>[]) p.id: p.precio};
    final total = items.isNotEmpty ? items.entries.fold<int>(0, (a, e) => a + _centavos(precios[e.key] ?? 0) * e.value) : _centavos(monto ?? 0);
    if (total <= 0) throw ApiError('El monto no es válido.');
    if (d.saldo < total) {
      resultado = Resultado(false, 'Saldo insuficiente', ['Manilla #${d.cod}', 'Saldo: ${dinero(moneda, _unidades(d.saldo))}']);
      return;
    }
    final nuevo = d.con(saldo: d.saldo - total);
    final err = await _grabar(l, nuevo);
    if (err != null) {
      resultado = Resultado(false, 'No se cobró', ['No se pudo grabar el chip: $err.', 'Vuelve a acercar la manilla y no la retires hasta el sonido.']);
      return;
    }
    final body = <String, dynamic>{'cod': d.cod, 'punto': punto, 'idem': idem, 'offline': true};
    if (items.isNotEmpty) {
      body['items'] = items.entries.map((e) => {'id': e.key, 'cant': e.value}).toList();
    } else {
      body['monto'] = monto;
    }
    _encolar('cobros', body);
    resultado = Resultado(true, 'Pago aprobado', [
      'Manilla #${d.cod}',
      'Cobrado: ${dinero(moneda, _unidades(total))}',
      'Saldo: ${dinero(moneda, _unidades(nuevo.saldo))}',
      if (sinRed) 'Sin internet: se subirá al volver la conexión.',
    ]);
  }

  Future<void> _enviarCobro(String cod, String punto, Map<int, int> items, double? monto, String idem, [Lectura? l]) async {
    final body = <String, dynamic>{'cod': cod, 'punto': punto, 'idem': idem};
    if (items.isNotEmpty) {
      body['items'] = items.entries.map((e) => {'id': e.key, 'cant': e.value}).toList();
    } else {
      body['monto'] = monto;
    }
    try {
      final r = await api.post('cobros', body);
      final antes = num0(r['antes']), saldo = num0(r['saldo']);
      // Primera vez con este chip: se le graba el saldo para que funcione sin internet.
      if (l != null) await _ajustarChip(l, {'cod': cod, 'est': 'Activa', 'saldo': saldo}, null);
      resultado = Resultado(true, 'Pago aprobado', ['Manilla #$cod', 'Cobrado: ${dinero(moneda, antes - saldo)}', 'Saldo: ${dinero(moneda, saldo)}']);
      try {
        estado = await _traerEstado();
      } catch (_) {}
    } on ApiError catch (e) {
      if (e.red) sinRed = true;
      resultado = e.red
          ? Resultado(false, 'Sin respuesta del servidor', ['No sabemos si el cobro se registró.', 'Pulsa «Reintentar»: si ya se cobró, no se cobrará de nuevo.'],
              reintentar: () => _trabajo(() => _enviarCobro(cod, punto, items, monto, idem)))
          : Resultado(false, 'Rechazado', [e.message]);
    }
  }

  // ---------- recarga ----------
  void recargar(double monto, String metodo, String? punto) {
    final idem = _uuid.v4();
    pedirManilla('Acerca la manilla', 'Recarga de ${dinero(moneda, monto)} · $metodo${punto != null ? ' · $punto' : ''}', (l) async {
      final d0 = _datosDe(l);
      if (d0 != null) {
        final d = await _confirmarConServidor(l, d0);
        if (d.est != 'Activa') {
          resultado = Resultado(false, 'Rechazada', ['La manilla #${d.cod} no está activa (${d.est.toLowerCase()}).']);
          return;
        }
        final nuevo = d.con(saldo: d.saldo + _centavos(monto));
        final err = await _grabar(l, nuevo);
        if (err != null) {
          resultado = Resultado(false, 'No se recargó', ['No se pudo grabar el chip: $err.', 'Vuelve a acercar la manilla y no la retires hasta el sonido.']);
          return;
        }
        _encolar('recargas', {'cod': d.cod, 'monto': monto, 'metodo': metodo, 'idem': idem, if (punto != null) 'punto': punto});
        resultado = Resultado(true, 'Recarga registrada', [
          'Manilla #${d.cod}',
          '${dinero(moneda, _unidades(d.saldo))} → ${dinero(moneda, _unidades(nuevo.saldo))}',
          if (sinRed) 'Sin internet: se subirá al volver la conexión.',
        ]);
        return;
      }
      if (sinRed && l.tag != null) {
        throw ApiError('Sin internet y esta manilla aún no tiene su saldo grabado en el chip. Necesita pasar una vez con internet.');
      }
      final cod = '${(await _manillaDe(l))['cod']}';
      await _enviarRecarga(cod, monto, metodo, punto, idem, l);
    });
  }

  Future<void> _enviarRecarga(String cod, double monto, String metodo, String? punto, String idem, [Lectura? l]) async {
    try {
      final r = await api.post('recargas', {'cod': cod, 'monto': monto, 'metodo': metodo, 'idem': idem, if (punto != null) 'punto': punto});
      if (l != null) await _ajustarChip(l, {'cod': cod, 'est': 'Activa', 'saldo': r['saldo']}, null);
      resultado = Resultado(true, 'Recarga registrada', ['Manilla #$cod', '${dinero(moneda, num0(r['antes']))} → ${dinero(moneda, num0(r['saldo']))}']);
    } on ApiError catch (e) {
      if (e.red) sinRed = true;
      resultado = e.red
          ? Resultado(false, 'Sin respuesta del servidor', ['No sabemos si la recarga se registró.', 'Pulsa «Reintentar»: si ya se cargó, no se cargará de nuevo.'],
              reintentar: () => _trabajo(() => _enviarRecarga(cod, monto, metodo, punto, idem)))
          : Resultado(false, 'Rechazada', [e.message]);
    }
  }

  // ---------- manillas ----------
  final Map<String, String> _claves = {};

  /// Enlace de consulta de saldo de una manilla (el mismo que lleva su QR impreso).
  Future<String?> _enlaceDe(String cod) async {
    var k = _claves[cod];
    if (k == null) {
      if (sinRed) return null;
      try {
        final n = int.parse(cod);
        final a = await api.getLista('etiquetas?desde=$n&hasta=$n');
        k = '${a.first['clave']}';
        _claves[cod] = k;
      } catch (_) {
        return null;
      }
    }
    return '${api.servidor}/saldo.html?c=$cod&k=$k';
  }

  void vincular(String cod) {
    final c = codDeQr(cod.trim()) ?? cod.trim();
    pedirManilla('Acerca el chip', 'Se vinculará a la manilla #$c', conCodigo: false, (l) async {
      final tag = l.tag;
      if (tag == null) return;
      final r = await api.post('manillas/$c/chip', {'uid': l.uid});
      final url = await _enlaceDe(c);
      final grabado = url == null ? 'sin enlace' : await grabarEnlace(tag, url);
      var datos = false;
      try {
        datos = await _ajustarChip(l, await api.get('manillas/$c'), null) != null;
      } catch (_) {}
      resultado = Resultado(true, 'Chip vinculado', [
        'Manilla #${r['cod']}',
        'Chip ${l.uid}',
        grabado == null ? 'Enlace de saldo grabado en el chip' : 'No se grabó el enlace: $grabado',
        if (datos) 'Saldo grabado en el chip (funciona sin internet)',
      ]);
    });
  }

  /// Lee la manilla y abre su ficha. Sin internet muestra lo que guarda el chip.
  void abrirFicha() {
    manilla = null;
    pedirManilla('Acerca la manilla', '', (l) async {
      var d = _datosDe(l);
      Map<String, dynamic>? full;
      if (!sinRed) {
        try {
          final base = await _manillaDe(l);
          full = base;
          if (!base.containsKey('movs')) {
            try {
              full = await api.get('manillas/${base['cod']}');
            } catch (_) {}
          }
          d = await _ajustarChip(l, full!, d);
        } on ApiError catch (e) {
          if (!e.red) rethrow;
          sinRed = true;
        }
      }
      if (full != null) {
        // El saldo del chip manda: puede llevar operaciones que aún no llegan al servidor.
        manilla = Manilla.de(d == null ? full : {...full, 'saldo': _unidades(d.saldo), 'est': d.est}, moneda);
      } else if (d != null) {
        manilla = Manilla(cod: d.cod, est: d.est, saldo: _unidades(d.saldo), moneda: moneda, chip: l.uid ?? '', desdeChip: true);
      } else {
        throw ApiError(l.tag == null
            ? 'Sin internet: lee la manilla con NFC para ver su saldo.'
            : 'Sin internet y esta manilla aún no tiene datos grabados en el chip.');
      }
      sonido.ok();
    });
  }

  Future<void> _recargarManilla(String cod) async => manilla = Manilla.de(await api.get('manillas/$cod'), moneda);

  void activar(String cod, String cli, String doc, String tel, String? tipo) => _trabajo(() async {
        final r = await api.post('manillas/$cod/activar', {'cli': cli, 'doc': doc, 'tel': tel, 'tipo': tipo ?? ''});
        await _recargarManilla(cod);
        return r;
      }, (r) {
        final cort = num0(r['cortesia']);
        resultado = Resultado(true, 'Manilla #$cod activada', [
          if (cli.isNotEmpty) cli,
          if (cort > 0) 'Recibió ${dinero(moneda, cort)} de crédito incluido',
          'Al acercarla la próxima vez, su saldo queda grabado en el chip.',
        ]);
        sonido.ok();
      });

  void bloquear(String cod, [String motivo = '']) => _trabajo(() async {
        await api.post('manillas/$cod/bloquear', {'motivo': motivo});
        try {
          await _recargarManilla(cod);
        } catch (_) {}
      }, (_) {
        resultado = Resultado(true, 'Manilla #$cod bloqueada', ['Ya no se puede usar. Si apareció, desbloquéala; si se perdió, repónla.']);
        sonido.listo();
      });

  void desbloquear(String cod) => _trabajo(() async {
        await api.post('manillas/$cod/desbloquear');
        await _recargarManilla(cod);
      }, (_) {
        resultado = Resultado(true, 'Manilla #$cod desbloqueada', ['Vuelve a usarse con su saldo.']);
        sonido.listo();
      });

  /// Reponer una manilla perdida: se acerca la nueva, que recibe saldo y datos.
  void reponer(String perdida) {
    final p = perdida.trim();
    pedirManilla('Acerca la manilla NUEVA', 'Recibirá el saldo y los datos de la #$p', (l) async {
      String nueva;
      try {
        nueva = '${(await _manillaDe(l))['cod']}';
      } on ApiError catch (e) {
        if (e.status == 404) throw ApiError('La manilla nueva no tiene su chip vinculado. Vincúlalo primero.', status: 404);
        rethrow;
      }
      final r = await api.post('manillas/$p/reponer', {'nueva': nueva});
      if (l.tag != null && _clave != null) {
        await _grabar(l, DatosChip(evento: _eventoId, cod: nueva, saldo: _centavos(num0(r['saldo'])), est: 'Activa', contador: 1));
      }
      manilla = null;
      resultado = Resultado(true, 'Manilla repuesta', ['#$p → #$nueva', 'Saldo traspasado: ${dinero(moneda, num0(r['saldo']))}']);
    });
  }

  // ---------- registro de chips en serie ----------
  void empezarSerie(int desde) => _trabajo(() async {
        // Trae de una vez las claves de las próximas 500 manillas: grabar cada chip no espera a la red.
        final a = await api.getLista('etiquetas?desde=$desde&hasta=${desde + 499}');
        for (final e in a) {
          _claves['${e['cod']}'] = '${e['clave']}';
        }
      }, (_) => serie = Serie(desde));

  void terminarSerie() {
    if (!_procesando) set(() => serie = null);
  }

  void saltarSerie(int n) => set(() => serie = Serie(n < 1 ? 1 : n, serie?.hechos ?? const []));

  Future<void> _registrarEnSerie(NfcTag tag, String uid) async {
    final s = serie;
    if (s == null || _procesando) return;
    _procesando = true;
    leyendo = true;
    sonido.detectado();
    _n();
    final cod = codDeNumero(s.siguiente);
    try {
      try {
        await api.post('manillas/$cod/chip', {'uid': uid});
      } on ApiError catch (e) {
        // La manilla aún no existe en el evento: se registra en el momento y se vincula.
        if (e.status != 404) rethrow;
        await api.post('manillas/registrar', {'desde': s.siguiente, 'cantidad': 1});
        await api.post('manillas/$cod/chip', {'uid': uid});
      }
      // El chip queda con el enlace de saldo y su bloque de datos firmado (número, saldo 0, disponible).
      final url = await _enlaceDe(cod);
      final clave = _clave;
      final datos = clave == null ? null : DatosChip(evento: _eventoId, cod: cod, saldo: 0, est: 'Disponible', contador: 0).bytes(clave, uid);
      final grabado = url == null ? 'sin enlace' : await grabarEnlace(tag, url, datos: datos);
      if (grabado == null && datos != null) _prefs.setInt('cont_$cod', 0);
      serie = Serie(s.siguiente + 1, [Registro(cod, true, grabado == null ? 'Listo' : 'Listo (sin grabar: $grabado)'), ...s.hechos]);
      sonido.ok();
    } on ApiError catch (x) {
      if (x.status == 401) {
        serie = null;
        _salirLocal();
      } else {
        serie = Serie(s.siguiente, [Registro(cod, false, x.red ? 'Sin internet: registrar chips necesita conexión' : x.message), ...s.hechos]);
      }
      sonido.error();
    } finally {
      leyendo = false;
      _procesando = false;
      _n();
    }
  }

  // ---------- canje de entrada iPass ----------
  /// Se lee el QR de la entrada (o se escribe su código) y luego se acerca la manilla que se le entrega.
  void canjear(String entrada) {
    // El QR de iPass trae un token firmado «TK1.<código>.<firma>»: se usa el código del medio.
    final crudo = entrada.trim();
    final partes = crudo.split('.');
    final ent = crudo.startsWith('TK1.') && partes.length >= 3 ? partes[1] : crudo;
    if (ent.isEmpty) return;
    var corto = ent.split('code=').last.split('/').last;
    if (corto.length > 24) corto = corto.substring(0, 24);
    pedirManilla('Acerca la manilla', 'Entrada $corto', (l) async {
      String cod;
      try {
        cod = '${(await _manillaDe(l))['cod']}';
      } on ApiError catch (e) {
        if (e.status == 404 && l.uid != null) {
          throw ApiError('Este chip no está registrado. Regístralo primero en «Registrar chips».', status: 404);
        }
        if (e.red) throw ApiError('Sin internet: el canje de entradas necesita conexión con iPass.', red: true);
        rethrow;
      }
      final r = await api.post('manillas/$cod/canjear', {'entrada': ent});
      // La manilla queda activa: se graba en el chip con su crédito incluido.
      try {
        await _ajustarChip(l, await api.get('manillas/$cod'), _datosDe(l));
      } catch (_) {}
      final cort = num0(r['cortesia']);
      final tipoE = t2(r['tipoEntrada']);
      final tipo = t2(r['tipo']).isNotEmpty ? t2(r['tipo']) : (tipoE.isEmpty ? '' : '$tipoE (sin tipo de cliente)');
      resultado = Resultado(true, 'Entrada canjeada', [
        'Manilla #$cod',
        if (t2(r['cli']).isNotEmpty) t2(r['cli']),
        if (tipo.isNotEmpty) tipo,
        if (cort > 0) 'Crédito incluido: ${dinero(moneda, cort)}',
      ]);
    });
  }
}
