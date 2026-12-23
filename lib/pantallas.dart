/// Pantallas de la app, con la identidad visual de iPass (tokens.dart y widgets.dart).
library;

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import 'app_model.dart';
import 'modelo.dart';
import 'ui/tokens.dart';
import 'ui/widgets.dart';

// ---------- raíz: pantalla actual + capas (espera, resultado, serie, aviso) ----------
class Raiz extends StatelessWidget {
  const Raiz({super.key, required this.m});
  final AppModel m;

  @override
  Widget build(BuildContext context) {
    final pantalla = switch (m.pantalla) {
      Pantalla.cargando => const Center(child: CircularProgressIndicator(color: Brand.accent)),
      Pantalla.servidor => PantallaServidor(m: m),
      Pantalla.ingreso => PantallaIngreso(m: m),
      Pantalla.evento => PantallaEvento(m: m),
      Pantalla.inicio => PantallaInicio(m: m),
    };
    return Stack(children: [
      Positioned.fill(
        child: AnimatedSwitcher(
          duration: const Duration(milliseconds: 380),
          switchInCurve: Curves.easeOutCubic,
          child: KeyedSubtree(key: ValueKey(m.pantalla), child: pantalla),
        ),
      ),
      if (m.serie != null && m.espera == null) Capa(child: SerieChips(m: m, s: m.serie!)),
      if (m.espera != null) Capa(onFuera: m.cancelarEspera, child: EsperaManilla(m: m, e: m.espera!)),
      if (m.resultado != null) Capa(child: VerResultado(m: m, r: m.resultado!)),
      if (m.confirmar != null && m.resultado == null)
        Capa(
          onFuera: () => m.set(() => m.confirmar = null),
          child: Tarjeta(children: [
            const Icon(Icons.confirmation_number_outlined, color: Brand.highlight, size: 44),
            const SizedBox(height: 12),
            Text(m.confirmar!.titulo, style: Type.title, textAlign: TextAlign.center),
            const SizedBox(height: 10),
            for (final (i, x) in m.confirmar!.lineas.indexed)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(x, style: i == 0 ? Type.title.copyWith(fontSize: 18) : Type.body, textAlign: TextAlign.center),
              ),
            const SizedBox(height: 20),
            PrimaryButton(label: m.confirmar!.boton, icon: Icons.contactless_rounded, onPressed: m.confirmar!.onSi),
            const SizedBox(height: 8),
            TextButton(onPressed: () => m.set(() => m.confirmar = null), child: const Text('No, cancelar')),
          ]),
        ),
      if (m.aviso != null)
        Capa(
          onFuera: () => m.set(() => m.aviso = null),
          child: Tarjeta(children: [
            const Icon(Icons.info_outline_rounded, color: Brand.highlight, size: 40),
            const SizedBox(height: 12),
            Text(m.aviso!, style: Type.body, textAlign: TextAlign.center),
            const SizedBox(height: 18),
            PrimaryButton(label: 'Entendido', onPressed: () => m.set(() => m.aviso = null)),
          ]),
        ),
    ]);
  }
}

/// Capa modal: fondo oscuro y tarjeta centrada.
class Capa extends StatelessWidget {
  const Capa({super.key, required this.child, this.onFuera});
  final Widget child;
  final VoidCallback? onFuera;

