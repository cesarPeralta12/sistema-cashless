/// Lógica de la app: sesión, evento, lectura de manillas, cobro, recarga, canje de entradas y registro de chips.
/// Modo sin internet: el saldo firmado vive en el chip; las operaciones se guardan en una cola y se suben al volver la red.
library;

import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';

import 'api.dart';
import 'chip.dart';
import 'modelo.dart';
import 'reglas.dart';
import 'sonido.dart';

enum Pantalla { cargando, servidor, ingreso, evento, inicio }

/// Pestañas, en este orden: Ingreso (manillas y entradas), Recarga (cajas) y Cobro (puntos de consumo).
enum Seccion { ingreso, recarga, cobro }

/// Lo que identificó a la manilla: su chip (para leerlo y grabarlo) o su código (QR o escrito).
class Lectura {
  Lectura({this.uid, this.cod, this.chip});
  final String? uid, cod;
  final Chip? chip;
}

/// La manilla se movió antes de terminar: hay que acercar la misma otra vez.
class _OtraVez implements Exception {
  _OtraVez(this.mensaje);
  final String mensaje;
}

/// Un cobro o una recarga en curso. El identificador evita que se registre dos veces.
class _Operacion {
  _Operacion(this.ruta, this.idem, this.total, {this.punto, this.metodo, this.items = const {}});
  final String ruta, idem;
  final int total;
  final String? punto, metodo;
  final Map<int, int> items;
  bool get esCobro => ruta == 'cobros';
}

/// Escritura del chip que todavía no se comprobó.
class _Grabacion {
  _Grabacion(this.uid, this.nuevo, this.bytes, this.previo, this.alTerminar, this.alCancelar, this.siFalla, this.sinInternet);
  final String uid, siFalla;
  final DatosChip nuevo;
  final Uint8List bytes;
  final Uint8List? previo;
  final Future<void> Function() alTerminar;
  final VoidCallback alCancelar;
  final bool sinInternet;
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

/// Pregunta antes de seguir (p. ej. «¿es esta la entrada?»).
class Confirmacion {
  Confirmacion(this.titulo, this.lineas, this.boton, this.onSi);
  final String titulo, boton;
  final List<String> lineas;
  final VoidCallback onSi;
}

class AppModel extends ChangeNotifier {
  AppModel(this._prefs, {Sonido? sonido}) : api = Api(_prefs), sonido = sonido ?? Sonido() {
    DatosChip.desfase = _prefs.getInt('desfase') ?? 0;
    _cola = _leerLista('cola');
    conflictos = _leerLista('conflictos');
    _reloj = Timer.periodic(const Duration(seconds: 20), (_) {
      _tick++;
      if (_cola.isNotEmpty || (yo != null && (sinRed || _tick % 3 == 0))) sincronizar();
    });
  }
  final SharedPreferences _prefs;
  final Api api;
  final Sonido sonido;
  final _uuid = const Uuid();
  Timer? _reloj;
  int _tick = 0;

  Pantalla pantalla = Pantalla.cargando;
  Seccion seccion = Seccion.ingreso;
  List<Usuario> usuarios = [];
  Usuario? yo;
  Estado? estado;
  Espera? espera;
  bool leyendo = false;
  Resultado? resultado;
  Confirmacion? confirmar;
  Manilla? manilla;
  String? aviso;
  bool ocupado = false;
  bool hayNfc = true;
  Serie? serie;
  bool _procesando = false;
  _Grabacion? _grabacion;

  /// Unidades vendidas sin internet que el stock guardado en el celular todavía no descuenta.
  final Map<int, int> _vendido = {};

  /// Sin conexión con el servidor (se trabaja con lo guardado en el celular y en los chips).
  bool sinRed = false;
  List<Map<String, dynamic>> _cola = [];
  List<Map<String, dynamic>> conflictos = [];
  bool _sincronizando = false;
  int get pendientes => _cola.length;

  /// Lo pone la interfaz: abre la cámara y devuelve el texto del QR (o null si se cancela).
  Future<String?> Function()? escanear;

  String get moneda => estado?.moneda ?? 'Bs';
  bool _cerrada = false;
  void _n() {
    if (!_cerrada) notifyListeners();
  }

