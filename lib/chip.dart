/// Chips NFC de las manillas: número de serie, enlace de saldo y bloque de datos firmado (modo sin internet).
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';

/// Registro NDEF: [tnf] 1 = conocido (enlace «U»), 2 = MIME.
class RegNdef {
  RegNdef(this.tnf, this.tipo, this.datos);
  final int tnf;
  final String tipo;
  final Uint8List datos;
}

/// Registro de enlace (tipo "U"), con el prefijo abreviado de https:// o http://.
RegNdef registroEnlace(String url) {
  final (pre, resto) = url.startsWith('https://') ? (4, url.substring(8)) : url.startsWith('http://') ? (3, url.substring(7)) : (0, url);
  return RegNdef(1, 'U', Uint8List.fromList([pre, ...utf8.encode(resto)]));
}

/// Mensaje NDEF en bytes (registros cortos: MB en el primero, ME en el último, SR en todos).
Uint8List bytesMensaje(List<RegNdef> rs) {
  final out = <int>[];
  for (final (i, r) in rs.indexed) {
    out.addAll([
      0x10 | r.tnf | (i == 0 ? 0x80 : 0) | (i == rs.length - 1 ? 0x40 : 0),
      r.tipo.length, r.datos.length, ...latin1.encode(r.tipo), ...r.datos,
    ]);
  }
  return Uint8List.fromList(out);
}

/// Registros de un mensaje NDEF. Los vacíos y lo que no se entiende se ignoran.
List<RegNdef> registrosDe(Uint8List? b) {
  final rs = <RegNdef>[];
  if (b == null) return rs;
  try {
    var i = 0;
    while (i < b.length) {
      final h = b[i++], nTipo = b[i++];
      var n = b[i++];
      if (h & 0x10 == 0) {
        n = n << 24 | b[i] << 16 | b[i + 1] << 8 | b[i + 2];
        i += 3;
      }
      final nId = h & 0x08 == 0 ? 0 : b[i++];
      final tipo = latin1.decode(b.sublist(i, i += nTipo));
      i += nId;
      final datos = b.sublist(i, i += n);
      if (h & 7 != 0 && n <= 255) rs.add(RegNdef(h & 7, tipo, datos));
      if (h & 0x40 != 0) break;
    }
  } on RangeError {
    return rs;
  }
  return rs;
}

// ---------- bloque de datos (modo sin internet) ----------
/// Tipo MIME del registro con los datos de la manilla. Los celulares de los clientes lo ignoran.
const tipoDatos = 'application/x-cl';

RegNdef registroDatos(Uint8List datos) => RegNdef(2, tipoDatos, datos);
bool _esDatos(RegNdef r) => r.tnf == 2 && r.tipo == tipoDatos;

/// Estados que caben en el chip.
const estadosChip = ['Disponible', 'Activa', 'Bloqueada', 'Cerrada'];

/// ¿El contador «a» es más viejo que «b»? (16 bits, da la vuelta)
bool masViejo(int a, int b) => a < b && b - a < 30000;

/// Lo que guarda el chip (51 bytes, el mismo formato que el servidor: sistema-cashless/chip.js): versión, evento, código,
/// saldo en centavos, estado, contador de operaciones, hora, último movimiento del servidor ya incluido en el saldo («mov»),
/// reglas del tipo de cliente (restringido y tope diario), lo gastado hoy, lo gastado sin internet desde la última vez con
/// red, y una firma HMAC-SHA256 (8 bytes) con la clave del evento y el número de serie del chip.
/// La firma impide inventar saldo con otra app y copiar el bloque a otro chip. Las versiones 1 y 2 se leen, pero necesitan
/// pasar una vez con internet para ponerse al día.
class DatosChip {
  DatosChip({required this.evento, required this.cod, required this.saldo, required this.est, required this.contador, this.mov = 0,
      this.restringido = false, this.tope = 0, this.gastado = 0, this.dia = 0, this.sinRed = 0, this.version = 3, int? t})
      : t = t ?? ahora();
  final int evento, saldo, contador, t, mov, tope, gastado, dia, sinRed, version;
  final bool restringido;
  final String cod, est;

  /// Diferencia entre la hora del servidor y la de este celular, en segundos: los chips se fechan con la del servidor.
  static int desfase = 0;
  static int ahora() => DateTime.now().millisecondsSinceEpoch ~/ 1000 + desfase;

  static const _cuerpos = {1: 24, 2: 28, 3: 43};
  static const largo = 51, maxCodigo = 8;

  /// Lo que el servidor indica grabar (montos en centavos).
  factory DatosChip.delServidor(Map<String, dynamic> c, int evento) => DatosChip(
        evento: evento,
        cod: '${c['cod']}',
        saldo: (c['saldo'] as num).toInt(),
        est: '${c['est']}',
        contador: ((c['cont'] as num).toInt() + 1) & 0xFFFF,
        mov: (c['mov'] as num).toInt(),
        restringido: c['restringido'] == true,
        tope: (c['tope'] as num).toInt(),
        gastado: (c['gastado'] as num).toInt(),
        dia: (c['dia'] as num).toInt(),
      );

  /// Siguiente versión tras una operación sin internet. [gasto] en centavos (0 en una recarga); [hoy] es el día del evento.
  DatosChip tras({required int saldo, int gasto = 0, int hoy = 0}) => DatosChip(
        evento: evento, cod: cod, saldo: saldo, est: est, contador: (contador + 1) & 0xFFFF, mov: mov, restringido: restringido, tope: tope,
        gastado: gasto == 0 ? gastado : (dia == hoy ? gastado : 0) + gasto, dia: gasto == 0 ? dia : hoy, sinRed: sinRed + gasto);

