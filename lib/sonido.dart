/// Sonido y vibración (los mismos sonidos de las apps de iPass): cada resultado suena y vibra distinto.
library;

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/services.dart';

enum Sfx { scan, ok, warn, error, done }

class Sonido {
  final Map<Sfx, AudioPlayer> _p = {};
  bool _listo = false;

  Future<void> _play(Sfx s) async {
    try {
      if (!_listo) {
        _listo = true;
        await AudioPlayer.global.setAudioContext(
            AudioContextConfig(focus: AudioContextConfigFocus.mixWithOthers, route: AudioContextConfigRoute.speaker).build());
      }
      final p = _p.putIfAbsent(s, () => AudioPlayer()..setPlayerMode(PlayerMode.lowLatency));
      await p.stop();
      await p.play(AssetSource('sounds/${s.name}.wav'));
    } catch (_) {}
  }

  void detectado() {
    _play(Sfx.scan);
    HapticFeedback.selectionClick();
  }

  void ok() {
    _play(Sfx.ok);
    HapticFeedback.mediumImpact();
  }

  void listo() {
    _play(Sfx.done);
    HapticFeedback.lightImpact();
  }

  void error() {
    _play(Sfx.error);
    HapticFeedback.vibrate();
  }
}
