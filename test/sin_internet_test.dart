/// La app de verdad contra el servidor de verdad, con chips simulados y una red que se puede cortar.
/// Antes: en sistema-cashless, DATABASE_URL=postgres://.../cashless_test node test/servidor-app.js
/// Uso: CASHLESS_PRUEBA=http://127.0.0.1:3999 flutter test test/sin_internet_test.dart
library;

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:cashless/app_model.dart';
import 'package:cashless/chip.dart';
import 'package:cashless/modelo.dart';
import 'package:cashless/sonido.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class Mudo extends Sonido {
  @override
  void detectado() {}
  @override
  void ok() {}
  @override
  void listo() {}
  @override
  void error() {}
}

/// La manilla: lo que guarda sobrevive entre lecturas. [falla]: qué pasa en la próxima grabación si se retira antes de tiempo.
class Manil {
  Manil(this.uid);
  final String uid;
  Uint8List? mem;
  String falla = ''; // '' | 'antes' (no cambió) | 'vacio' (quedó a medias) | 'despues' (cambió pero no se pudo comprobar)
  int grabaciones = 0;
}

class ChipFalso implements Chip {
  ChipFalso(this.m) : bloque = m.mem;
  final Manil m;
  @override
  String get uid => m.uid;
  @override
  final Uint8List? bloque;
  @override
  bool get tieneEnlace => true;
  @override
  Future<String?> grabar(Uint8List datos, {String? url}) async {
    final f = m.falla;
    m.falla = '';
    if (f == 'antes') return 'se retiró el chip';
    if (f == 'vacio') {
      m.mem = null;
      return 'se retiró el chip';
    }
    m.mem = datos;
    m.grabaciones++;
    return f == 'despues' ? 'se retiró el chip antes de comprobarlo' : null;
  }

  @override
  Future<String?> borrar() async {
    m.mem = null;
    return null;
  }
}

/// Red simulada delante del servidor: normal, cortada o «muda» (el pedido llega, la respuesta se pierde).
class Red {
  Red(this.destino);
  final Uri destino;
  String modo = 'normal';
  late HttpServer s;
  String get url => 'http://127.0.0.1:${s.port}';
  Future<void> abrir() async {
    s = await HttpServer.bind('127.0.0.1', 0);
    s.listen((req) async {
      final cuerpo = await req.fold<List<int>>([], (a, b) => a..addAll(b));
      Future<void> cortar() async => (await req.response.detachSocket(writeHeaders: false)).destroy();
      if (modo == 'cortada') return cortar();
      final c = HttpClient();
      final p = await c.openUrl(req.method, destino.replace(path: req.uri.path, query: req.uri.hasQuery ? req.uri.query : null));
      p.headers.contentType = ContentType.json;
      final ck = req.headers.value('cookie');
      if (ck != null) p.headers.set('cookie', ck);
      p.add(cuerpo);
      final r = await p.close();
      final rb = await r.fold<List<int>>([], (a, b) => a..addAll(b));
      c.close();
      if (modo == 'muda' && req.method == 'POST') return cortar();
      if (modo == 'caida') {
        req.response.statusCode = 500;
        req.response.headers.contentType = ContentType.json;
        req.response.write('{"error":"Error interno del servidor."}');
        return req.response.close();
      }
      req.response.statusCode = r.statusCode;
      r.headers.forEach((k, v) {
        if (k == 'set-cookie' || k == 'content-type') req.response.headers.set(k, v);
      });
      req.response.add(rb);
      await req.response.close();
    });
  }
}

Future<void> hasta(bool Function() f, [String que = '']) async {
  for (var i = 0; i < 400; i++) {
    if (f()) return;
    await Future<void>.delayed(const Duration(milliseconds: 20));
  }
  fail('No pasó a tiempo: $que');
}