  @override
  Widget build(BuildContext context) {
    return Positioned.fill(
      child: Material(
        color: Colors.black.withValues(alpha: 0.62),
        child: GestureDetector(
          onTap: onFuera,
          behavior: HitTestBehavior.opaque,
          child: SafeArea(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(22),
                child: GestureDetector(onTap: () {}, child: StaggerIn(child: child)),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class Tarjeta extends StatelessWidget {
  const Tarjeta({super.key, required this.children, this.borde});
  final List<Widget> children;
  final Color? borde;

  @override
  Widget build(BuildContext context) => SoftCard(
        color: Brand.surface2,
        borderColor: borde,
        padding: const EdgeInsets.all(24),
        child: Column(mainAxisSize: MainAxisSize.min, children: children),
      );
}

/// Página con desplazamiento y separación estándar.
class Pagina extends StatelessWidget {
  const Pagina({super.key, required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => ListView(
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
        children: [
          for (var i = 0; i < children.length; i++)
            Padding(padding: const EdgeInsets.only(bottom: 14), child: StaggerIn(index: i < 8 ? i : 8, child: children[i])),
        ],
      );
}

/// Campo de texto con controlador propio (y ojo si es clave).
class Campo extends StatefulWidget {
  const Campo({super.key, required this.label, required this.onChanged, this.valor = '', this.teclado, this.oculto = false, this.icono});
  final String label, valor;
  final ValueChanged<String> onChanged;
  final TextInputType? teclado;
  final bool oculto;
  final IconData? icono;

  @override
  State<Campo> createState() => _CampoState();
}

class _CampoState extends State<Campo> {
  late final c = TextEditingController(text: widget.valor);
  bool ver = false;

  @override
  void didUpdateWidget(Campo old) {
    super.didUpdateWidget(old);
    // Solo si quien usa el campo cambió el valor (por ejemplo, lo vació tras cobrar); no al escribir.
    if (widget.valor != old.valor && widget.valor != c.text) c.text = widget.valor;
  }

  @override
  Widget build(BuildContext context) => AppField(
        controller: c,
        label: widget.label,
        icon: widget.icono,
        keyboardType: widget.teclado,
        obscure: widget.oculto && !ver,
        onChanged: widget.onChanged,
        suffix: widget.oculto
            ? IconButton(
                icon: Icon(ver ? Icons.visibility_off_rounded : Icons.visibility_rounded, color: Brand.muted),
                tooltip: ver ? 'Ocultar' : 'Mostrar',
                onPressed: () => setState(() => ver = !ver),
              )
            : null,
      );
}

/// Opciones en píldoras seleccionables.
class Opciones<T> extends StatelessWidget {
  const Opciones({super.key, required this.ops, required this.sel, required this.onSel, this.texto});
  final List<T> ops;
  final T? sel;
  final ValueChanged<T> onSel;
  final String Function(T)? texto;

  @override
  Widget build(BuildContext context) => Wrap(
        spacing: 8,
        runSpacing: 8,
        children: [
          for (final o in ops)
            PressScale(
              onTap: () => onSel(o),
              radius: 99,
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 180),
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                decoration: BoxDecoration(
                  color: o == sel ? Brand.accent.withValues(alpha: 0.22) : Brand.surface,
                  borderRadius: BorderRadius.circular(99),
                  border: Border.all(color: o == sel ? Brand.accent : Brand.stroke, width: o == sel ? 1.6 : 1),
                ),
                child: Text(texto?.call(o) ?? '$o',
                    style: TextStyle(fontFamily: Fonts.body, fontSize: 14, fontWeight: FontWeight.w600, color: o == sel ? Brand.text : Brand.muted)),
              ),
            ),
        ],
      );
}

// ---------- servidor ----------
class PantallaServidor extends StatefulWidget {
  const PantallaServidor({super.key, required this.m});
  final AppModel m;
  @override
  State<PantallaServidor> createState() => _PantallaServidorState();
}

class _PantallaServidorState extends State<PantallaServidor> {
  late String url = widget.m.api.servidor;
  @override
  Widget build(BuildContext context) => Scaffold(
        body: SafeArea(
          child: Pagina(children: [
            const SizedBox(height: 20),
            const Text('Servidor', style: Type.hero),
            const Text('Dirección del sistema cashless.', style: Type.muted),
            Campo(label: 'Dirección', valor: url, teclado: TextInputType.url, icono: Icons.link_rounded, onChanged: (v) => url = v),
            PrimaryButton(label: 'Conectar', icon: Icons.wifi_rounded, onPressed: () => widget.m.guardarServidor(url)),
          ]),
        ),
      );
}

// ---------- ingreso (login) ----------
class PantallaIngreso extends StatefulWidget {
  const PantallaIngreso({super.key, required this.m});
  final AppModel m;
  @override
  State<PantallaIngreso> createState() => _PantallaIngresoState();
}

class _PantallaIngresoState extends State<PantallaIngreso> {
  Usuario? sel;
  String clave = '';

  @override
  Widget build(BuildContext context) {
    final m = widget.m;
    return Scaffold(
      body: SafeArea(
        child: Pagina(children: [
          const SizedBox(height: 18),
          const Align(alignment: Alignment.centerLeft, child: BrandMark(height: 30, suffix: 'CASHLESS')),
          const SizedBox(height: 6),
          const Text('Iniciar sesión', style: Type.hero),
          const Text('Elige tu usuario.', style: Type.muted),
          if (m.usuarios.isEmpty) const Text('No hay usuarios activos de cobro, caja o supervisión.', style: Type.muted),
          for (final u in m.usuarios)
            PressScale(
              onTap: () => setState(() {
                sel = u;
                clave = '';
              }),
              child: SoftCard(
                padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
                color: sel?.id == u.id ? Brand.accent.withValues(alpha: 0.18) : null,
                borderColor: sel?.id == u.id ? Brand.accent : null,
                child: Row(children: [
                  Icon(Icons.person_rounded, color: sel?.id == u.id ? Brand.pink : Brand.muted),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(u.nombre, style: Type.heading),
                      Text(nombreRol(u.rol), style: Type.muted),
                    ]),
                  ),
                ]),
              ),
            ),
          if (sel != null) ...[
            Campo(
              key: ValueKey(sel!.id),
              label: sel!.pin ? 'PIN' : 'Contraseña',
              oculto: true,
              icono: Icons.lock_rounded,
              teclado: sel!.pin ? TextInputType.number : TextInputType.visiblePassword,
              onChanged: (v) => setState(() => clave = v),
            ),
            PrimaryButton(
              label: 'Ingresar',
              icon: Icons.login_rounded,
              loading: m.ocupado,
              onPressed: clave.isEmpty ? null : () => m.ingresar(sel!, clave),
            ),
          ],
          TextButton(onPressed: () => m.set(() => m.pantalla = Pantalla.servidor), child: Text('Servidor: ${m.api.servidor}', style: const TextStyle(fontSize: 12))),
        ]),
      ),
    );
  }
}

// ---------- evento ----------
class PantallaEvento extends StatelessWidget {
  const PantallaEvento({super.key, required this.m});
  final AppModel m;

  @override
  Widget build(BuildContext context) {
    final e = m.estado;
    final lista = e?.eventos ?? const <Evento>[];
    return Scaffold(
      body: SafeArea(
        child: Pagina(children: [
          const SizedBox(height: 16),
          const Text('Elige el evento', style: Type.hero),
          Text('${m.yo?.nombre ?? ''}: todo lo que hagas quedará en este evento.', style: Type.muted),
          if (lista.isEmpty) const Text('No tienes eventos asignados. Pide a un administrador que te asigne a uno.', style: Type.muted),
          for (final ev in lista)
            PressScale(
              onTap: m.ocupado ? null : () => m.elegirEvento(ev),
              child: SoftCard(
                padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
                borderColor: e?.evento?.id == ev.id ? Brand.accent : null,
                child: Row(children: [
                  const Icon(Icons.event_rounded, color: Brand.pink),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(ev.nombre, style: Type.heading),
                      Text([ev.lugar, ev.moneda].where((x) => x.isNotEmpty).join(' · '), style: Type.muted),
                    ]),
                  ),
                  if (ev.ipass) const Padding(padding: EdgeInsets.only(right: 6), child: Pill('iPass', color: Brand.pink, small: true)),
                  Pill(ev.cerrado ? 'Cerrado' : 'Abierto', color: ev.cerrado ? Brand.muted : Brand.highlight, small: true),
                ]),
              ),
            ),
          if (e?.evento != null) GhostButton(label: 'Volver', icon: Icons.arrow_back_rounded, onPressed: () => m.set(() => m.pantalla = Pantalla.inicio)),
          GhostButton(label: 'Cerrar sesión', icon: Icons.logout_rounded, onPressed: m.salir),
        ]),
      ),
    );
  }
}

