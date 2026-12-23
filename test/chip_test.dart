import 'dart:convert';
import 'dart:typed_data';

import 'package:cashless/chip.dart';
import 'package:cashless/modelo.dart';
import 'package:cashless/reglas.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final clave = List<int>.generate(32, (i) => i);
  const uid = '04A1B2C3';
  DatosChip chip({int saldo = 10000, String est = 'Activa', bool restringido = false, int tope = 0, int gastado = 0, int dia = 0, int sinRed = 0, int version = 3}) => DatosChip(
      evento: 7, cod: '000002', saldo: saldo, est: est, contador: 10, mov: 5, restringido: restringido, tope: tope, gastado: gastado, dia: dia, sinRed: sinRed, version: version, t: 1000);

  test('bloque firmado: ida y vuelta, y rechaza manipulación o copia', () {
    final d = DatosChip(evento: 7, cod: '000002', saldo: 12345, est: 'Activa', contador: 3, mov: 987654, restringido: true, tope: 5000, gastado: 100, dia: 20000, sinRed: 30);
    final b = d.bytes(clave, uid);
    expect(b.length, DatosChip.largo);
    final r = DatosChip.de(b, clave, uid)!;
    expect(r.igual(d), isTrue);
    expect([r.contador, r.t], [3, d.t]);
    final malo = Uint8List.fromList(b)..[14] ^= 1;
    expect(DatosChip.de(malo, clave, uid), isNull);
    expect(DatosChip.de(b, clave, '04FFFFFF'), isNull);
    expect(DatosChip.eventoDe(b), 7);
  });

  test('gastar suma al día y a lo hecho sin internet; otro día empieza de cero', () {
    final a = chip(gastado: 500, dia: 100, sinRed: 200).tras(saldo: 9000, gasto: 1000, hoy: 100);
    expect([a.saldo, a.contador, a.gastado, a.sinRed, a.mov], [9000, 11, 1500, 1200, 5]);
    final b = chip(gastado: 500, dia: 99).tras(saldo: 9000, gasto: 1000, hoy: 100);
    expect([b.gastado, b.dia], [1000, 100]);
    expect(masViejo(5, 6), isTrue);
    expect(masViejo(65535, 2), isFalse);
  });

  test('lee chips de versiones anteriores, pero piden pasar por internet', () {
    final v3 = chip().bytes(clave, uid);
    for (final (v, n) in [(1, 24), (2, 28)]) {
      final cuerpo = [v, ...v3.sublist(1, n)];
      final firma = Hmac(sha256, clave).convert([...cuerpo, ...ascii.encode(uid)]).bytes.sublist(0, 8);
      final r = DatosChip.de(Uint8List.fromList([...cuerpo, ...firma]), clave, uid)!;
      expect([r.cod, r.saldo, r.version], ['000002', 10000, v]);
      expect(manillaNoUsable(Estado.de({}), r), contains('una vez con internet'));
    }
  });

  test('reglas sin internet', () {
    final e = Estado.de({
      'moneda': 'Bs', 'limCobro': 80, 'sinRed': {'cobro': 50, 'total': 100, 'horas': 6}, 'bajas': {'000002': 2000},
      'productos': [
        {'id': 1, 'punto': 'Barra', 'nombre': 'Cerveza', 'precio': 15, 'restringido': true, 'stock': 3},
        {'id': 2, 'punto': 'Barra', 'nombre': 'Agua', 'precio': 5},
      ],
    });
    String? cobro(DatosChip d, Map<int, int> items, double? monto, {Map<int, int> vendido = const {}}) =>
        cobroNoPermitido(e, d, 'Barra', items, totalDe(e, items, monto), hoy: 100, vendido: vendido);
    expect(cobro(chip(), {2: 2}, null), isNull);
    expect(cobro(chip(saldo: 900), {2: 2}, null), contains('insuficiente'));
    expect(cobro(chip(), {}, 60), contains('por vez'));
    expect(cobro(chip(), {}, 90), contains('máximo por cobro'));
    expect(cobro(chip(sinRed: 9500), {2: 2}, null), contains('límite sin internet'));
    expect(cobro(chip(restringido: true), {1: 1}, null), contains('no permitido'));
    expect(cobro(chip(restringido: true), {}, 5), contains('eligiendo los productos'));
    expect(cobro(chip(restringido: true), {2: 1}, null), isNull);
    expect(cobro(chip(tope: 2000, gastado: 1500, dia: 100), {2: 2}, null), contains('tope diario'));
    expect(cobro(chip(tope: 2000, gastado: 1500, dia: 99), {2: 2}, null), isNull);
    expect(cobro(chip(), {1: 2}, null, vendido: {1: 2}), contains('stock'));
    expect(manillaNoUsable(e, chip()), contains('baja'));
    final libre = Estado.de({'sinRed': {'horas': 6}});
    expect(manillaNoUsable(libre, chip()), isNull);
    expect(manillaNoUsable(libre, chip(), contador: 11), contains('copia'));
    expect(manillaNoUsable(libre, chip(), horas: 7), contains('6 horas'));
    expect(manillaNoUsable(libre, chip(est: 'Bloqueada')), contains('bloqueada'));
  });

  test('NDEF: ida y vuelta, conserva el enlace y lo quita si el chip es chico', () async {
    final datos = chip().bytes(clave, uid);
    Uint8List? mem;
    Future<String?> escribir(String _, Uint8List m) async {
      mem = m;
      return null;
    }

    await ChipNfc(uid, 144, null, escribir).grabar(datos, url: 'https://cashless.proshop.lat/saldo.html?c=000002&k=ABC123');
    expect(mem!.length + 2, lessThanOrEqualTo(128));
    var c = ChipNfc(uid, 144, mem, escribir);
    expect([mismosBytes(c.bloque, datos), c.tieneEnlace], [true, true]);
    final otro = chip(saldo: 500).bytes(clave, uid);
    await c.grabar(otro);
    c = ChipNfc(uid, 144, mem, escribir);
    expect([mismosBytes(c.bloque, otro), c.tieneEnlace], [true, true]);
    await ChipNfc(uid, 80, mem, escribir).grabar(datos);
    c = ChipNfc(uid, 80, mem, escribir);
    expect([mismosBytes(c.bloque, datos), c.tieneEnlace], [true, false]);
    await c.borrar();
    c = ChipNfc(uid, 80, mem, escribir);
    expect([c.bloque, c.tieneEnlace], [null, false]);
    expect(ChipNfc(uid, 80, Uint8List.fromList([0xD2, 0x10, 0x33, 1]), escribir).bloque, isNull);
  });
}
