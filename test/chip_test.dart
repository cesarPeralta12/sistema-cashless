import 'package:cashless/chip.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final clave = List<int>.generate(32, (i) => i);
  test('bloque firmado: ida y vuelta, y rechaza manipulación o copia', () {
    final d = DatosChip(evento: 7, cod: '000002', saldo: 12345, est: 'Activa', contador: 3);
    final b = d.bytes(clave, '04A1B2C3');
    expect(b.length, 32);
    final r = DatosChip.de(b, clave, '04A1B2C3')!;
    expect([r.evento, r.cod, r.saldo, r.est, r.contador], [7, '000002', 12345, 'Activa', 3]);
    final malo = b.sublist(0)..[14] ^= 1;
    expect(DatosChip.de(malo, clave, '04A1B2C3'), isNull);
    expect(DatosChip.de(b, clave, '04FFFFFF'), isNull);
    final n = r.con(saldo: r.saldo - 345);
    expect([n.saldo, n.contador], [12000, 4]);
  });
}