// ---------- inicio: barra superior + pestañas ----------
class PantallaInicio extends StatelessWidget {
  const PantallaInicio({super.key, required this.m});
  final AppModel m;

  @override
  Widget build(BuildContext context) {
    final yo = m.yo;
    if (yo == null) return const SizedBox.shrink();
    final secs = m.secciones;
    final ev = m.estado?.evento;
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: Column(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 10, 14, 6),
            child: Row(children: [
              Expanded(
                child: PressScale(
                  onTap: m.cambiarEvento,
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(ev?.nombre ?? m.estado?.negocio ?? 'Cashless', style: Type.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                    Row(children: [
                      Flexible(child: Text(yo.nombre == nombreRol(yo.rol) ? yo.nombre : '${yo.nombre} · ${nombreRol(yo.rol)}', style: Type.muted, overflow: TextOverflow.ellipsis)),
                      const SizedBox(width: 6),
                      const Icon(Icons.swap_horiz_rounded, size: 16, color: Brand.highlight),
                    ]),
                  ]),
                ),
              ),
              RoundIconButton(icon: Icons.refresh_rounded, tooltip: 'Actualizar', onTap: m.refrescar),
              const SizedBox(width: 8),
              RoundIconButton(icon: Icons.logout_rounded, tooltip: 'Salir', onTap: m.salir),
            ]),
          ),
          if (m.sinRed || m.pendientes > 0 || m.conflictos.isNotEmpty)
            PressScale(
              onTap: () => m.conflictos.isEmpty ? m.sincronizar() : _verConflictos(context),
              child: Container(
                width: double.infinity,
                margin: const EdgeInsets.fromLTRB(20, 4, 20, 4),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                decoration: BoxDecoration(
                    color: (m.conflictos.isNotEmpty ? Brand.redDeep : Brand.surface), borderRadius: BorderRadius.circular(14), border: Border.all(color: Brand.stroke)),
                child: Row(children: [
                  Icon(m.sinRed ? Icons.cloud_off_rounded : Icons.cloud_upload_rounded, size: 18, color: Brand.highlight),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      [
                        if (m.sinRed) 'Sin internet',
                        if (m.pendientes > 0) '${m.pendientes} por subir',
                        if (m.conflictos.isNotEmpty) '${m.conflictos.length} sin registrar: toca para ver',
                      ].join(' · '),
                      style: Type.body.copyWith(fontSize: 13.5),
                    ),
                  ),
                ]),
              ),
            ),
          if (!m.hayNfc)
            Container(
              width: double.infinity,
              margin: const EdgeInsets.fromLTRB(20, 4, 20, 4),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(color: Brand.redDeep, borderRadius: BorderRadius.circular(14)),
              child: const Text('NFC apagado o no disponible: actívalo en los ajustes del teléfono.', style: Type.body, textAlign: TextAlign.center),
            ),
          Expanded(
            child: switch (m.seccion) {
              Seccion.ingreso => PantallaManillas(m: m),
              Seccion.recarga => PantallaRecarga(m: m),
              Seccion.cobro => PantallaCobro(m: m),
            },
          ),
        ]),
      ),
      bottomNavigationBar: secs.length < 2
          ? null
          : NavigationBarTheme(
              data: NavigationBarThemeData(
                backgroundColor: Brand.surface,
                indicatorColor: Brand.accent.withValues(alpha: 0.28),
                labelTextStyle: WidgetStateProperty.resolveWith((s) => TextStyle(
                    fontFamily: Fonts.body, fontSize: 12.5, fontWeight: FontWeight.w600, color: s.contains(WidgetState.selected) ? Brand.text : Brand.muted)),
                iconTheme: WidgetStateProperty.resolveWith((s) => IconThemeData(color: s.contains(WidgetState.selected) ? Brand.text : Brand.muted)),
              ),
              child: NavigationBar(
                selectedIndex: secs.indexOf(m.seccion).clamp(0, secs.length - 1),
                onDestinationSelected: (i) => m.set(() => m.seccion = secs[i]),
                destinations: [
                  for (final s in secs)
                    NavigationDestination(
                      icon: Icon(switch (s) {
                        Seccion.ingreso => Icons.qr_code_scanner_rounded,
                        Seccion.recarga => Icons.account_balance_wallet_rounded,
                        Seccion.cobro => Icons.point_of_sale_rounded,
                      }),
                      label: switch (s) { Seccion.ingreso => 'Ingreso', Seccion.recarga => 'Recarga', Seccion.cobro => 'Cobro' },
                    ),
                ],
              ),
            ),
    );
  }

  void _verConflictos(BuildContext context) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => Padding(
        padding: const EdgeInsets.all(22),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text('Operaciones que no se registraron', style: Type.title),
          const SizedBox(height: 6),
          const Text('Se hicieron sin internet. El servidor las guardó para que un supervisor las revise en el panel web, en «Sin internet».',
              style: Type.muted),
          const SizedBox(height: 12),
          ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.of(ctx).size.height * 0.5),
            child: ListView(shrinkWrap: true, children: [
              for (final c in m.conflictos)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: Text(
                    '${c['ruta'] == 'cobros' ? 'Cobro' : c['ruta'] == 'recargas' ? 'Recarga' : 'Aviso'} · #${(c['body'] as Map)['cod']} · '
                    '${DateFormat('dd/MM HH:mm').format(DateTime.fromMillisecondsSinceEpoch((c['t'] as num).toInt()))}\n${c['error']}',
                    style: Type.body.copyWith(fontSize: 14),
                  ),
                ),
            ]),
          ),
          const SizedBox(height: 14),
          GhostButton(
            label: 'Ya las revisé',
            icon: Icons.check_rounded,
            onPressed: () {
              m.borrarConflictos();
              Navigator.pop(ctx);
            },
          ),
        ]),
      ),
    );
  }
}

