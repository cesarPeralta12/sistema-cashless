/// Conexión con la API del sistema cashless (la misma que usa el panel web). La sesión es la cookie "sid".
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

const servidorPorDefecto = 'https://cashless.proshop.lat';

/// red = true: no sabemos si la operación llegó al servidor (se reintenta con el mismo identificador).
/// elegirEvento = true: la sesión no tiene evento (hay que elegir uno).
class ApiError implements Exception {
  ApiError(this.message, {this.status = 0, this.red = false, this.elegirEvento = false, this.enviado = false, this.chip = ''});
  final String message;
  final int status;
  final bool red;
  final bool elegirEvento;
  /// Sin respuesta, pero el pedido pudo llegar al servidor.
  final bool enviado;
  /// Problema con los datos del chip: «vacio», «copia» o «invalido».
  final String chip;
  @override
  String toString() => message;
}

class Api {
  Api(this._prefs);
  final SharedPreferences _prefs;
  final _http = http.Client();

  String get servidor => _prefs.getString('servidor') ?? servidorPorDefecto;
  set servidor(String v) => _prefs.setString('servidor', v.trim().replaceAll(RegExp(r'/+$'), ''));

  String? get sid => _prefs.getString('sid');
  set sid(String? v) => v == null ? _prefs.remove('sid') : _prefs.setString('sid', v);
  bool get conSesion => sid != null;
  void olvidarSesion() => _prefs.remove('sid');

  void _guardarCookie(http.Response r) {
    final sc = r.headers['set-cookie'];
    if (sc == null) return;
    final m = RegExp(r'(?:^|[,;]\s*)sid=([^;,]*)').firstMatch(sc);
    if (m == null) return;
    final v = m.group(1) ?? '';
    final vencida = RegExp(r'Expires=Thu, 01 Jan 1970', caseSensitive: false).hasMatch(sc) || RegExp(r'Max-Age=0').hasMatch(sc);
    if (v.isEmpty || vencida) {
      olvidarSesion();
    } else {
      _prefs.setString('sid', v);
    }
  }

  /// [otroSid]: sesión de otro usuario de este celular (para subir lo que dejó pendiente).
  Future<String> _llamar(String metodo, String ruta, [Map<String, dynamic>? body, String? otroSid, int segundos = 15]) async {
    final s0 = otroSid ?? sid;
    final uri = Uri.parse('$servidor/api/$ruta');
    final h = <String, String>{'Content-Type': 'application/json', if (s0 != null) 'Cookie': 'sid=$s0'};
    late http.Response r;
    try {
      final req = http.Request(metodo, uri)..headers.addAll(h);
      if (metodo != 'GET') req.body = jsonEncode(body ?? {});
      final s = await _http.send(req).timeout(Duration(seconds: segundos));
      r = await http.Response.fromStream(s).timeout(Duration(seconds: segundos));
    } on SocketException {
      throw ApiError('Sin conexión con el servidor. Revisa el internet e inténtalo de nuevo.', red: true);
    } on TimeoutException {
      throw ApiError('El servidor tardó demasiado en responder.', red: true, enviado: true);
    } on http.ClientException {
      throw ApiError('Se cortó la conexión.', red: true, enviado: true);
    }
    if (otroSid == null) _guardarCookie(r);
    final tipo = r.headers['content-type'] ?? '';
    if (!tipo.contains('application/json')) {
      throw ApiError('El servidor no está respondiendo. Inténtalo en un momento.', status: r.statusCode, red: true, enviado: true);
    }
    final texto = utf8.decode(r.bodyBytes);
    if (r.statusCode < 200 || r.statusCode >= 300) {
      if (r.statusCode == 401 && ruta != 'login' && otroSid == null) olvidarSesion();
      Map<String, dynamic>? j;
      try {
        j = jsonDecode(texto) as Map<String, dynamic>;
      } catch (_) {}
      final msg = j?['error']?.toString();
      throw ApiError((msg == null || msg.isEmpty) ? 'Error del servidor (${r.statusCode}).' : msg,
          status: r.statusCode, elegirEvento: j?['elegirEvento'] == true, chip: j?['chip'] is String ? j!['chip'] as String : '');
    }
    return texto;
  }

  Future<Map<String, dynamic>> get(String ruta) async => jsonDecode(await _llamar('GET', ruta)) as Map<String, dynamic>;
  Future<List<dynamic>> getLista(String ruta) async => jsonDecode(await _llamar('GET', ruta)) as List<dynamic>;
  Future<Map<String, dynamic>> post(String ruta, [Map<String, dynamic>? body, String? otroSid, int segundos = 15]) async =>
      jsonDecode(await _llamar('POST', ruta, body, otroSid, segundos)) as Map<String, dynamic>;
}