  /// ¿Guardan lo mismo? (sin contar la hora ni el contador)
  bool igual(DatosChip o) => version == o.version && evento == o.evento && cod == o.cod && saldo == o.saldo && est == o.est && mov == o.mov &&
      restringido == o.restringido && tope == o.tope && gastado == o.gastado && dia == o.dia && sinRed == o.sinRed;

  Uint8List _cuerpo() {
    final b = ByteData(43);
    b.setUint8(0, 3);
    b.setUint32(1, evento);
    final c = ascii.encode(cod.padRight(maxCodigo).substring(0, maxCodigo));
    for (var i = 0; i < maxCodigo; i++) {
      b.setUint8(5 + i, c[i]);
    }
    b.setInt32(13, saldo);
    b.setUint8(17, estadosChip.indexOf(est).clamp(0, 3));
    b.setUint16(18, contador);
    b.setUint32(20, t);
    b.setUint32(24, mov);
    b.setUint8(28, restringido ? 1 : 0);
    b.setUint32(29, tope);
    b.setUint32(33, gastado);
    b.setUint16(37, dia);
    b.setUint32(39, sinRed);
    return b.buffer.asUint8List();
  }

  static List<int> _firma(List<int> cuerpo, List<int> clave, String uid) =>
      Hmac(sha256, clave).convert([...cuerpo, ...ascii.encode(uid)]).bytes.sublist(0, 8);

  Uint8List bytes(List<int> clave, String uid) {
    final c = _cuerpo();
    return Uint8List.fromList([...c, ..._firma(c, clave, uid)]);
  }

  /// Evento que dice llevar el bloque, sin comprobar la firma (para avisar que la manilla es de otro evento).
  static int? eventoDe(Uint8List p) =>
      p.isNotEmpty && _cuerpos[p[0]] != null && p.length == _cuerpos[p[0]]! + 8 ? ByteData.sublistView(p).getUint32(1) : null;

  /// null si el bloque no es de este formato o la firma no coincide (manipulado o copiado de otro chip).
  static DatosChip? de(Uint8List p, List<int> clave, String uid) {
    final n = p.isEmpty ? null : _cuerpos[p[0]];
    if (n == null || p.length != n + 8) return null;
    final c = Uint8List.fromList(p.sublist(0, n));
    final f = _firma(c, clave, uid);
    for (var i = 0; i < 8; i++) {
      if (f[i] != p[n + i]) return null;
    }
    final b = ByteData.sublistView(c), v3 = p[0] == 3;
    return DatosChip(
      version: p[0],
      evento: b.getUint32(1),
      cod: ascii.decode(c.sublist(5, 13), allowInvalid: true).trim(),
      saldo: b.getInt32(13),
      est: estadosChip[b.getUint8(17).clamp(0, 3)],
      contador: b.getUint16(18),
      t: b.getUint32(20),
      mov: v3 ? b.getUint32(24) : 0,
      restringido: v3 && b.getUint8(28) & 1 == 1,
      tope: v3 ? b.getUint32(29) : 0,
      gastado: v3 ? b.getUint32(33) : 0,
      dia: v3 ? b.getUint16(37) : 0,
      sinRed: v3 ? b.getUint32(39) : 0,
    );
  }
}

String enHex(List<int> b) => b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
bool mismosBytes(List<int>? a, List<int>? b) => a != null && b != null && enHex(a) == enHex(b);

/// Un chip delante del celular. Separado del NFC para poder probar la app con chips simulados.
abstract class Chip {
  String get uid;

  /// Bloque de datos que traía al acercarlo, o null si está vacío.
  Uint8List? get bloque;
  bool get tieneEnlace;

  /// Graba los datos (y el enlace de saldo, si se indica) y vuelve a leer para comprobarlo. Devuelve el motivo si falló.
  Future<String?> grabar(Uint8List datos, {String? url});
  Future<String?> borrar();
}

class ChipNfc implements Chip {
  ChipNfc(this.uid, this.espacio, Uint8List? ndef, this._escribir) : _regs = registrosDe(ndef);
  @override
  final String uid;

  /// Bytes que admite el chip.
  final int espacio;
  final List<RegNdef> _regs;
  final Future<String?> Function(String uid, Uint8List ndef) _escribir;

  @override
  Uint8List? get bloque => _regs.where(_esDatos).firstOrNull?.datos;
  List<RegNdef> get _otros => _regs.where((r) => !_esDatos(r)).toList();
  @override
  bool get tieneEnlace => _otros.isNotEmpty;

  @override
  Future<String?> grabar(Uint8List datos, {String? url}) {
    var m = bytesMensaje([...(url != null ? [registroEnlace(url)] : _otros), registroDatos(datos)]);
    // Si el chip es chico, el saldo importa más que el enlace de consulta.
    if (m.length + 2 > espacio) m = bytesMensaje([registroDatos(datos)]);
    return _escribir(uid, m);
  }

  @override
  Future<String?> borrar() => _escribir(uid, bytesMensaje([RegNdef(0, '', Uint8List(0))]));
}

/// ¿Vale la pena volver a acercar la manilla, o el chip nunca va a poder grabarse?
bool tieneArreglo(String error) => error.contains('se movió') || error.contains('se retiró');

/// Código de manilla desde el texto de un QR: el enlace de consulta (…/saldo.html?c=000123&k=…) o solo el número.
String? codDeQr(String texto) {
  final t = texto.trim();
  String c = t;
  try {
    c = Uri.parse(t).queryParameters['c'] ?? t;
  } catch (_) {}
  final limpio = c.replaceAll(RegExp(r'[^A-Za-z0-9]'), '');
  if (limpio.isEmpty || limpio.length > 12) return null;
  return RegExp(r'^\d+$').hasMatch(limpio) ? limpio.padLeft(6, '0') : limpio.toUpperCase();
}