// ---------- cobro ----------
class PantallaCobro extends StatefulWidget {
  const PantallaCobro({super.key, required this.m});
  final AppModel m;
  @override
  State<PantallaCobro> createState() => _PantallaCobroState();
}

class _PantallaCobroState extends State<PantallaCobro> {
  String? punto;
  bool elegido = false; // el operador ya fijó su punto en este turno
  Map<int, int> carrito = {};
  String libre = '';

  @override
  Widget build(BuildContext context) {
    final m = widget.m;
    final e = m.estado;
    if (e == null) return const SizedBox.shrink();
    final puntos = m.misPuntos('venta');
    // El operador queda fijo en un punto. Si solo tiene uno, se elige solo.
    if (punto != null && !puntos.contains(punto)) { punto = null; elegido = false; }
    if (puntos.length == 1) { punto = puntos.first; elegido = true; }
    final lista = e.productos.where((p) => p.punto == punto).toList();
    final total = lista.isNotEmpty
        ? carrito.entries.fold<double>(0, (s, x) => s + (lista.where((p) => p.id == x.key).firstOrNull?.precio ?? 0) * x.value)
        : double.tryParse(libre.replaceAll(',', '.')) ?? 0;
    return Pagina(children: [
      Row(children: [
        const Expanded(child: Text('Cobro', style: Type.hero)),
        PressScale(
          onTap: m.abrirFicha,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
            decoration: BoxDecoration(
              color: Colors.black.withValues(alpha: 0.38),
              borderRadius: BorderRadius.circular(999),
              border: Border.all(color: Brand.stroke),
            ),
            child: const Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(Icons.contactless_rounded, size: 18, color: Brand.text),
              SizedBox(width: 7),
              Text('Analizar chip', style: TextStyle(color: Brand.text, fontWeight: FontWeight.w600, fontSize: 14)),
            ]),
          ),
        ),
      ]),
      if (m.manilla != null) FichaManilla(m: m, f: m.manilla!, onActivar: () {}, soloLectura: true),
      if (puntos.isEmpty)
        const Text('No tienes puntos de venta abiertos. En el panel: Configuración → Puntos → Ajustes (tipo Venta, abierto y con tus operadores).',
            style: Type.muted)
      else if (!elegido) ...[
        const SectionLabel('¿En qué punto estás?'),
        Opciones<String>(ops: puntos, sel: punto, onSel: (p) => setState(() {
              punto = p;
              elegido = true;
              carrito = {};
            })),
        const Text('Quedarás fijo en ese punto. Para cambiar, usa «Cambiar de punto».', style: Type.muted),
      ]
      else ...[
        Row(children: [
          Expanded(child: Pill('Estás en: $punto', icon: Icons.storefront_rounded, color: Brand.pink)),
          if (puntos.length > 1) ...[
            const SizedBox(width: 8),
            PressScale(
              onTap: () => setState(() { elegido = false; carrito = {}; }),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                decoration: BoxDecoration(
                  color: Colors.black.withValues(alpha: 0.38),
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(color: Brand.stroke),
                ),
                child: const Text('Cambiar', style: TextStyle(color: Brand.text, fontWeight: FontWeight.w600, fontSize: 13)),
              ),
            ),
          ],
        ]),
        if (lista.isEmpty)
          Campo(label: 'Monto (${e.moneda})', valor: libre, teclado: const TextInputType.numberWithOptions(decimal: true), onChanged: (v) => setState(() => libre = v))
        else
          for (final p in lista) _producto(e.moneda, p),
        SoftCard(
          child: Row(children: [
            const Expanded(child: SectionLabel('Total')),
            Text(dinero(e.moneda, total), style: Type.number.copyWith(color: Brand.highlight)),
          ]),
        ),
        PrimaryButton(
          label: total > 0 ? 'Cobrar ${dinero(e.moneda, total)}' : 'Cobrar',
          icon: Icons.contactless_rounded,
          onPressed: total > 0 && punto != null
              ? () {
                  m.cobrar(punto!, lista.isEmpty ? {} : Map.of(carrito), lista.isEmpty ? total : null);
                  setState(() {
                    carrito = {};
                    libre = '';
                  });
                }
              : null,
        ),
      ],
    ]);
  }

  Widget _producto(String moneda, Producto p) {
    final c = carrito[p.id] ?? 0;
    final agotado = p.stock != null && c >= p.stock!;
    return SoftCard(
      padding: const EdgeInsets.fromLTRB(18, 12, 10, 12),
      borderColor: c > 0 ? Brand.accent.withValues(alpha: 0.6) : null,
      child: Row(children: [
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(p.nombre, style: Type.heading),
            Text(dinero(moneda, p.precio) + (p.stock == null ? '' : p.stock == 0 ? ' · Agotado' : ' · Quedan ${p.stock}'), style: Type.muted),
          ]),
        ),
        if (c > 0) ...[
          IconButton(
            icon: const Icon(Icons.remove_rounded),
            onPressed: () => setState(() => c > 1 ? carrito[p.id] = c - 1 : carrito.remove(p.id)),
          ),
          Text('$c', style: Type.heading.copyWith(color: Brand.highlight)),
        ],
        IconButton(
          icon: const Icon(Icons.add_rounded),
          color: Brand.pink,
          onPressed: agotado ? null : () => setState(() => carrito[p.id] = c + 1),
        ),
      ]),
    );
  }
}

// ---------- abrir turno de caja desde el celular ----------
class AbrirTurno extends StatefulWidget {
  const AbrirTurno({super.key, required this.m});
  final AppModel m;
  @override
  State<AbrirTurno> createState() => _AbrirTurnoState();
}

class _AbrirTurnoState extends State<AbrirTurno> {
  String inicial = '';

