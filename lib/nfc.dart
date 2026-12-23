/// Lector NFC del celular (android/.../LectorNfc.kt).
library;

import 'package:flutter/services.dart';

import 'chip.dart';

class Nfc {
  static const _canal = MethodChannel('cashless/nfc');

  /// Mientras la app está abierta, los toques de chip llegan solo a ella. false = NFC apagado o no disponible.
  static Future<bool> empezar({required void Function(Chip) alAcercar, required void Function(bool protegida) alFallar}) async {
    _canal.setMethodCallHandler((c) async {
      if (c.method == 'fallo') return alFallar(c.arguments == true);
      if (c.method != 'chip') return;
      final a = Map<String, dynamic>.from(c.arguments as Map);
      alAcercar(ChipNfc('${a['uid']}', a['cap'] as int, a['ndef'] as Uint8List?, _grabar));
    });
    return await _canal.invokeMethod<bool>('empezar') ?? false;
  }

  static Future<String?> _grabar(String uid, Uint8List ndef) async {
    try {
      return await _canal.invokeMethod<String>('grabar', {'uid': uid, 'ndef': ndef});
    } on PlatformException {
      return 'la manilla se movió antes de terminar';
    }
  }
}
