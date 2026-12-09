/// Chips NFC de las manillas: número de serie, enlace de saldo y bloque de datos firmado (modo sin internet).
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:nfc_manager/ndef_record.dart';
import 'package:nfc_manager/nfc_manager.dart';
import 'package:nfc_manager/nfc_manager_android.dart';

/// Número de serie del chip en hexadecimal (así lo conoce el servidor).
String? uidDe(NfcTag tag) {
  final id = NfcTagAndroid.from(tag)?.id;
  if (id == null || id.isEmpty) return null;
  return id.map((b) => b.toRadixString(16).padLeft(2, '0')).join().toUpperCase();
}

/// Registro NDEF de enlace (tipo "U"), con el prefijo abreviado de https:// o http://.
NdefRecord registroEnlace(String url) {
  var pre = 0x00;
  var resto = url;
  if (url.startsWith('https://')) {
    pre = 0x04;
    resto = url.substring(8);
  } else if (url.startsWith('http://')) {
    pre = 0x03;
    resto = url.substring(7);
  }
  return NdefRecord(
    typeNameFormat: TypeNameFormat.wellKnown,
    type: Uint8List.fromList([0x55]),
    identifier: Uint8List(0),
    payload: Uint8List.fromList([pre, ...utf8.encode(resto)]),
  );
}

/// Mensaje NDEF en bytes (registros cortos: MB en el primero, ME en el último, SR en todos).
Uint8List bytesMensaje(List<NdefRecord> rs) {
  final out = <int>[];
  for (var i = 0; i < rs.length; i++) {
    final r = rs[i];
    var h = 0x10 | (r.typeNameFormat == TypeNameFormat.media ? 0x02 : 0x01);
    if (i == 0) h |= 0x80;
    if (i == rs.length - 1) h |= 0x40;
    out.addAll([h, r.type.length, r.payload.length, ...r.type, ...r.payload]);
  }
  return Uint8List.fromList(out);
}

/// Graba el enlace de consulta de saldo (el mismo del QR impreso) y, si se indica, el bloque de datos.
/// Devuelve null si salió bien, o el motivo.
Future<String?> grabarEnlace(NfcTag tag, String url, {Uint8List? datos}) =>
    grabarRegistros(tag, [registroEnlace(url), if (datos != null) registroDatos(datos)]);

/// Escribe el mensaje NDEF completo. No bloquea el chip.
Future<String?> grabarRegistros(NfcTag tag, List<NdefRecord> rs) async {
  final msg = NdefMessage(records: rs);
  final bytes = bytesMensaje(rs);
  try {
    final ndef = NdefAndroid.from(tag);
    if (ndef != null) {
      if (!ndef.isWritable) return 'el chip está bloqueado contra escritura';
      if (ndef.maxSize < bytes.length) return 'el chip no tiene espacio';
      await ndef.writeNdefMessage(msg);
      return null;
    }
    final f = NdefFormatableAndroid.from(tag);
    if (f != null) {
      await f.format(msg);
      return null;
    }
    return await _grabarUltralight(tag, bytes);
  } catch (_) {
    return 'se retiró el chip antes de terminar';
  }
}

/// Chips NTAG/Ultralight en blanco (sin formato): se escribe a mano la cabecera NDEF y el mensaje.
Future<String?> _grabarUltralight(NfcTag tag, Uint8List ndef) async {
  final ul = MifareUltralightAndroid.from(tag);
  if (ul == null) return 'el chip no admite enlaces';
  // Tamaño según el modelo (GET_VERSION): NTAG213 144 B, NTAG215 496 B, NTAG216 872 B.
  Uint8List? ver;
  try {
    ver = await ul.transceive(Uint8List.fromList([0x60]));
  } catch (_) {}
  final cc2 = switch (ver != null && ver.length > 6 ? ver[6] : -1) { 0x11 => 0x3E, 0x13 => 0x6D, _ => 0x12 };
  final tlv = [0x03, ndef.length, ...ndef, 0xFE];
  if (ndef.length > 254 || tlv.length > cc2 * 8) return 'el chip no tiene espacio';
  final cc = await ul.readPages(pageOffset: 3);
  if (cc[0] == 0) await ul.writePage(pageOffset: 3, data: Uint8List.fromList([0xE1, 0x10, cc2, 0x00]));
  final datos = [...tlv, ...List.filled((4 - tlv.length % 4) % 4, 0)];
  for (var i = 0; i < datos.length; i += 4) {
    await ul.writePage(pageOffset: 4 + i ~/ 4, data: Uint8List.fromList(datos.sublist(i, i + 4)));
  }
  return null;
}