  @override
  void dispose() {
    _cerrada = true;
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

  Future<void> _guardarCola() async {
    await _prefs.setString('cola', jsonEncode(_cola));
    await _prefs.setString('conflictos', jsonEncode(conflictos));
  }

  /// Trae el estado del servidor y guarda una copia liviana (sin manillas ni movimientos) para trabajar sin red.
  Future<Estado> _traerEstado() async {
    final j = await api.get('estado');
    final liviano = Map<String, dynamic>.from(j)..removeWhere((k, _) => const {'manillas', 'movs', 'turnos', 'usuarios', 'resumen'}.contains(k));
    _prefs.setString('estado_cache', jsonEncode(liviano));
    sinRed = false;
    _prefs.setInt('ultima_red', DateTime.now().millisecondsSinceEpoch);
    if (j['ahora'] is num) {
      DatosChip.desfase = (j['ahora'] as num).toInt() - DateTime.now().millisecondsSinceEpoch ~/ 1000;
      _prefs.setInt('desfase', DatosChip.desfase);
    }
    if (_cola.isEmpty) _vendido.clear();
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
      aviso = e.red ? 'Sin internet: esta acción necesita conexión. Cobrar y recargar acercando la manilla sí funciona.' : e.message;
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
    _guardarSesion(yo!.id, api.sid);
    _avisoSesion = false;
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
    if (_cola.any((o) => o['usuario'] == null || o['usuario'] == yo?.id)) {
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

  // El cajero abre su propio turno desde el celular con su efectivo inicial.
  // Queda registrado en el servidor y también aparece en el panel web.
  void abrirTurno(double inicial) => _trabajo(() async {
        await api.post('turno/abrir', {'inicial': inicial});
        estado = await _traerEstado();
      }, (_) => aviso = 'Turno abierto con ${dinero(moneda, inicial)} de efectivo inicial.');

  void guardarServidor(String url) {
    final antes = api.servidor, nuevo = url.trim().replaceAll(RegExp(r'/+$'), '');
    if (nuevo != antes) {
      // Cada servidor tiene sus propios eventos, usuarios y saldos: nada de uno puede pasar al otro.
      if (_cola.isNotEmpty) {
        set(() => aviso = 'Hay $pendientes operaciones sin subir a $antes. Súbelas antes de cambiar de servidor.');
        return;
      }
      for (final k in _prefs.getKeys().toList()) {
        if (k != 'servidor' && k != 'equipo') _prefs.remove(k);
      }
      estado = null;
      usuarios = [];
      conflictos = [];
      _claves.clear();
      _vendido.clear();
      DatosChip.desfase = 0;
      api.servidor = nuevo;
    }
    api.olvidarSesion();
    iniciar();
  }

  void ingresar(Usuario u, String clave) {
    if (ocupado) return;
    ocupado = true;
    _n();
    () async {
      try {
        // Con otra sesión abierta en el celular, el ingreso empieza de cero.
        api.olvidarSesion();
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
            api.sid = _sesiones[u.id];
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

  /// Salir. Si quedan operaciones sin subir, la sesión se conserva solo para subirlas a nombre de quien las hizo.
  void salir() {
    final id = yo?.id;
    if (id != null && _cola.any((o) => o['usuario'] == id || o['usuario'] == null)) {
      for (final o in _cola) {
        o['usuario'] ??= id;
      }
      _guardarCola();
      if (api.sid != null) _guardarSesion(id, api.sid);
      set(_salirLocal);
      return;
    }
    if (sinRed) {
      set(_salirLocal);
      return;
    }
    _trabajo(() async {
      try {
        await api.post('logout');
      } catch (_) {}
      if (id != null) _guardarSesion(id, null);
    }, (_) => _salirLocal());
  }

  void _salirLocal() {
    api.olvidarSesion();
    _prefs.remove('yo_cache');
    yo = null;
    serie = null;
    espera = null;
    _grabacion = null;
    confirmar = null;
    manilla = null;
    _cargarUsuarios();
  }

  // ---------- cola sin internet ----------
  Future<void> _encolar(String ruta, Map<String, dynamic> body) async {
    _cola.add({
      'ruta': ruta,
      'body': {...body, 'evento': _eventoId, 't': DatosChip.ahora(), 'equipo': _equipo},
      't': DateTime.now().millisecondsSinceEpoch,
      'usuario': yo?.id,
    });
    await _guardarCola();
    sincronizar();
  }

  /// Nombre corto y fijo de este celular, para saber desde cuál se hizo cada operación.
  String get _equipo {
    var e = _prefs.getString('equipo');
    if (e == null) {
      e = 'Celular ${_uuid.v4().substring(0, 4).toUpperCase()}';
      _prefs.setString('equipo', e);
    }
    return e;
  }

  // Sesión de cada usuario que entró en este celular: lo que hizo cada uno se sube a su nombre.
  Map<String, String> get _sesiones {
    try {
      return Map<String, String>.from(jsonDecode(_prefs.getString('sesiones') ?? '{}') as Map);
    } catch (_) {
      return {};
    }
  }

  void _guardarSesion(String usuario, String? sid) {
    final s = _sesiones;
    sid == null ? s.remove(usuario) : s[usuario] = sid;
    _prefs.setString('sesiones', jsonEncode(s));
  }

  /// Sube las operaciones pendientes. Las que el servidor no puede registrar quedan guardadas allá como incidencia.
  /// Un error pasajero (sin red, servidor caído) no saca nada de la cola.
  Future<void> sincronizar() async {
    // Si ya hay una subida en curso, se repite al terminar: puede haber empezado antes de que volviera la red.
    if (_sincronizando) {
      _otraVuelta = true;
      return;
    }
    _sincronizando = true;
    final sinSesion = <String>{};
    try {
      for (final op in List.of(_cola)) {
        final usuario = op['usuario']?.toString() ?? yo?.id ?? '';
        if (sinSesion.contains(usuario)) continue;
        final actual = usuario == yo?.id;
        final sid = actual ? (api.sid ?? _sesiones[usuario]) : _sesiones[usuario];
        if (sid == null) {
          sinSesion.add(usuario);
          continue;
        }
        final body = Map<String, dynamic>.from(op['body'] as Map);
        try {
          final r = await _subir('${op['ruta']}', body, sid);
          if (r['noRegistrada'] != null) conflictos.add({...op, 'error': '${r['noRegistrada']}'});
        } on ApiError catch (e) {
          if (e.red || e.status >= 500 || e.status == 429) {
            if (e.red) sinRed = true;
            break;
          }
          if (e.status == 401) {
            _guardarSesion(usuario, null);
            if (actual) api.olvidarSesion();
            sinSesion.add(usuario);
            continue;
          }
          if (e.elegirEvento) {
            sinSesion.add(usuario);
            continue;
          }
          // No debería pasar: se avisa al panel con todos los datos para que nada se pierda.
          try {
            await api.post('incidencias', {...body, 'ruta0': op['ruta'], 'motivo': 'No se pudo subir: ${e.message}'}, sid);
          } on ApiError {
            break;
          }
          conflictos.add({...op, 'error': e.message});
        }
        sinRed = false;
        _cola.remove(op);
        await _guardarCola();
      }
      // Sin nada propio por subir: refresca el estado (límites, bajas y contadores de los chips).
      if (yo != null && api.conSesion && estado?.evento != null && pantalla == Pantalla.inicio && !_procesando) {
        try {
          final e = await _traerEstado();
          if (yo != null && e.evento != null) estado = e;
        } catch (_) {}
      }
      if (sinSesion.isNotEmpty && !sinRed && !_avisoSesion) {
        _avisoSesion = true;
        aviso = 'Hay operaciones sin subir de ${sinSesion.map(_nombreDe).join(', ')}. '
            'Para subirlas, ${sinSesion.length == 1 ? 'esa persona tiene' : 'esas personas tienen'} que volver a entrar con internet en este celular.';
      }
    } finally {
      _sincronizando = false;
      _n();
    }
    if (_otraVuelta && !_cerrada) {
      _otraVuelta = false;
      await sincronizar();
    }
  }

  bool _otraVuelta = false, _avisoSesion = false;
  String _nombreDe(String id) {
    try {
      return '${(jsonDecode(_prefs.getString('cred_$id') ?? '') as Map)['nombre']}';
    } catch (_) {
      return usuarios.where((u) => u.id == id).map((u) => u.nombre).firstOrNull ?? 'otro usuario';
    }
  }

  Future<Map<String, dynamic>> _subir(String ruta, Map<String, dynamic> body, String sid) async {
    try {
      return await api.post(ruta, body, sid);
    } on ApiError catch (e) {
      // La sesión quedó en otro evento: vuelve al de la operación y lo intenta una vez más.
      if (!e.elegirEvento || body['evento'] == null) rethrow;
      await api.post('sesion/evento', {'id': body['evento']}, sid);
      final r = await api.post(ruta, body, sid);
      final mio = estado?.evento?.id;
      if (sid == api.sid && mio != null && mio != body['evento']) await api.post('sesion/evento', {'id': mio}, sid);
      return r;
    }
  }

  void borrarConflictos() {
    conflictos = [];
    _guardarCola();
    _n();
  }

  // ---------- lectura de manillas ----------
  void pedirManilla(String titulo, String detalle, Future<void> Function(Lectura) accion, {bool conCodigo = true}) {
    resultado = null;
    _grabacion = null;
    espera = Espera(titulo, detalle, accion, conCodigo: conCodigo);
    _n();
  }

  void cancelarEspera() {
    if (_procesando) return;
    final g = _grabacion;
    _grabacion = null;
    espera = null;
    if (g != null) g.alCancelar();
    _n();
  }

  /// El celular vio un chip pero no alcanzó a leerlo: se sigue esperando, sin darlo por vacío.
  /// [protegida]: contesta, pero su memoria pide una clave; por más que se acerque no va a funcionar.
  void lecturaFallida(bool protegida) {
    final e = espera;
    if (_procesando) return;
    const clave = 'Esta manilla tiene el chip protegido con una clave y no se puede usar. Cámbiala por otra.';
    if (e == null) {
      final s = serie;
      if (s == null) return;
      serie = Serie(s.siguiente, [Registro(codDeNumero(s.siguiente), false, protegida ? clave : 'No se leyó bien: acércala otra vez'), ...s.hechos]);
      sonido.error();
      _n();
      return;
    }
    // Con una grabación a medias se sigue esperando la misma manilla.
    if (protegida && _grabacion == null) {
      espera = null;
      resultado = Resultado(false, 'Manilla no utilizable', [clave]);
      sonido.error();
      _n();
      return;
    }
    espera = Espera(e.titulo, 'No se leyó bien. Acércala otra vez y déjala quieta.', e.accion, conCodigo: e.conCodigo);
    sonido.error();
    _n();
  }

  Future<void> alAcercar(Chip chip) async {
    final l = Lectura(uid: chip.uid, chip: chip);
    if (serie != null && espera == null) return _registrarEnSerie(l);
    return _procesar(l);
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
      if (_grabacion != null) {
        await _seguirGrabando(l);
      } else {
        await _corregirIncierto(l);
        await e.accion(l);
      }
      espera = null;
      if (resultado?.ok == true) sonido.ok();
      if (resultado?.ok == false) sonido.error();
    } on _OtraVez catch (x) {
      // La manilla se movió antes de terminar: se sigue esperando la misma, sin repetir la operación.
      espera = Espera('Acerca de nuevo la manilla', x.mensaje, e.accion, conCodigo: false);
      sonido.error();
    } on ApiError catch (x) {
      espera = null;
      _grabacion = null;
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
      _grabacion = null;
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
  String _kCont(String cod) => 'cont_${_eventoId}_$cod';

  /// Contador más alto conocido de un chip: el que vio este celular o el que informó el servidor.
  int? _contadorDe(String cod) {
    final a = _prefs.getInt(_kCont(cod)), b = estado?.conts[cod];
    if (a == null || b == null) return a ?? b;
    return masViejo(a, b) ? b : a;
  }

  double get _horasSinRed {
    final u = _prefs.getInt('ultima_red');
    return u == null ? 0 : (DateTime.now().millisecondsSinceEpoch - u) / 3600000;
  }

  int get _hoy => diaDe(DatosChip.ahora(), estado?.zonaMin ?? -240);

  /// Datos del chip para trabajar sin internet. Error si no se pueden usar.
  DatosChip _datosSinRed(Lectura l) {
    final clave = _clave, b = l.chip?.bloque, e = estado;
    if (clave == null || e == null) throw ApiError('Sin internet y sin datos del evento guardados. Entra una vez con internet.');
    if (b == null) throw ApiError('Sin internet y esta manilla no tiene su saldo grabado en el chip. Necesita pasar una vez con internet.');
    final ev = DatosChip.eventoDe(b);
    if (ev != null && ev != _eventoId) throw ApiError('Esta manilla es de otro evento.');
    final d = DatosChip.de(b, clave, l.uid!);
    if (d == null) throw ApiError('Los datos del chip no son válidos (modificados o copiados de otro chip).');
    final no = manillaNoUsable(e, d, contador: _contadorDe(d.cod), horas: _horasSinRed);
    if (no != null) throw ApiError(no);
    return d;
  }

  /// Deja [nuevo] en el chip y comprueba que quedó. Si la manilla se movió, pide acercarla otra vez y sigue donde quedó.
  Future<void> _grabarYTerminar(Lectura l, DatosChip nuevo, {required Future<void> Function() alTerminar, required VoidCallback alCancelar,
      required String siFalla, bool sinInternet = false}) async {
    final clave = _clave;
    if (clave == null) throw ApiError('Falta la clave del evento: actualiza con internet.');
    if (nuevo.cod.length > DatosChip.maxCodigo) {
      throw ApiError('El código #${nuevo.cod} es demasiado largo para el chip (máximo ${DatosChip.maxCodigo} caracteres).');
    }
    final g = _Grabacion(l.uid!, nuevo, nuevo.bytes(clave, l.uid!), l.chip!.bloque, alTerminar, alCancelar, siFalla, sinInternet);
    _grabacion = g;
    // Antes de tocar el chip se anota qué había: si la app se cierra a medio camino, al volver a leerlo se corrige.
    if (sinInternet) await _anotarIncierto(g);
    await _escribir(l, g);
  }

  Future<void> _seguirGrabando(Lectura l) async {
    final g = _grabacion!;
    if (l.uid != g.uid) throw _OtraVez('Esa es otra manilla. Acerca la #${g.nuevo.cod}.');
    final b = l.chip?.bloque;
    if (!mismosBytes(b, g.bytes) && b != null && !mismosBytes(b, g.previo)) {
      // Cambió mientras tanto (pasó por otro celular): no se pisa.
      if (g.sinInternet) {
        await _olvidarIncierto(g.uid);
        throw ApiError('La manilla #${g.nuevo.cod} cambió en otro celular. No se registró nada: vuelve a empezar.');
      }
      _grabacion = null;
      await _alDia(l);
      await g.alTerminar();
      return;
    }
    await _escribir(l, g);
  }

  Future<void> _escribir(Lectura l, _Grabacion g) async {
    if (!mismosBytes(l.chip!.bloque, g.bytes)) {
      final url = l.chip!.tieneEnlace ? null : await _enlaceDe(g.nuevo.cod);
      final err = await l.chip!.grabar(g.bytes, url: url);
      if (err != null) throw _OtraVez('${g.siFalla} ($err)');
    }
    _prefs.setInt(_kCont(g.nuevo.cod), g.nuevo.contador);
    if (g.sinInternet) {
      await g.alTerminar();
      await _olvidarIncierto(g.uid);
    } else {
      _avisarGrabado(g.uid, g.nuevo);
      await g.alTerminar();
    }
    _grabacion = null;
  }

  /// El servidor guarda el contador de cada chip: así cualquier celular reconoce una copia vieja.
  void _avisarGrabado(String uid, DatosChip d) {
    api.post('chip/grabado', {'uid': uid, 'cont': d.contador, 'mov': d.mov}).then((_) {}, onError: (_) {});
  }

  // Escrituras sin internet que no se sabe si terminaron (uid → lo que había y lo que se quiso grabar).
  Map<String, dynamic> get _inciertos {
    try {
      return Map<String, dynamic>.from(jsonDecode(_prefs.getString('inciertos') ?? '{}') as Map);
    } catch (_) {
      return {};
    }
  }

  Future<void> _anotarIncierto(_Grabacion g) =>
      _prefs.setString('inciertos', jsonEncode({..._inciertos, g.uid: {'previo': enHex(g.previo ?? const []), 'nuevo': enHex(g.bytes), 'evento': _eventoId}}));
  Future<void> _olvidarIncierto(String uid) => _prefs.setString('inciertos', jsonEncode(_inciertos..remove(uid)));

  /// Una operación anterior quedó a medias en esta manilla y no se registró: se devuelve el chip a como estaba.
  Future<void> _corregirIncierto(Lectura l) async {
    final i = _inciertos[l.uid], clave = _clave;
    if (i is! Map || l.chip == null || clave == null) return;
    if (i['evento'] == _eventoId) {
      final b = l.chip!.bloque;
      if (b == null || enHex(b) == i['nuevo']) {
        final h = '${i['previo']}';
        final antes = DatosChip.de(Uint8List.fromList([for (var k = 0; k + 1 < h.length; k += 2) int.parse(h.substring(k, k + 2), radix: 16)]), clave, l.uid!);
        if (antes != null) {
          // Dos versiones adelante: la que quedó a medias ya usó la siguiente.
          final d = antes.tras(saldo: antes.saldo).tras(saldo: antes.saldo);
          final err = await l.chip!.grabar(d.bytes(clave, l.uid!));
          if (err != null) throw _OtraVez('Se está corrigiendo un cobro anterior que quedó a medias. No la retires. ($err)');
          _prefs.setInt(_kCont(d.cod), d.contador);
          await _olvidarIncierto(l.uid!);
          throw _OtraVez('Se corrigió un cobro anterior que quedó a medias. Acércala una vez más para seguir.');
        }
      }
    }
    await _olvidarIncierto(l.uid!);
  }

  /// Con internet: el servidor compara el chip con lo que sabe y dice qué debe quedar grabado.
  /// [forzar]: graba de cero el saldo del servidor (chip vacío, recién vinculado o recién entregado).
  Future<({Map<String, dynamic> srv, DatosChip chip, String? error})> _alDia(Lectura l, {bool forzar = false}) async {
    final clave = _clave;
    if (clave == null) throw ApiError('Falta la clave del evento: actualiza con internet.');
    final b = l.chip!.bloque;
    final srv = await api.post('chip/leer', {'uid': l.uid, if (b != null) 'bloque': enHex(b), if (forzar) 'forzar': true}, null, 8);
    final nuevo = DatosChip.delServidor(Map<String, dynamic>.from(srv['chip'] as Map), _eventoId);
    final d = b == null ? null : DatosChip.de(b, clave, l.uid!);
    if (!forzar && d != null && d.igual(nuevo)) return (srv: srv, chip: d, error: null);
    if (nuevo.cod.length > DatosChip.maxCodigo) return (srv: srv, chip: nuevo, error: 'el código es demasiado largo para el chip');
    final url = forzar || !l.chip!.tieneEnlace ? await _enlaceDe(nuevo.cod) : null;
    final err = await l.chip!.grabar(nuevo.bytes(clave, l.uid!), url: url);
    if (err == null) {
      _prefs.setInt(_kCont(nuevo.cod), nuevo.contador);
      _avisarGrabado(l.uid!, nuevo);
    }
    return (srv: srv, chip: nuevo, error: err);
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

  // ---------- cobro y recarga ----------
  void cobrar(String punto, Map<int, int> items, double? monto) {
    final e = estado;
    if (e == null) return;
    final total = totalDe(e, items, monto);
    final op = _Operacion('cobros', _uuid.v4(), total, punto: punto, items: items);
    pedirManilla('Acerca la manilla', 'Cobro de ${dinero(moneda, unidades(total))} en $punto', (l) => _operar(l, op), conCodigo: !e.soloManilla);
  }

  void recargar(double monto, String metodo, String? punto) {
    final op = _Operacion('recargas', _uuid.v4(), centavos(monto), punto: punto, metodo: metodo);
    pedirManilla('Acerca la manilla', 'Recarga de ${dinero(moneda, monto)} · $metodo${punto != null ? ' · $punto' : ''}', (l) => _operar(l, op));
  }

  Map<String, dynamic> _cuerpoDe(_Operacion op, {bool conPrecios = false}) {
    final prods = {for (final p in estado?.productos ?? const <Producto>[]) p.id: p};
    return {
      'idem': op.idem,
      if (op.punto != null) 'punto': op.punto,
      if (op.metodo != null) 'metodo': op.metodo,
      if (op.items.isEmpty)
        'monto': unidades(op.total)
      else
        'items': [
          for (final i in op.items.entries)
            {'id': i.key, 'cant': i.value, if (conPrecios && prods[i.key] != null) ...{'precio': prods[i.key]!.precio, 'nombre': prods[i.key]!.nombre}},
        ],
    };
  }

  /// Con internet decide el servidor y después se actualiza el chip. Sin internet decide la app con lo que trae el chip.
  Future<void> _operar(Lectura l, _Operacion op) async {
    if (l.chip == null) {
      if (sinRed) throw ApiError('Sin internet hay que acercar la manilla: con su número no se puede saber el saldo.');
      return _porCodigo(l.cod!, op);
    }
    ApiError? corte;
    if (!sinRed) {
      try {
        final b = l.chip!.bloque;
        final r = await api.post(op.ruta, {..._cuerpoDe(op), 'evento': _eventoId, 'uid': l.uid, if (b != null) 'bloque': enHex(b)}, null, 8);
        return await _aprobadaPorServidor(l, op, r);
      } on ApiError catch (e) {
        if (!e.red) {
          if (e.status == 401 || e.elegirEvento) rethrow;
          resultado = Resultado(false, op.esCobro ? 'Rechazado' : 'Rechazada', [e.message]);
          // Aprovecha para dejar el chip al día (p. ej. si la bloquearon en el panel).
          if (e.chip.isEmpty && e.status == 409) {
            try {
              await _alDia(l);
            } catch (_) {}
          }
          return;
        }
        sinRed = true;
        corte = e;
      }
    }
    await _sinInternet(l, op, corte);
  }

  Future<void> _aprobadaPorServidor(Lectura l, _Operacion op, Map<String, dynamic> r) async {
    final monto = num0(r['monto']), cod = '${r['cod']}';
    Resultado listo(double saldo, [String? nota]) => Resultado(true, op.esCobro ? 'Pago aprobado' : 'Recarga registrada', [
          'Manilla #$cod',
          '${op.esCobro ? 'Cobrado' : 'Recargado'}: ${dinero(moneda, monto)}',
          'Saldo: ${dinero(moneda, saldo)}',
          if (nota != null) nota,
        ]);
    const nota = '⚠ El chip no se actualizó: léela de nuevo con internet.';
    if (r['chip'] is! Map) {
      // Era un reintento ya registrado: se pone el chip al día.
      final x = await _alDia(l);
      resultado = listo(unidades(x.chip.saldo), x.error == null ? null : nota);
      return;
    }
    final nuevo = DatosChip.delServidor(Map<String, dynamic>.from(r['chip'] as Map), _eventoId);
    await _grabarYTerminar(
      l,
      nuevo,
      siFalla: op.esCobro ? 'El cobro ya se registró. Falta actualizar el chip.' : 'La recarga ya se registró. Falta actualizar el chip.',
      alTerminar: () async => resultado = listo(unidades(nuevo.saldo)),
      alCancelar: () => resultado = listo(unidades(nuevo.saldo), nota),
    );
  }

  Future<void> _sinInternet(Lectura l, _Operacion op, ApiError? corte) async {
    final e = estado!;
    // Si el pedido pudo llegar al servidor y aquí no se puede hacer, hay que reintentarlo con el mismo identificador.
    void rechazar(String motivo) => resultado = corte?.enviado == true
        ? Resultado(false, 'Sin respuesta del servidor', [motivo, 'Pero el servidor pudo haberlo registrado. Pulsa «Reintentar» cuando haya internet: no se hará dos veces.'],
            reintentar: () => set(() => pedirManilla('Acerca la misma manilla', 'Se comprueba si ya se registró', (x) async {
                  sinRed = false;
                  await _operar(x, op);
                }, conCodigo: false)))
        : Resultado(false, op.esCobro ? 'Rechazado' : 'Rechazada', [motivo]);
    final DatosChip d;
    try {
      d = _datosSinRed(l);
    } on ApiError catch (x) {
      return rechazar(x.message);
    }
    final hoy = _hoy;
    final no = op.esCobro
        ? cobroNoPermitido(e, d, op.punto ?? '', op.items, op.total, hoy: hoy, vendido: _vendido)
        : (op.total <= 0 ? 'El monto no es válido.' : null);
    if (no != null) return rechazar(no);
    final nuevo = op.esCobro ? d.tras(saldo: d.saldo - op.total, gasto: op.total, hoy: hoy) : d.tras(saldo: d.saldo + op.total);
    await _grabarYTerminar(
      l,
      nuevo,
      sinInternet: true,
      siFalla: 'Todavía no se registró. Acerca la misma manilla y no la retires hasta el sonido.',
      alTerminar: () async {
        for (final i in op.items.entries) {
          _vendido[i.key] = (_vendido[i.key] ?? 0) + i.value;
        }
        await _encolar(op.ruta, {..._cuerpoDe(op, conPrecios: true), 'cod': d.cod, 'uid': l.uid, 'cont': nuevo.contador, 'offline': true});
        resultado = Resultado(true, op.esCobro ? 'Pago aprobado' : 'Recarga registrada', [
          'Manilla #${d.cod}',
          '${op.esCobro ? 'Cobrado' : 'Recargado'}: ${dinero(moneda, unidades(op.total))}',
          'Saldo: ${dinero(moneda, unidades(nuevo.saldo))}',
          'Sin internet: se subirá al volver la conexión.',
        ]);
      },
      alCancelar: () {
        // No se sabe si el chip llegó a cambiar. Si esta manilla vuelve a pasar por este celular, se corrige sola.
        _encolar('incidencias', {
          'idem': op.idem, 'cod': d.cod, 'monto': unidades(op.total), if (op.punto != null) 'punto': op.punto,
          'motivo': '${op.esCobro ? 'Cobro cancelado' : 'Recarga cancelada'} a medio grabar: el saldo del chip puede no coincidir. '
              'Se corrige al volver a acercar la manilla a este mismo celular.',
        });
        resultado = Resultado(false, op.esCobro ? 'Cobro cancelado' : 'Recarga cancelada',
            ['No se registró nada. Antes de que el cliente se vaya, acerca otra vez su manilla a este celular (Leer manilla o un nuevo cobro) para dejarla bien.']);
      },
    );
  }

  /// Con el número o el QR (solo con internet): el chip se pondrá al día la próxima vez que se acerque.
  Future<void> _porCodigo(String cod, _Operacion op) async {
    try {
      final r = await api.post(op.ruta, {..._cuerpoDe(op), 'evento': _eventoId, 'cod': cod});
      resultado = Resultado(true, op.esCobro ? 'Pago aprobado' : 'Recarga registrada',
          ['Manilla #${r['cod']}', '${op.esCobro ? 'Cobrado' : 'Recargado'}: ${dinero(moneda, num0(r['monto']))}', 'Saldo: ${dinero(moneda, num0(r['saldo']))}']);
    } on ApiError catch (e) {
      if (e.status == 401 || e.elegirEvento) rethrow;
      if (e.red) sinRed = true;
      resultado = e.red
          ? Resultado(false, 'Sin respuesta del servidor', ['No sabemos si se registró.', 'Pulsa «Reintentar»: si ya se hizo, no se hará de nuevo.'],
              reintentar: () => _trabajo(() => _porCodigo(cod, op)))
          : Resultado(false, op.esCobro ? 'Rechazado' : 'Rechazada', [e.message]);
    }
  }

  // ---------- manillas ----------
  final Map<String, String> _claves = {};

  /// Enlace de consulta de saldo de una manilla (el mismo que lleva su QR impreso).
  Future<String?> _enlaceDe(String cod) async {
    final kk = '${_eventoId}_$cod';
    var k = _claves[kk];
    if (k == null) {
      final n = int.tryParse(cod);
      if (sinRed || n == null || !Roles.manillas.contains(yo?.rol)) return null;
      try {
        final a = await api.getLista('etiquetas?desde=$n&hasta=$n');
        k = '${a.first['clave']}';
        _claves[kk] = k;
      } catch (_) {
        return null;
      }
    }
    return '${api.servidor}/saldo.html?c=$cod&k=$k';
  }

  /// Graba de cero el chip con lo del servidor, tras una acción que ya se hizo allá. Insiste si la manilla se mueve.
  Future<void> _grabarDelServidor(Lectura l, {required String hecho, required Resultado Function(DatosChip?, String?) fin}) async {
    final x = await _alDia(l, forzar: true);
    if (x.error == null) {
      resultado = fin(x.chip, null);
      return;
    }
    final clave = _clave!;
    _grabacion = _Grabacion(l.uid!, x.chip, x.chip.bytes(clave, l.uid!), l.chip!.bloque, () async => resultado = fin(x.chip, null),
        () => resultado = fin(null, x.error), '$hecho Falta grabar el chip.', false);
    throw _OtraVez('$hecho Falta grabar el chip. (${x.error})');
  }

  static const _sinGrabar = '⚠ No se grabó el chip: ábrela con «Leer manilla» con internet.';

  void vincular(String cod) {
    final c = codDeQr(cod.trim()) ?? cod.trim();
    pedirManilla('Acerca el chip', 'Se vinculará a la manilla #$c', conCodigo: false, (l) async {
      if (l.chip == null) return;
      final r = await api.post('manillas/$c/chip', {'uid': l.uid});
      await _grabarDelServidor(l, hecho: 'Chip vinculado.', fin: (d, _) => Resultado(true, 'Chip vinculado', [
            'Manilla #${r['cod']}',
            'Chip ${l.uid}',
            d != null ? 'Saldo grabado en el chip (funciona sin internet)' : _sinGrabar,
          ]));
    });
  }

  /// Solo administrador: borra todo lo que guarda el chip (datos y enlace). La ficha del servidor no se toca.
  void borrarDatosChip() {
    pedirManilla('Acerca el chip a borrar', 'Se borran el saldo y los datos guardados en el chip. Mantenlo quieto.', (l) async {
      final chip = l.chip;
      if (chip == null) throw ApiError('Acerca el chip: no se puede borrar escribiendo el código.');
      final b = chip.bloque, clave = _clave;
      final cod = b != null && clave != null ? DatosChip.de(b, clave, l.uid!)?.cod : null;
      final err = await chip.borrar();
      if (err != null) throw ApiError('No se pudo borrar: $err.');
      resultado = Resultado(true, 'Chip borrado', [
        if (cod != null) 'Tenía datos de la manilla #$cod.' else 'No tenía datos de este evento.',
        'Si la manilla sigue en uso, ábrela con «Leer manilla» con internet para volver a grabar su saldo.',
      ]);
    }, conCodigo: false);
  }

  /// Lee la manilla y abre su ficha. Sin internet muestra lo que guarda el chip.
  void cerrarFicha() => set(() => manilla = null);

  void abrirFicha() {
    manilla = null;
    pedirManilla('Acerca la manilla', '', (l) async {
      if (!sinRed) {
        try {
          if (l.chip == null) {
            final base = await _manillaDe(l);
            manilla = Manilla.de(base.containsKey('movs') ? base : await api.get('manillas/${base['cod']}'), moneda);
          } else {
            final x = await _alDia(l);
            // La ficha completa (titular, movimientos) solo la ven los perfiles con permiso.
            // El Punto de consumo no: para él se usa lo que devuelve el chip (saldo, estado, tipo).
            Map<String, dynamic> datos;
            try {
              datos = await api.get('manillas/${x.srv['cod']}');
            } on ApiError catch (e) {
              if (e.status != 403) rethrow;
              datos = Map<String, dynamic>.from(x.srv);
            }
            // El saldo del chip manda: puede llevar operaciones que aún no llegan al servidor.
            manilla = Manilla.de({...datos, 'saldo': unidades(x.chip.saldo), 'est': x.chip.est}, moneda);
            final err = x.error;
            if (err != null) {
              const falta = 'La ficha ya está lista. Falta grabar el chip: sin eso no se puede cobrar sin internet.';
              if (!tieneArreglo(err)) {
                aviso = 'No se pudo grabar el chip: $err.';
                return;
              }
              _grabacion = _Grabacion(l.uid!, x.chip, x.chip.bytes(_clave!, l.uid!), l.chip!.bloque, () async => sonido.ok(),
                  () => aviso = 'El chip no se grabó. Antes de cobrar sin internet, vuelve a leer esta manilla.', falta, false);
              throw _OtraVez('$falta ($err)');
            }
          }
          sonido.ok();
          return;
        } on ApiError catch (e) {
          if (e.chip.isNotEmpty) return _ofrecerRegrabar(l, e);
          if (!e.red) rethrow;
          sinRed = true;
        }
      }
      if (l.chip == null) throw ApiError('Sin internet: lee la manilla con NFC para ver su saldo.');
      final b = l.chip!.bloque, clave = _clave;
      final d = b == null || clave == null ? null : DatosChip.de(b, clave, l.uid!);
      if (d == null) throw ApiError('Sin internet y esta manilla no tiene datos de este evento grabados en el chip.');
      manilla = Manilla(cod: d.cod, est: d.est, saldo: unidades(d.saldo), moneda: moneda, chip: l.uid ?? '', desdeChip: true);
      final no = manillaNoUsable(estado!, d, contador: _contadorDe(d.cod), horas: _horasSinRed);
      if (no != null) aviso = no;
      sonido.ok();
    });
  }

  /// El chip está vacío, alterado o es una copia vieja: se puede volver a grabar con el saldo del servidor.
  void _ofrecerRegrabar(Lectura l, ApiError e) {
    confirmar = Confirmacion('Hay que volver a grabar el chip', [
      e.message,
      'Se grabará el saldo que tiene el servidor. Antes, confirma que todos los celulares ya subieron sus operaciones: lo que falte subir no estará en ese saldo.',
    ], 'Sí, volver a grabar', () {
      confirmar = null;
      if (_cola.any((o) => (o['body'] as Map)['uid'] == l.uid)) {
        set(() => aviso = 'Este celular todavía tiene operaciones de esta manilla sin subir. Espera a que se suban.');
        return;
      }
      pedirManilla('Acerca la misma manilla', 'Se grabará el saldo del servidor', (x) async {
        if (x.uid != l.uid) throw ApiError('Esa es otra manilla. Vuelve a empezar con «Leer manilla».');
        await _grabarDelServidor(x, hecho: '', fin: (d, _) => d == null
            ? Resultado(false, 'No se grabó', ['Vuelve a intentarlo con «Leer manilla».'])
            : Resultado(true, 'Chip grabado', ['Manilla #${d.cod}', 'Saldo: ${dinero(moneda, unidades(d.saldo))}']));
      }, conCodigo: false);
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
      manilla = null;
      Resultado fin(DatosChip? d, String? _) => Resultado(true, 'Manilla repuesta',
          ['#$p → #$nueva', 'Saldo traspasado: ${dinero(moneda, num0(r['saldo']))}', if (d == null) _sinGrabar]);
      if (l.chip == null) {
        resultado = fin(null, null);
      } else {
        await _grabarDelServidor(l, hecho: 'Saldo traspasado.', fin: fin);
      }
    });
  }

  // ---------- registro de chips en serie ----------
  void empezarSerie(int desde) => _trabajo(() async {
        // Trae de una vez las claves de las próximas 500 manillas: grabar cada chip no espera a la red.
        final a = await api.getLista('etiquetas?desde=$desde&hasta=${desde + 499}');
        for (final e in a) {
          _claves['${_eventoId}_${e['cod']}'] = '${e['clave']}';
        }
      }, (_) => serie = Serie(desde));

  void terminarSerie() {
    if (!_procesando) set(() => serie = null);
  }

  void saltarSerie(int n) => set(() => serie = Serie(n < 1 ? 1 : n, serie?.hechos ?? const []));

  Future<void> _registrarEnSerie(Lectura l) async {
    final s = serie, uid = l.uid;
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
      // El chip queda con el enlace de saldo y sus datos firmados (número, saldo y estado).
      final x = await _alDia(l, forzar: true);
      if (x.error != null) throw ApiError('No se grabó (${x.error}). Acerca el mismo chip otra vez.');
      serie = Serie(s.siguiente + 1, [Registro(cod, true, 'Listo'), ...s.hechos]);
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

  // ---------- canje de entrada ----------
  /// Se lee el QR de la entrada (o se escribe su código), se muestra para confirmar que es la correcta y luego se acerca
  /// la manilla que se le entrega. Sirve para eventos de iPass y para los que cargan su lista de entradas por Excel.
  void canjear(String entrada) {
    // El QR de iPass trae un token firmado «TK1.<código>.<firma>»: se usa el código del medio.
    final crudo = entrada.trim();
    final partes = crudo.split('.');
    final ent = crudo.startsWith('TK1.') && partes.length >= 3 ? partes[1] : crudo;
    if (ent.isEmpty) return;
    _trabajo(() => api.get('entradas/consultar?codigo=${Uri.encodeQueryComponent(ent)}'), (q) {
      final codigo = t2(q['codigo']).isEmpty ? ent : t2(q['codigo']);
      final datos = [
        'Entrada $codigo',
        if (t2(q['tipo']).isNotEmpty) t2(q['tipo']),
        if (t2(q['titular']).isNotEmpty) t2(q['titular']),
      ];
      if (t2(q['canjeada']).isNotEmpty) {
        resultado = Resultado(false, 'Entrada ya canjeada', [...datos, 'Ya se entregó la manilla #${t2(q['canjeada'])}.']);
        sonido.error();
        return;
      }
      confirmar = Confirmacion('¿Es esta la entrada?', datos, 'Sí, acercar manilla', () {
        confirmar = null;
        _canjearCon(ent, codigo, datos);
      });
    });
  }

  void _canjearCon(String ent, String codigo, List<String> datos) {
    pedirManilla('Acerca la manilla', datos.join(' · '), (l) async {
      String cod;
      try {
        cod = '${(await _manillaDe(l))['cod']}';
      } on ApiError catch (e) {
        if (e.status == 404 && l.uid != null) {
          throw ApiError('Este chip no está cargado en el evento (chip ${l.uid}). Revisa el Excel de manillas.', status: 404);
        }
        if (e.red) throw ApiError('Sin internet: el canje de entradas necesita conexión.', red: true);
        rethrow;
      }
      final r = await api.post('manillas/$cod/canjear', {'entrada': ent});
      final cort = num0(r['cortesia']);
      final tipoE = t2(r['tipoEntrada']);
      final tipo = t2(r['tipo']).isNotEmpty ? t2(r['tipo']) : (tipoE.isEmpty ? '' : '$tipoE (sin tipo de cliente)');
      Resultado fin(DatosChip? d, String? _) => Resultado(true, 'Manilla #$cod entregada', [
            if (l.uid != null) 'Chip ${l.uid}',
            'Entrada $codigo',
            if (t2(r['cli']).isNotEmpty) t2(r['cli']),
            if (tipo.isNotEmpty) tipo,
            if (cort > 0) 'Crédito incluido: ${dinero(moneda, cort)}',
            if (l.chip != null && d == null) _sinGrabar,
          ]);
      // La manilla queda activa: se graba en el chip con su crédito incluido (aunque traiga datos viejos o ajenos).
      if (l.chip == null) {
        resultado = fin(null, null);
        return;
      }
      try {
        await _grabarDelServidor(l, hecho: 'La entrada ya se canjeó.', fin: fin);
      } on ApiError {
        resultado = fin(null, null);
      }
    });
  }
}