void main() {
  final base = Platform.environment['CASHLESS_PRUEBA'];
  if (base == null) {
    test('sin internet (necesita el servidor de prueba)', () {}, skip: 'Define CASHLESS_PRUEBA');
    return;
  }
  TestWidgetsFlutterBinding.ensureInitialized();
  HttpOverrides.global = null;

  // Panel web (administrador) directo al servidor, sin pasar por la red simulada.
  String? sid;
  Future<dynamic> web(String met, String ruta, [Object? b]) async {
    final c = HttpClient();
    final p = await c.openUrl(met, Uri.parse('$base/api/$ruta'));
    p.headers.contentType = ContentType.json;
    if (sid != null) p.headers.set('cookie', sid!);
    if (b != null) p.add(utf8.encode(jsonEncode(b)));
    final r = await p.close();
    final ck = r.headers.value('set-cookie');
    if (ck != null) sid = ck.split(';').first;
    final j = jsonDecode(await utf8.decodeStream(r));
    c.close();
    if (r.statusCode >= 400) throw Exception('$met $ruta → ${r.statusCode} $j');
    return j;
  }

  late Red red;
  late AppModel app;
  late Manil m1, m2;
  late int evento;
  var n = 0;

  // SharedPreferences es único por proceso: cada «celular» se simula con una app nueva sobre datos limpios.
  Future<AppModel> celular({String usuario = 'u1', String clave = 'admin-prueba-123', bool limpio = true}) async {
    if (limpio) SharedPreferences.setMockInitialValues({});
    final p = await SharedPreferences.getInstance();
    if (limpio) await p.setString('servidor', red.url);
    final a = AppModel(p, sonido: Mudo());
    await a.iniciar();
    if (limpio) {
      a.ingresar(Usuario(usuario, usuario, usuario == 'u1' ? 'admin' : usuario == 'u3' ? 'caja' : 'punto'), clave);
      await hasta(() => !a.ocupado && a.estado != null, 'ingreso ${a.aviso}');
      if (a.estado!.evento?.id != evento) {
        a.elegirEvento(a.estado!.eventos.firstWhere((e) => e.id == evento));
        await hasta(() => !a.ocupado, 'evento');
      }
    }
    expect(a.pantalla, Pantalla.inicio);
    return a;
  }

  DatosChip datos(Manil m) => DatosChip.de(m.mem!, [for (var i = 0; i < 64; i += 2) int.parse(app.estado!.chipClave.substring(i, i + 2), radix: 16)], m.uid)!;
  Future<Resultado?> acercar(Manil m) async {
    await app.alAcercar(ChipFalso(m));
    return app.resultado;
  }

  Future<Resultado> cobrar(Manil m, double monto) async {
    app.cobrar('Barra', {}, monto);
    return (await acercar(m))!;
  }

  Future<Resultado> recargar(Manil m, double monto) async {
    app.recargar(monto, 'Efectivo', null);
    return (await acercar(m))!;
  }

  Future<double> saldoWeb(String cod) async => num0((await web('GET', 'manillas/$cod'))['saldo']);
  Future<void> volverRed() async {
    red.modo = 'normal';
    await hasta(() => !app.ocupado);
    await app.sincronizar();
    await hasta(() => app.pendientes == 0, 'subir cola');
    await app.sincronizar();
    expect(app.sinRed, isFalse);
  }

  setUp(() async {
    red = Red(Uri.parse(base));
    await red.abrir();
    if (sid == null) await web('POST', 'login', {'usuario': 'u1', 'clave': 'admin-prueba-123'});
    n++;
    evento = (await web('POST', 'eventos', {'nombre': 'App $n'}))['id'] as int;
    await web('POST', 'sesion/evento', {'id': evento});
    await web('POST', 'metodos', {'nombre': 'Efectivo'});
    await web('POST', 'puntos', {'nombre': 'Barra'});
    await web('PUT', 'eventos/$evento/usuarios', {'ids': ['u1', 'u3', 'u4']});
    await web('POST', 'manillas/registrar', {'desde': 1, 'cantidad': 2});
    final u = n.toString().padLeft(4, '0');
    m1 = Manil('04AA${u}000001');
    m2 = Manil('04AA${u}000002');
    for (final (c, m) in [('000001', m1), ('000002', m2)]) {
      await web('POST', 'manillas/$c/chip', {'uid': m.uid});
      await web('POST', 'manillas/$c/activar', {'cli': 'Cliente $c'});
    }
    app = await celular();
  });
  tearDown(() async {
    app.dispose();
    await red.s.close(force: true);
  });

  test('con internet: aprueba el servidor, el chip queda igual y la web llega al chip', () async {
    expect((await recargar(m1, 100)).ok, isTrue);
    expect(datos(m1).saldo, 10000);
    await web('POST', 'recargas', {'cod': '1', 'monto': 20, 'metodo': 'Efectivo'});
    expect((await cobrar(m1, 30)).ok, isTrue);
    expect([datos(m1).saldo, await saldoWeb('1')], [9000, 90]);
    final r = await cobrar(m1, 500);
    expect([r.ok, datos(m1).saldo], [false, 9000]);
    expect(app.pendientes, 0);
  });

  test('sin internet: recarga y cobra con el chip, reinicia la app y sube todo una sola vez', () async {
    await recargar(m1, 100);
    red.modo = 'cortada';
    expect((await cobrar(m1, 30)).ok, isTrue);
    expect((await recargar(m1, 5)).ok, isTrue);
    expect((await cobrar(m1, 200)).titulo, 'Rechazado');
    expect([datos(m1).saldo, app.pendientes, await saldoWeb('1')], [7500, 2, 100]);
    // Se cierra la app y se vuelve a abrir sin internet.
    app.dispose();
    app = await celular(limpio: false);
    expect([app.sinRed, app.pendientes], [true, 2]);
    expect((await cobrar(m1, 10)).ok, isTrue);
    await volverRed();
    expect([datos(m1).saldo, await saldoWeb('1'), app.conflictos.length], [6500, 65, 0]);
    app.abrirFicha();
    await acercar(m1);
    expect([app.manilla!.saldo, datos(m1).saldo, datos(m1).sinRed], [65, 6500, 0]);
  });

  test('la manilla se mueve al grabar sin internet: no se cobra dos veces', () async {
    await recargar(m1, 100);
    red.modo = 'cortada';
    for (final f in ['antes', 'vacio', 'despues']) {
      final antes = datos(m1).saldo;
      m1.falla = f;
      app.cobrar('Barra', {}, 10);
      expect(await acercar(m1), isNull, reason: f);
      expect(app.espera!.titulo, 'Acerca de nuevo la manilla');
      // Otra manilla no sirve para terminar.
      expect(await acercar(m2), isNull);
      expect((await acercar(m1))!.ok, isTrue, reason: f);
      expect(datos(m1).saldo, antes - 1000, reason: f);
    }
    expect(app.pendientes, 3);
    await volverRed();
    expect(await saldoWeb('1'), 70);
  });

  test('se cancela a medio grabar: no se registra y el chip se corrige al volver', () async {
    await recargar(m1, 100);
    red.modo = 'cortada';
    for (final f in ['despues', 'vacio', 'antes']) {
      m1.falla = f;
      app.cobrar('Barra', {}, 10);
      await acercar(m1);
      app.cancelarEspera();
      expect(app.resultado!.ok, isFalse);
      app.abrirFicha();
      await acercar(m1);
      if (f != 'antes') await acercar(m1);
      expect([app.manilla!.saldo, datos(m1).saldo], [100, 10000], reason: f);
    }
    await volverRed();
    expect(await saldoWeb('1'), 100);
    final inc = (await web('GET', 'incidencias'))['lista'] as List;
    expect(inc.where((i) => i['ruta'] == 'aviso').length, 3);
  });

  test('la app se cierra a medio grabar: al volver se corrige', () async {
    await recargar(m1, 100);
    red.modo = 'cortada';
    m1.falla = 'despues';
    app.cobrar('Barra', {}, 40);
    await acercar(m1);
    expect(datos(m1).saldo, 6000);
    app.dispose();
    app = await celular(limpio: false);
    app.cobrar('Barra', {}, 5);
    expect(await acercar(m1), isNull);
    expect((await acercar(m1))!.ok, isTrue);
    expect([datos(m1).saldo, app.pendientes], [9500, 1]);
  });

  test('con internet y la manilla se mueve: se cobra una vez y el chip se actualiza después', () async {
    await recargar(m1, 100);
    m1.falla = 'vacio';
    app.cobrar('Barra', {}, 10);
    expect(await acercar(m1), isNull);
    expect((await acercar(m1))!.ok, isTrue);
    expect([datos(m1).saldo, await saldoWeb('1')], [9000, 90]);
    m1.falla = 'antes';
    app.cobrar('Barra', {}, 10);
    await acercar(m1);
    app.cancelarEspera();
    expect([app.resultado!.ok, datos(m1).saldo, await saldoWeb('1')], [true, 9000, 80]);
    expect((await cobrar(m1, 10)).ok, isTrue);
    expect([datos(m1).saldo, await saldoWeb('1')], [7000, 70]);
  });

  test('se pierde la respuesta: queda un solo cobro en el servidor y en el chip', () async {
    await recargar(m1, 100);
    red.modo = 'muda';
    expect((await cobrar(m1, 25)).ok, isTrue);
    expect([datos(m1).saldo, await saldoWeb('1')], [7500, 75]);
    await volverRed();
    expect(await saldoWeb('1'), 75);
    app.abrirFicha();
    await acercar(m1);
    expect(datos(m1).saldo, 7500);
  });

  test('un error del servidor no saca nada de la cola', () async {
    await recargar(m1, 100);
    red.modo = 'cortada';
    await cobrar(m1, 10);
    red.modo = 'caida';
    await app.sincronizar();
    await hasta(() => !app.ocupado);
    expect([app.pendientes, app.conflictos.length], [1, 0]);
    await volverRed();
    expect(await saldoWeb('1'), 90);
  });

  test('restringidos, tope diario y límites se aplican sin internet', () async {
    await web('POST', 'tipos', {'nombre': 'Menor'});
    await web('PUT', 'tipos/Menor/reglas', {'tope': 20, 'restringido': true});
    await web('POST', 'productos', {'punto': 'Barra', 'nombre': 'Cerveza', 'precio': 15, 'restringido': true});
    await web('POST', 'productos', {'punto': 'Barra', 'nombre': 'Agua', 'precio': 8});
    await web('POST', 'manillas/1/reasignar', {'cli': 'Luis', 'tipo': 'Menor', 'motivo': 'prueba'});
    await web('PUT', 'eventos/$evento', {'sinRed': {'cobro': 50, 'total': 60}});
    await recargar(m1, 100);
    await recargar(m2, 100);
    await app.sincronizar();
    final id = {for (final p in app.estado!.productos) p.nombre: p.id};
    red.modo = 'cortada';
    Future<Resultado> pedir(Manil m, Map<int, int> items) async {
      app.cobrar('Barra', items, null);
      return (await acercar(m))!;
    }

    expect((await pedir(m1, {id['Cerveza']!: 1})).lineas.first, contains('no permitido'));
    expect((await pedir(m1, {id['Agua']!: 2})).ok, isTrue);
    expect((await pedir(m1, {id['Agua']!: 1})).lineas.first, contains('tope diario'));
    expect((await cobrar(m2, 55)).lineas.first, contains('por vez'));
    expect((await cobrar(m2, 40)).ok, isTrue);
    expect((await cobrar(m2, 40)).lineas.first, contains('límite sin internet'));
    await volverRed();
    expect((await web('GET', 'incidencias'))['lista'], isEmpty);
  });

  test('copia vieja, manilla bloqueada y chip vacío', () async {
    await recargar(m1, 100);
    final copia = m1.mem;
    await cobrar(m1, 90);
    await app.sincronizar();
    // Otro celular, ya sincronizado y sin internet, rechaza la copia con 100.
    app.dispose();
    app = await celular();
    red.modo = 'cortada';
    m1.mem = copia;
    expect((await cobrar(m1, 50)).lineas.first, contains('copia'));
    await volverRed();
    // Con internet se puede volver a grabar el saldo correcto.
    app.abrirFicha();
    await acercar(m1);
    expect(app.confirmar!.titulo, contains('volver a grabar'));
    app.confirmar!.onSi();
    expect((await acercar(m1))!.ok, isTrue);
    expect(datos(m1).saldo, 1000);
    // Bloqueada en el panel: sin internet ya no paga, aunque el chip diga Activa.
    await recargar(m2, 100);
    await web('POST', 'manillas/2/bloquear', {});
    await Future<void>.delayed(const Duration(seconds: 1));
    await app.sincronizar();
    red.modo = 'cortada';
    expect((await cobrar(m2, 5)).ok, isFalse);
    await volverRed();
    expect(await saldoWeb('2'), 100);
  });

  test('cambio de usuario sin internet: cada operación se sube a nombre de quien la hizo', () async {
    await web('POST', 'turno/abrir', {'inicial': 0}).catchError((_) => null);
    await recargar(m1, 100);
    app.dispose();
    app = await celular(usuario: 'u4', clave: '4444');
    red.modo = 'cortada';
    expect((await cobrar(m1, 10)).ok, isTrue);
    app.salir();
    await hasta(() => app.pantalla == Pantalla.ingreso && app.usuarios.isNotEmpty, 'volver al ingreso');
    expect(app.pendientes, 1);
    // Entra otra persona con internet y se sube lo del primero.
    red.modo = 'normal';
    app.ingresar(Usuario('u1', 'Administrador', 'admin'), 'admin-prueba-123');
    await hasta(() => !app.ocupado && app.pendientes == 0, 'subir lo de otro usuario');
    final movs = (await web('GET', 'manillas/1'))['movs'] as List;
    final us = (await web('GET', 'usuarios')) as List;
    expect(movs.first['op'], us.firstWhere((u) => u['id'] == 'u4')['nombre']);
    expect(await saldoWeb('1'), 90);
  });

  test('cambiar de servidor: no se puede con operaciones sin subir y no mezcla datos', () async {
    await recargar(m1, 100);
    red.modo = 'cortada';
    await cobrar(m1, 10);
    app.guardarServidor('http://127.0.0.1:1');
    expect([app.api.servidor, app.pendientes], [red.url, 1]);
    expect(app.aviso, contains('sin subir'));
    await volverRed();
    expect(await saldoWeb('1'), 90);
    app.guardarServidor('http://127.0.0.1:1');
    await hasta(() => app.pantalla != Pantalla.inicio, 'salir del servidor anterior');
    final p = await SharedPreferences.getInstance();
    expect(app.api.servidor, 'http://127.0.0.1:1');
    expect(app.estado, isNull);
    expect(p.getKeys().where((k) => k.startsWith('cont_') || k.startsWith('cred_') || k == 'sesiones' || k == 'estado_cache'), isEmpty);
  });
}