  @override
  Widget build(BuildContext context) {
    final m = widget.m;
    final e = m.estado!;
    final v = double.tryParse(inicial.replaceAll(',', '.')) ?? 0;
    return Tarjeta(borde: Brand.amber, children: [
      const Text('Abre tu turno de caja', style: Type.title),
      const SizedBox(height: 6),
      const Text(
        'Pon el efectivo con el que inicias la caja. Queda registrado y también aparece en el panel web. '
        'Si ya abriste tu turno en la web, toca Actualizar arriba.',
        style: Type.muted,
      ),
      const SizedBox(height: 14),
      Campo(
        label: 'Efectivo inicial (${e.moneda})',
        valor: inicial,
        icono: Icons.account_balance_wallet_rounded,
        teclado: const TextInputType.numberWithOptions(decimal: true),
        onChanged: (x) => setState(() => inicial = x),
      ),
      const SizedBox(height: 14),
      PrimaryButton(
        label: v > 0 ? 'Abrir turno con ${dinero(e.moneda, v)}' : 'Abrir turno',
        icon: Icons.lock_open_rounded,
        loading: m.ocupado,
        onPressed: v > 0 && !m.ocupado ? () => m.abrirTurno(v) : null,
      ),
    ]);
  }
}

// ---------- recarga ----------
class PantallaRecarga extends StatefulWidget {
  const PantallaRecarga({super.key, required this.m});
  final AppModel m;
  @override
  State<PantallaRecarga> createState() => _PantallaRecargaState();
}

class _PantallaRecargaState extends State<PantallaRecarga> {
  String monto = '';
  String? metodo, punto;

  @override
  Widget build(BuildContext context) {
    final m = widget.m;
    final e = m.estado;
    if (e == null) return const SizedBox.shrink();
    metodo ??= e.metodos.isEmpty ? null : e.metodos.first;
    final puntos = m.misPuntos('recarga');
    if (punto == null || !puntos.contains(punto)) punto = puntos.isEmpty ? null : puntos.first;
    final v = double.tryParse(monto.replaceAll(',', '.')) ?? 0;
    return Pagina(children: [
      const Text('Recarga', style: Type.hero),
      if (m.yo?.rol == 'caja' && !e.turnoAbierto)
        AbrirTurno(m: m)
      else if (e.metodos.isEmpty)
        const Text('No hay métodos de recarga. Créalos en el panel.', style: Type.muted)
      else ...[
        Campo(
            label: 'Monto (${e.moneda})',
            valor: monto,
            icono: Icons.payments_rounded,
            teclado: const TextInputType.numberWithOptions(decimal: true),
            onChanged: (x) => setState(() => monto = x)),
        Opciones<int>(ops: const [50, 100, 200, 500], sel: int.tryParse(monto), texto: (n) => '${e.moneda} $n', onSel: (n) => setState(() {
          final actual = double.tryParse(monto.replaceAll(',', '.')) ?? 0;
          final total = actual + n;
          monto = total == total.roundToDouble() ? '${total.toInt()}' : '$total';
        })),
        const SectionLabel('Método'),
        Opciones<String>(ops: e.metodos, sel: metodo, onSel: (x) => setState(() => metodo = x)),
        if (puntos.length > 1) ...[
          const SectionLabel('Punto de recarga'),
          Opciones<String>(ops: puntos, sel: punto, onSel: (x) => setState(() => punto = x)),
        ] else if (punto != null)
          Pill('Punto: $punto', icon: Icons.storefront_rounded, color: Brand.pink),
        PrimaryButton(
          label: v > 0 ? 'Recargar ${dinero(e.moneda, v)}' : 'Recargar',
          icon: Icons.add_card_rounded,
          onPressed: v > 0 && metodo != null
              ? () {
                  m.recargar(v, metodo!, punto);
                  setState(() => monto = '');
                }
              : null,
        ),
      ],
    ]);
  }
}

// ---------- ingreso: manillas, entradas y chips ----------
class PantallaManillas extends StatefulWidget {
  const PantallaManillas({super.key, required this.m});
  final AppModel m;
  @override
  State<PantallaManillas> createState() => _PantallaManillasState();
}

class _PantallaManillasState extends State<PantallaManillas> {
  String cod = '', perdida = '', desde = '1', entrada = '';

