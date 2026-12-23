/// Datos que llegan del servidor.
library;

import 'package:intl/intl.dart';

class Usuario {
  Usuario(this.id, this.nombre, this.rol, {this.pin = false});
  final String id, nombre, rol;
  final bool pin;
}

class Evento {
  Evento(this.id, this.nombre, this.lugar, this.cerrado, this.moneda, this.ipass);
  final int id;
  final String nombre, lugar, moneda;
  final bool cerrado, ipass;

  factory Evento.de(Map<String, dynamic> e) => Evento((e['id'] as num).toInt(), '${e['nombre']}', '${e['lugar'] ?? ''}',
      e['fin'] != null, '${e['moneda'] ?? 'Bs'}', e['ipass'] != null);
}

class Mov {
  Mov(this.t, this.tipo, this.monto, this.punto, this.op);
  final int t;
  final String tipo, punto, op;
  final double monto;
}

class Manilla {
  Manilla({required this.cod, required this.est, this.cli = '', this.tipo = '', this.saldo = 0, this.cortesia = 0, required this.moneda,
      this.doc = '', this.tel = '', this.entrada = '', this.chip = '', this.movs = const [], this.desdeChip = false});
  final String cod, est, cli, tipo, moneda, doc, tel, entrada, chip;
  final double saldo, cortesia;
  final List<Mov> movs;
  /// Datos leídos solo del chip (sin internet): no hay titular ni movimientos.
  final bool desdeChip;

  factory Manilla.de(Map<String, dynamic> j, String moneda) {
    String t(String k) => j[k] == null ? '' : '${j[k]}';
    final movs = (j['movs'] as List? ?? const [])
        .map((m) => Mov((m['t'] as num?)?.toInt() ?? 0, t2(m['tipo']), num0(m['monto']), t2(m['punto']), t2(m['op'])))
        .toList();
    return Manilla(cod: '${j['cod']}', est: '${j['est']}', cli: t('cli'), tipo: t('tipo'), saldo: num0(j['saldo']), cortesia: num0(j['cortesia']),
        moneda: j['moneda']?.toString() ?? moneda, doc: t('doc'), tel: t('tel'), entrada: t('entrada'), chip: t('chip'), movs: movs);
  }
}

String t2(Object? v) => v == null ? '' : '$v';
double num0(Object? v) => v is num ? v.toDouble() : double.tryParse('$v') ?? 0;

class PuntoInfo {
  PuntoInfo(this.nombre, this.tipo, this.abierto, this.operadores);
  final String nombre, tipo;
  final bool abierto;
  final List<String> operadores;
}

class Producto {
  Producto(this.id, this.punto, this.nombre, this.precio, this.stock, {this.restringido = false});
  final bool restringido;
  final int id;
  final String punto, nombre;
  final double precio;
  final int? stock;
}

class Estado {
  Estado({required this.moneda, required this.negocio, required this.puntosInfo, required this.metodos, required this.tipos,
      required this.productos, required this.turnoAbierto, required this.evento, required this.eventos, this.chipClave = '', this.bajas = const {},
      this.conts = const {}, this.limCobro = 0, this.offCobro = 0, this.offTotal = 0, this.offHoras = 0, this.soloManilla = false, this.zonaMin = -240});
  /// Contador más alto que el servidor vio en cada chip: uno menor es una copia vieja.
  final Map<String, int> conts;
  /// Monto máximo por cobro, y límites mientras no hay internet (0 = sin límite).
  final double limCobro, offCobro, offTotal;
  final int offHoras, zonaMin;
  /// Solo se cobra acercando la manilla, no con su número.
  final bool soloManilla;
  final String moneda, negocio;
  final List<PuntoInfo> puntosInfo;
  final List<String> metodos, tipos;
  final List<Producto> productos;
  final bool turnoAbierto;
  final Evento? evento;
  final List<Evento> eventos;
  /// Clave (hex) para firmar el saldo grabado en los chips de este evento.
  final String chipClave;
  /// Manillas dadas de baja en el panel (código → hora en segundos): un chip grabado antes de esa hora no se acepta sin internet.
  final Map<String, int> bajas;

  factory Estado.de(Map<String, dynamic> j) {
    List<String> lista(String k) => (j[k] as List? ?? const []).map((e) => '$e').toList();
    return Estado(
      moneda: '${j['moneda'] ?? 'Bs'}',
      negocio: (j['marca'] as Map?)?['nombre']?.toString() ?? 'Cashless',
      puntosInfo: (j['puntosInfo'] as List? ?? const [])
          .map((p) => PuntoInfo('${p['nombre']}', '${p['tipo'] ?? 'venta'}', p['abierto'] != false,
              (p['operadores'] as List? ?? const []).map((o) => '$o').toList()))
          .toList(),
      metodos: lista('metodos'),
      tipos: lista('tipos'),
      productos: (j['productos'] as List? ?? const [])
          .map((p) => Producto((p['id'] as num).toInt(), '${p['punto']}', '${p['nombre']}', num0(p['precio']), (p['stock'] as num?)?.toInt(), restringido: p['restringido'] == true))
          .toList(),
      turnoAbierto: j['miTurno'] != null,
      evento: j['evento'] is Map ? Evento.de(Map<String, dynamic>.from(j['evento'] as Map)) : null,
      eventos: (j['eventos'] as List? ?? const []).map((e) => Evento.de(Map<String, dynamic>.from(e as Map))).toList(),
      chipClave: '${j['chipClave'] ?? ''}',
      conts: {for (final e in (j['conts'] as Map? ?? const {}).entries) '${e.key}': (e.value as num).toInt()},
      limCobro: num0(j['limCobro']),
      offCobro: num0((j['sinRed'] as Map?)?['cobro']),
      offTotal: num0((j['sinRed'] as Map?)?['total']),
      offHoras: num0((j['sinRed'] as Map?)?['horas']).toInt(),
      soloManilla: j['soloManilla'] == true,
      zonaMin: j['zonaMin'] == null ? -240 : num0(j['zonaMin']).toInt(),
      bajas: {for (final e in (j['bajas'] as Map? ?? const {}).entries) '${e.key}': (e.value as num).toInt()},
    );
  }
}

class Roles {
  static const cobrar = {'admin', 'punto'};
  static const recargar = {'admin', 'caja'};
  static const manillas = {'admin', 'caja', 'supervisor'};
}

String nombreRol(String r) => switch (r) {
      'admin' => 'Administrador',
      'supervisor' => 'Supervisor',
      'caja' => 'Caja / Recepción',
      'punto' => 'Punto de consumo',
      _ => r,
    };

final _fmt = NumberFormat('#,##0.00', 'es');
String dinero(String moneda, double v) => '$moneda ${_fmt.format(v)}';
String codDeNumero(int n) => n.toString().padLeft(6, '0');
