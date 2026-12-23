/// Reglas que la app aplica sola cuando no hay internet (con internet las aplica el servidor).
library;

import 'chip.dart';
import 'modelo.dart';

int centavos(double v) => (v * 100).round();
double unidades(int c) => c / 100;

/// Día del evento (días desde 1970) según la hora del servidor y la zona horaria del negocio.
int diaDe(int segundos, int zonaMin) => (segundos + zonaMin * 60) ~/ 86400;

/// Total de un pedido en centavos, con los precios guardados en el celular.
int totalDe(Estado e, Map<int, int> items, double? monto) {
  if (items.isEmpty) return centavos(monto ?? 0);
  final precios = {for (final p in e.productos) p.id: centavos(p.precio)};
  return items.entries.fold(0, (a, i) => a + (precios[i.key] ?? 0) * i.value);
}

/// Motivo por el que esta manilla no se puede usar sin internet, o null si está bien.
/// [contador]: el más alto visto en este chip (por este celular o por el servidor). [horas]: desde la última conexión.
String? manillaNoUsable(Estado e, DatosChip d, {int? contador, double horas = 0}) {
  if (d.version < 3) return 'La manilla #${d.cod} necesita pasar una vez con internet para ponerse al día.';
  if (contador != null && masViejo(d.contador, contador)) {
    return 'El chip trae datos más viejos que los ya registrados (posible copia). Revisa la manilla #${d.cod} con un supervisor.';
  }
  final baja = e.bajas[d.cod];
  if (baja != null && d.t < baja) return 'La manilla #${d.cod} se dio de baja en el panel. Pásala por caja con internet.';
  if (d.est != 'Activa') return 'La manilla #${d.cod} está ${d.est.toLowerCase()}.';
  if (e.offHoras > 0 && horas > e.offHoras) {
    return 'Este celular lleva más de ${e.offHoras} horas sin internet. Conéctalo para seguir.';
  }
  return null;
}

/// Motivo por el que no se puede cobrar sin internet, o null si se aprueba. [vendido]: unidades ya vendidas sin subir.
String? cobroNoPermitido(Estado e, DatosChip d, String punto, Map<int, int> items, int total, {required int hoy, Map<int, int> vendido = const {}}) {
  String m(int c) => dinero(e.moneda, unidades(c));
  if (total <= 0) return 'El monto no es válido.';
  if (d.saldo < total) return 'Saldo insuficiente. Saldo: ${m(d.saldo)}.';
  final lim = centavos(e.limCobro), off = centavos(e.offCobro), tot = centavos(e.offTotal);
  if (lim > 0 && total > lim) return 'Supera el monto máximo por cobro (${m(lim)}).';
  if (off > 0 && total > off) return 'Sin internet se puede cobrar hasta ${m(off)} por vez.';
  if (tot > 0 && d.sinRed + total > tot) {
    final queda = tot - d.sinRed;
    return 'Esta manilla llegó a su límite sin internet. Le queda ${m(queda < 0 ? 0 : queda)} hasta que vuelva la conexión.';
  }
  final prods = {for (final p in e.productos) p.id: p};
  if (d.restringido) {
    if (items.isEmpty && e.productos.any((p) => p.punto == punto && p.restringido)) {
      return 'Cliente con productos restringidos: cóbrale eligiendo los productos, no con monto libre.';
    }
    final no = [for (final id in items.keys) if (prods[id]?.restringido == true) prods[id]!.nombre];
    if (no.isNotEmpty) return 'Producto no permitido para este cliente: ${no.join(', ')}.';
  }
  if (d.tope > 0) {
    final queda = d.tope - (d.dia == hoy ? d.gastado : 0);
    if (total > queda) return 'Supera su tope diario de ${m(d.tope)}. Hoy le queda ${m(queda < 0 ? 0 : queda)}.';
  }
  for (final i in items.entries) {
    final p = prods[i.key];
    if (p == null) return 'Ese producto ya no está en la lista. Vuelve a elegir.';
    final hay = p.stock == null ? null : p.stock! - (vendido[i.key] ?? 0);
    if (hay != null && i.value > hay) return 'Sin stock suficiente: ${p.nombre} (quedan ${hay < 0 ? 0 : hay}).';
  }
  return null;
}