// ---------- bloque de datos (modo sin internet) ----------
/// Tipo MIME del registro con los datos de la manilla. Los celulares de los clientes lo ignoran.
const tipoDatos = 'application/x-cl';

NdefRecord registroDatos(Uint8List datos) => NdefRecord(
      typeNameFormat: TypeNameFormat.media,
      type: Uint8List.fromList(ascii.encode(tipoDatos)),
      identifier: Uint8List(0),
      payload: datos,
    );

bool _esDatos(NdefRecord r) => r.typeNameFormat == TypeNameFormat.media && ascii.decode(r.type, allowInvalid: true) == tipoDatos;

/// Estados que caben en el chip.
const estadosChip = ['Disponible', 'Activa', 'Bloqueada', 'Cerrada'];

/// Lo que guarda el chip (32 bytes): versión, evento, código, saldo en centavos, estado, contador de operaciones,
/// hora de la última operación y una firma HMAC-SHA256 (8 bytes) con la clave del evento y el número de serie del chip.
/// La firma impide inventar saldo con otra app y copiar el bloque a otro chip.
class DatosChip {
  DatosChip({required this.evento, required this.cod, required this.saldo, required this.est, required this.contador, int? t})
      : t = t ?? DateTime.now().millisecondsSinceEpoch ~/ 1000;
  final int evento, saldo, contador, t;
  final String cod, est;

  static const _ver = 1, largo = 32;

  /// Siguiente versión: suma 1 al contador y pone la hora actual.
  DatosChip con({int? saldo, String? est}) =>
      DatosChip(evento: evento, cod: cod, saldo: saldo ?? this.saldo, est: est ?? this.est, contador: (contador + 1) & 0xFFFF);

  Uint8List _cuerpo() {
    final b = ByteData(24);
    b.setUint8(0, _ver);
    b.setUint32(1, evento);
    final c = ascii.encode(cod.padRight(8).substring(0, 8));
    for (var i = 0; i < 8; i++) {
      b.setUint8(5 + i, c[i]);
    }
    b.setInt32(13, saldo);
    b.setUint8(17, estadosChip.indexOf(est).clamp(0, 3));
    b.setUint16(18, contador);
    b.setUint32(20, t);
    return b.buffer.asUint8List();
  }

  static List<int> _firma(List<int> cuerpo, List<int> clave, String uid) =>
      Hmac(sha256, clave).convert([...cuerpo, ...ascii.encode(uid)]).bytes.sublist(0, 8);

  Uint8List bytes(List<int> clave, String uid) {
    final c = _cuerpo();
    return Uint8List.fromList([...c, ..._firma(c, clave, uid)]);
  }

  /// null si el bloque no es de este formato o la firma no coincide (manipulado o copiado de otro chip).
  static DatosChip? de(Uint8List p, List<int> clave, String uid) {
    if (p.length != largo || p[0] != _ver) return null;
    final c = Uint8List.fromList(p.sublist(0, 24));
    final f = _firma(c, clave, uid);
    for (var i = 0; i < 8; i++) {
      if (f[i] != p[24 + i]) return null;
    }
    final b = ByteData.sublistView(c);
    return DatosChip(
      evento: b.getUint32(1),
      cod: ascii.decode(c.sublist(5, 13), allowInvalid: true).trim(),
      saldo: b.getInt32(13),
      est: estadosChip[b.getUint8(17).clamp(0, 3)],
      contador: b.getUint16(18),
      t: b.getUint32(20),
    );
  }
}

/// Bloque de datos crudo que trae el chip al leerlo, si lo tiene.
Uint8List? bloqueDe(NfcTag tag) {
  for (final r in NdefAndroid.from(tag)?.cachedNdefMessage?.records ?? const <NdefRecord>[]) {
    if (_esDatos(r)) return r.payload;
  }
  return null;
}

/// Reescribe el bloque de datos y conserva el enlace que ya tenga el chip (o graba [url] si no tiene).
Future<String?> grabarDatos(NfcTag tag, Uint8List datos, {String? url}) {
  final otros = (NdefAndroid.from(tag)?.cachedNdefMessage?.records ?? const <NdefRecord>[]).where((r) => !_esDatos(r)).toList();
  if (otros.isEmpty && url != null) otros.add(registroEnlace(url));
  return grabarRegistros(tag, [...otros, registroDatos(datos)]);
}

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