  @override
  Widget build(BuildContext context) {
    final m = widget.m;
    final f = m.manilla;
    final admin = m.yo?.rol == 'admin';
    return Pagina(children: [
      const Text('Ingreso', style: Type.hero),
      SoftCard(
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const SectionLabel('Manilla'),
          const SizedBox(height: 4),
          const Text('Acerca la manilla para ver su saldo, activarla o bloquearla.', style: Type.muted),
          const SizedBox(height: 14),
          PrimaryButton(label: 'Leer manilla', icon: Icons.contactless_rounded, onPressed: m.abrirFicha),
        ]),
      ),
      if (f != null) FichaManilla(m: m, f: f, onActivar: () => _activar(context, f)),
      if (m.yo?.rol != 'punto' && m.yo?.rol != 'contador')
        _seccion('Canjear entrada', 'QR de la entrada → acerca la manilla.', [
          PrimaryButton(
            label: 'Escanear entrada',
            icon: Icons.qr_code_scanner_rounded,
            onPressed: () async {
              final t = await m.escanear?.call();
              if (t != null) m.canjear(t);
            },
          ),
          GhostButton(label: 'Escribir código', icon: Icons.keyboard_rounded, onPressed: () => _hoja(context, 'Canjear entrada', 'Escribe el código de la entrada.', (setS) => [
                Campo(label: 'Código de la entrada', valor: entrada, onChanged: (v) => setS(() => entrada = v.trim())),
                PrimaryButton(label: 'Canjear', icon: Icons.check_rounded, onPressed: entrada.isEmpty ? null : () { m.canjear(entrada); entrada = ''; Navigator.pop(context); }),
              ])),
        ]),
      const Padding(padding: EdgeInsets.only(left: 4, top: 6), child: SectionLabel('Más opciones')),
      GridView.count(
        crossAxisCount: 2,
        shrinkWrap: true,
        physics: const NeverScrollableScrollPhysics(),
        mainAxisSpacing: 12,
        crossAxisSpacing: 12,
        childAspectRatio: 1.45,
        children: [
          _tile(Icons.nfc_rounded, 'Registrar chips', 'En serie: #1, #2…', () => _hoja(context, 'Registrar chips', 'Acerca los chips uno tras otro: #1, #2, #3…', (setS) => [
                Campo(label: 'Desde #', valor: desde, teclado: TextInputType.number, onChanged: (v) => setS(() => desde = v.replaceAll(RegExp(r'\D'), ''))),
                PrimaryButton(label: 'Empezar', icon: Icons.nfc_rounded, onPressed: (int.tryParse(desde) ?? 0) >= 1 ? () { Navigator.pop(context); m.empezarSerie(int.parse(desde)); } : null),
              ])),
          _tile(Icons.link_rounded, 'Vincular chip', 'Un código, un chip', () => _hoja(context, 'Vincular chip', 'Código de la manilla → acerca su chip.', (setS) => [
                Campo(label: 'Código', valor: cod, teclado: TextInputType.number, onChanged: (v) => setS(() => cod = v.replaceAll(RegExp(r'[^A-Za-z0-9]'), ''))),
                PrimaryButton(label: 'Vincular chip', icon: Icons.link_rounded, onPressed: cod.isEmpty ? null : () { Navigator.pop(context); m.vincular(cod); cod = ''; }),
              ])),
          _tile(Icons.swap_horiz_rounded, 'Manilla perdida', 'Bloquear o reponer', () => _hoja(context, 'Manilla perdida', 'Bloquéala y pasa su saldo a una nueva.', (setS) => [
                Campo(label: 'Código', valor: perdida, teclado: TextInputType.number, onChanged: (v) => setS(() => perdida = v.replaceAll(RegExp(r'[^A-Za-z0-9]'), ''))),
                Row(children: [
                  Expanded(child: GhostButton(label: 'Bloquear', icon: Icons.block_rounded, onPressed: perdida.isEmpty ? null : () { Navigator.pop(context); m.bloquear(perdida, 'Perdida'); })),
                  const SizedBox(width: 10),
                  Expanded(child: PrimaryButton(label: 'Reponer', icon: Icons.swap_horiz_rounded, onPressed: perdida.isEmpty ? null : () { Navigator.pop(context); m.reponer(perdida); perdida = ''; })),
                ]),
              ])),
          if (admin) _tile(Icons.delete_outline_rounded, 'Borrar chip', 'Deja el chip vacío', m.borrarDatosChip, peligro: true),
        ],
      ),
    ]);
  }

  Widget _tile(IconData icono, String titulo, String sub, VoidCallback onTap, {bool peligro = false}) => Material(
        color: Brand.surface2,
        borderRadius: BorderRadius.circular(20),
        child: InkWell(
          borderRadius: BorderRadius.circular(20),
          onTap: widget.m.ocupado ? null : onTap,
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
              Icon(icono, color: peligro ? Colors.redAccent : Brand.pink, size: 28),
              Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(titulo, style: Type.title.copyWith(fontSize: 16), maxLines: 1, overflow: TextOverflow.ellipsis),
                const SizedBox(height: 2),
                Text(sub, style: Type.muted.copyWith(fontSize: 12), maxLines: 1, overflow: TextOverflow.ellipsis),
              ]),
            ]),
          ),
        ),
      );

  void _hoja(BuildContext context, String titulo, String ayuda, List<Widget> Function(StateSetter setS) hijos) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setS) => Padding(
          padding: EdgeInsets.fromLTRB(22, 22, 22, 22 + MediaQuery.of(ctx).viewInsets.bottom),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(titulo, style: Type.title),
            const SizedBox(height: 4),
            Text(ayuda, style: Type.muted),
            for (final h in hijos((fn) { setS(fn); setState(() {}); })) Padding(padding: const EdgeInsets.only(top: 14), child: h),
          ]),
        ),
      ),
    );
  }

  Widget _seccion(String titulo, String ayuda, List<Widget> hijos) => SoftCard(
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          SectionLabel(titulo),
          const SizedBox(height: 4),
          Text(ayuda, style: Type.muted),
          for (final h in hijos) Padding(padding: const EdgeInsets.only(top: 12), child: h),
        ]),
      );

  void _activar(BuildContext context, Manilla f) {
    final m = widget.m;
    var cli = '', doc = '', tel = '';
    final tipos = m.estado?.tipos ?? const <String>[];
    String? tipo = tipos.isEmpty ? null : tipos.first;
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setS) => Padding(
          padding: EdgeInsets.fromLTRB(22, 22, 22, 22 + MediaQuery.of(ctx).viewInsets.bottom),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text('Activar manilla #${f.cod}', style: Type.title),
            const SizedBox(height: 14),
            Campo(label: 'Nombre (opcional)', onChanged: (v) => cli = v),
            const SizedBox(height: 10),
            Campo(label: 'Documento (opcional)', onChanged: (v) => doc = v),
            const SizedBox(height: 10),
            Campo(label: 'Teléfono (opcional)', teclado: TextInputType.phone, onChanged: (v) => tel = v),
            if (tipos.isNotEmpty) ...[
              const SizedBox(height: 14),
              const SectionLabel('Tipo de cliente'),
              const SizedBox(height: 8),
              Opciones<String>(ops: tipos, sel: tipo, onSel: (x) => setS(() => tipo = x)),
            ],
            const SizedBox(height: 18),
            PrimaryButton(
              label: 'Activar',
              icon: Icons.check_rounded,
              onPressed: () {
                m.activar(f.cod, cli.trim(), doc.trim(), tel.trim(), tipo);
                Navigator.pop(ctx);
              },
            ),
          ]),
        ),
      ),
    );
  }
}

/// Ficha de la manilla leída: saldo, datos, movimientos y acciones según su estado.
class FichaManilla extends StatelessWidget {
  const FichaManilla({super.key, required this.m, required this.f, required this.onActivar, this.soloLectura = false});
  final AppModel m;
  final Manilla f;
  final VoidCallback onActivar;
  final bool soloLectura; // análisis rápido (p. ej. en un punto de consumo): sin acciones, solo cerrar

