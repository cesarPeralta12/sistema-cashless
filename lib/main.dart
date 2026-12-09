import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:nfc_manager/nfc_manager.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

import 'app_model.dart';
import 'pantallas.dart';
import 'ui/tokens.dart';
import 'ui/widgets.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(
    statusBarColor: Colors.transparent,
    statusBarIconBrightness: Brightness.light,
    systemNavigationBarColor: Brand.ink,
    systemNavigationBarIconBrightness: Brightness.light,
  ));
  await SystemChrome.setPreferredOrientations([DeviceOrientation.portraitUp]);
  WakelockPlus.enable();
  final model = AppModel(await SharedPreferences.getInstance());
  runApp(CashlessApp(model: model));
  model.iniciar();
}

class CashlessApp extends StatefulWidget {
  const CashlessApp({super.key, required this.model});
  final AppModel model;

  @override
  State<CashlessApp> createState() => _CashlessAppState();
}

class _CashlessAppState extends State<CashlessApp> with WidgetsBindingObserver {
  final _nav = GlobalKey<NavigatorState>();
  AppModel get m => widget.model;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    m.escanear = _escanear;
    _nfc();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    if (s == AppLifecycleState.resumed) _nfc();
  }

  /// Modo lector: mientras la app está abierta, los toques de chip llegan solo a ella.
  Future<void> _nfc() async {
    try {
      final disp = await NfcManager.instance.checkAvailability();
      m.set(() => m.hayNfc = disp == NfcAvailability.enabled);
      if (disp != NfcAvailability.enabled) return;
      try {
        await NfcManager.instance.stopSession();
      } catch (_) {}
      await NfcManager.instance.startSession(
        pollingOptions: {NfcPollingOption.iso14443, NfcPollingOption.iso15693, NfcPollingOption.iso18092},
        noPlatformSoundsAndroid: true,
        onDiscovered: (tag) async => m.alLeerChip(tag),
      );
    } catch (_) {
      m.set(() => m.hayNfc = false);
    }
  }

  Future<String?> _escanear() async {
    final ctx = _nav.currentContext;
    if (ctx == null) return null;
    return Navigator.of(ctx).push<String>(MaterialPageRoute(builder: (_) => const EscanerQr()));
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Cashless',
      navigatorKey: _nav,
      debugShowCheckedModeBanner: false,
      themeMode: ThemeMode.dark,
      darkTheme: buildTheme().copyWith(scaffoldBackgroundColor: Colors.transparent),
      builder: (context, child) => Backdrop(child: child ?? const SizedBox.shrink()),
      home: ListenableBuilder(listenable: m, builder: (context, _) => Raiz(m: m)),
    );
  }
}