  @override
  Widget build(BuildContext context) {
    final hora = DateFormat('dd/MM HH:mm');
    final colorEst = switch (f.est) { 'Activa' => Brand.highlight, 'Bloqueada' => Brand.red, _ => Brand.muted };
    return SoftCard(
      borderColor: Brand.accent.withValues(alpha: 0.5),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(child: Text('Manilla #${f.cod}', style: Type.title)),
          Pill(f.est, color: colorEst, small: true),
        ]),
        if (f.desdeChip)
          const Padding(padding: EdgeInsets.only(top: 6), child: Text('Datos leídos del chip (sin internet).', style: Type.muted)),
        if (f.est != 'Disponible') ...[
          const SizedBox(height: 10),
          const SectionLabel('Saldo'),
          Text(dinero(f.moneda, f.saldo), style: Type.hero.copyWith(fontSize: 34, color: Brand.highlight)),
          if (f.cortesia > 0) Text('Incluye ${dinero(f.moneda, f.cortesia)} de crédito incluido', style: Type.muted),
        ],
        const SizedBox(height: 10),
        for (final d in [
          ('Titular', f.cli),
          ('Documento', f.doc),
          ('Teléfono', f.tel),
          ('Tipo', f.tipo),
          ('Entrada iPass', f.entrada),
          ('Chip', f.chip),
        ])
          if (d.$2.isNotEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 3),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                SizedBox(width: 118, child: Text(d.$1, style: Type.muted)),
                Expanded(child: Text(d.$2, style: Type.body)),
              ]),
            ),
        if (f.movs.isNotEmpty) ...[
          const Divider(color: Brand.stroke, height: 24),
          const SectionLabel('Últimos movimientos'),
          const SizedBox(height: 6),
          for (final mv in f.movs.take(8))
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 5),
              child: Row(children: [
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(mv.tipo + (mv.punto.isEmpty ? '' : ' · ${mv.punto}'), style: Type.body.copyWith(fontSize: 14)),
                    Text(hora.format(DateTime.fromMillisecondsSinceEpoch(mv.t)) + (mv.op.isEmpty ? '' : ' · ${mv.op}'), style: Type.muted.copyWith(fontSize: 12)),
                  ]),
                ),
                Text((mv.monto > 0 ? '+' : '') + dinero(f.moneda, mv.monto),
                    style: Type.body.copyWith(fontWeight: FontWeight.w700, color: mv.monto >= 0 ? Brand.highlight : Brand.text)),
              ]),
            ),
        ],
        const SizedBox(height: 14),
        if (soloLectura)
          GhostButton(label: 'Cerrar', icon: Icons.close_rounded, onPressed: m.cerrarFicha)
        else switch (f.est) {
          'Disponible' => PrimaryButton(label: 'Activar', icon: Icons.check_rounded, onPressed: onActivar),
          'Activa' => GhostButton(label: 'Bloquear', icon: Icons.block_rounded, onPressed: m.ocupado ? null : () => m.bloquear(f.cod)),
          'Bloqueada' => PrimaryButton(label: 'Desbloquear', icon: Icons.lock_open_rounded, onPressed: m.ocupado ? null : () => m.desbloquear(f.cod)),
          _ => const Text('Manilla cerrada.', style: Type.muted),
        },
      ]),
    );
  }
}

// ---------- capas ----------
class EsperaManilla extends StatefulWidget {
  const EsperaManilla({super.key, required this.m, required this.e});
  final AppModel m;
  final Espera e;
  @override
  State<EsperaManilla> createState() => _EsperaManillaState();
}

class _EsperaManillaState extends State<EsperaManilla> {
  String cod = '';

  @override
  Widget build(BuildContext context) {
    final m = widget.m, e = widget.e;
    return Tarjeta(borde: Brand.accent.withValues(alpha: 0.6), children: [
      Stack(alignment: Alignment.center, children: [
        RingGauge(value: m.leyendo ? 1 : 0.0, size: 110, color: Brand.highlight),
        Icon(Icons.contactless_rounded, size: 52, color: m.leyendo ? Brand.highlight : Brand.pink),
      ]),
      const SizedBox(height: 14),
      Text(e.titulo, style: Type.title, textAlign: TextAlign.center),
      if (e.detalle.isNotEmpty) ...[const SizedBox(height: 4), Text(e.detalle, style: Type.body, textAlign: TextAlign.center)],
      const SizedBox(height: 8),
      if (m.leyendo)
        const Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          PulseDot(color: Brand.highlight),
          SizedBox(width: 8),
          Text('No la retires…', style: TextStyle(color: Brand.highlight, fontWeight: FontWeight.w600)),
        ])
      else ...[
        const Text('Atrás del teléfono', style: Type.muted),
        if (e.conCodigo) ...[
          const SizedBox(height: 16),
          GhostButton(
            label: 'Usar QR',
            icon: Icons.qr_code_scanner_rounded,
            onPressed: () async {
              final t = await m.escanear?.call();
              if (t != null) m.alLeerCodigo(t);
            },
          ),
          const SizedBox(height: 10),
          Row(children: [
            Expanded(child: Campo(label: 'Código', teclado: TextInputType.number, onChanged: (v) => setState(() => cod = v.replaceAll(RegExp(r'[^A-Za-z0-9]'), '')))),
            const SizedBox(width: 6),
            TextButton(onPressed: cod.isEmpty ? null : () => m.alLeerCodigo(cod), child: const Text('Usar')),
          ]),
        ],
        const SizedBox(height: 8),
        TextButton(onPressed: m.cancelarEspera, child: const Text('Cancelar')),
      ],
    ]);
  }
}

class VerResultado extends StatelessWidget {
  const VerResultado({super.key, required this.m, required this.r});
  final AppModel m;
  final Resultado r;

  @override
  Widget build(BuildContext context) {
    final claro = r.ok ? Brand.green : Brand.red;
    final hondo = r.ok ? Brand.greenDeep : Brand.redDeep;
    return Shake(
      trigger: r.ok ? 0 : 1,
      child: Tarjeta(borde: claro.withValues(alpha: 0.6), children: [
        TweenAnimationBuilder<double>(
          tween: Tween(begin: 0.4, end: 1),
          duration: const Duration(milliseconds: 700),
          curve: Curves.elasticOut,
          builder: (_, s, child) => Transform.scale(scale: s, child: child),
          child: Container(
            width: 92,
            height: 92,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              gradient: LinearGradient(colors: [claro, hondo], begin: Alignment.topLeft, end: Alignment.bottomRight),
              boxShadow: [BoxShadow(color: claro.withValues(alpha: 0.4), blurRadius: 28, offset: const Offset(0, 10))],
            ),
            child: Icon(r.ok ? Icons.check_rounded : Icons.close_rounded, size: 56, color: Colors.white),
          ),
        ),
        const SizedBox(height: 16),
        Text(r.titulo, style: Type.title, textAlign: TextAlign.center),
        const SizedBox(height: 8),
        for (final l in r.lineas)
          Padding(padding: const EdgeInsets.symmetric(vertical: 2), child: Text(l, style: Type.body, textAlign: TextAlign.center)),
        const SizedBox(height: 20),
        if (r.reintentar != null) ...[
          PrimaryButton(label: 'Reintentar', icon: Icons.refresh_rounded, loading: m.ocupado, onPressed: r.reintentar),
          const SizedBox(height: 10),
          GhostButton(label: 'Cerrar', onPressed: () => m.set(() => m.resultado = null)),
        ] else
          PrimaryButton(label: 'Listo', onPressed: () => m.set(() => m.resultado = null)),
      ]),
    );
  }
}

/// Registro de chips en serie: queda abierto mientras se acercan chips.
class SerieChips extends StatefulWidget {
  const SerieChips({super.key, required this.m, required this.s});
  final AppModel m;
  final Serie s;
  @override
  State<SerieChips> createState() => _SerieChipsState();
}

class _SerieChipsState extends State<SerieChips> {
  bool saltar = false;
  String n = '';

  @override
  Widget build(BuildContext context) {
    final m = widget.m, s = widget.s;
    final listos = s.hechos.where((r) => r.ok).length;
    return Tarjeta(borde: Brand.accent.withValues(alpha: 0.6), children: [
      const SectionLabel('Registrar chips'),
      const SizedBox(height: 10),
      Icon(Icons.nfc_rounded, size: 52, color: m.leyendo ? Brand.highlight : Brand.pink),
      const SizedBox(height: 8),
      Text('Chip #${codDeNumero(s.siguiente)}', style: Type.hero, textAlign: TextAlign.center),
      const SizedBox(height: 4),
      if (m.leyendo)
        const Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          PulseDot(color: Brand.highlight),
          SizedBox(width: 8),
          Text('No lo retires…', style: TextStyle(color: Brand.highlight, fontWeight: FontWeight.w600)),
        ])
      else
        const Text('Atrás del teléfono', style: Type.muted),
      if (listos > 0) ...[
        const SizedBox(height: 10),
        Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          const Text('Registrados: ', style: Type.body),
          AnimatedNumber(value: listos, style: Type.number.copyWith(color: Brand.highlight, fontSize: 22)),
        ]),
      ],
      const SizedBox(height: 8),
      for (final r in s.hechos.take(4))
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 2),
          child: Pill('#${r.cod} · ${r.texto}', icon: r.ok ? Icons.check_rounded : Icons.close_rounded, color: r.ok ? Brand.green : Brand.red, small: true),
        ),
      if (saltar) ...[
        const SizedBox(height: 10),
        Row(children: [
          Expanded(child: Campo(label: 'Ir a la manilla #', teclado: TextInputType.number, onChanged: (v) => setState(() => n = v.replaceAll(RegExp(r'\D'), '')))),
          TextButton(
            onPressed: (int.tryParse(n) ?? 0) >= 1
                ? () {
                    m.saltarSerie(int.parse(n));
                    setState(() {
                      saltar = false;
                      n = '';
                    });
                  }
                : null,
            child: const Text('Ir'),
          ),
        ]),
      ],
      const SizedBox(height: 16),
      Row(children: [
        if (!saltar)
          Expanded(child: GhostButton(label: 'Cambiar #', onPressed: m.leyendo ? null : () => setState(() => saltar = true))),
        if (!saltar) const SizedBox(width: 10),
        Expanded(child: PrimaryButton(label: 'Terminar', onPressed: m.leyendo ? null : m.terminarSerie)),
      ]),
    ]);
  }
}

// ---------- lector de QR ----------
class EscanerQr extends StatefulWidget {
  const EscanerQr({super.key});
  @override
  State<EscanerQr> createState() => _EscanerQrState();
}

class _EscanerQrState extends State<EscanerQr> {
  final c = MobileScannerController(formats: const [BarcodeFormat.qrCode, BarcodeFormat.code128]);
  bool listo = false;

  @override
  void dispose() {
    c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: Colors.black,
        body: Stack(children: [
          MobileScanner(
            controller: c,
            onDetect: (cap) {
              final v = cap.barcodes.firstOrNull?.rawValue;
              if (v == null || listo) return;
              listo = true;
              Navigator.pop(context, v);
            },
          ),
          Center(
            child: Container(
              width: 250,
              height: 250,
              decoration: BoxDecoration(border: Border.all(color: Brand.highlight, width: 3), borderRadius: BorderRadius.circular(28)),
            ),
          ),
          SafeArea(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Row(children: [
                RoundIconButton(icon: Icons.close_rounded, onTap: () => Navigator.pop(context)),
                const SizedBox(width: 12),
                const Text('Apunta al QR', style: Type.heading),
                const Spacer(),
                RoundIconButton(icon: Icons.flashlight_on_rounded, onTap: () => c.toggleTorch()),
              ]),
            ),
          ),
        ]),
      );
}
