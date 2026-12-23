export const ROL = { admin: 'Administrador', supervisor: 'Supervisor', caja: 'Caja / Recepción', punto: 'Punto de consumo', contador: 'Contador' };
export const ROLES = ['admin', 'supervisor', 'caja', 'punto', 'contador'];
export const PIN_ROLES = ['caja', 'punto'];
export const r2 = (n) => Math.round(n * 100) / 100;
export const pad = (n) => String(n).padStart(6, '0');
export const norm = (c) => { c = String(c ?? '').trim().replace(/^#/, ''); return /^\d+$/.test(c) ? pad(+c) : c; };
export const fmtNum = (n) => (+n).toLocaleString('es-BO', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
export const fechaHora = (t) => new Date(t).toLocaleString('es-BO', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
export const hora = (t) => new Date(t).toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit' });
export const iniciales = (n) => (n || '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random());

// Qué perfiles ven cada pantalla (el servidor valida igual cada acción).
export const PANTALLAS = [
  { ruta: 'inicio', titulo: 'Inicio', roles: ['admin', 'supervisor', 'contador'] },
  { ruta: 'eventos', titulo: 'Eventos', roles: ['admin', 'supervisor'] },
  { ruta: 'manillas', titulo: 'Manillas', roles: ['admin', 'caja', 'supervisor'] },
  { ruta: 'recargas', titulo: 'Recargas', roles: ['admin', 'caja'] },
  { ruta: 'cobro', titulo: 'Cobro', roles: ['admin', 'punto'] },
  { ruta: 'ventas', titulo: 'Mis ventas', roles: ['admin', 'supervisor', 'punto'] },
  { ruta: 'cierre', titulo: 'Cierre de cuenta', roles: ['admin', 'caja', 'supervisor'] },
  { ruta: 'monitor', titulo: 'Monitor', roles: ['admin', 'supervisor', 'contador'] },
  { ruta: 'incidencias', titulo: 'Sin internet', roles: ['admin', 'supervisor', 'contador'] },
  { ruta: 'reportes', titulo: 'Reportes', roles: ['admin', 'supervisor', 'contador'] },
  { ruta: 'config', titulo: 'Configuración', roles: ['admin'] },
];
export const pantallasDe = (rol) => PANTALLAS.filter((p) => p.roles.includes(rol));

// Desde cuántas unidades un producto se marca con stock bajo.
export const STOCK_BAJO = 5;

export const PERM = [
  ['Ver resumen y control de caja', ['admin', 'supervisor', 'contador']],
  ['Registrar y activar manillas', ['admin', 'caja', 'supervisor']],
  ['Bloquear y reponer manillas perdidas', ['admin', 'caja', 'supervisor']],
  ['Recargar saldo', ['admin', 'caja']],
  ['Cobrar en punto de consumo', ['admin', 'punto']],
  ['Ver el registro de sus ventas en vivo', ['admin', 'supervisor', 'punto']],
  ['Cerrar cuentas y devolver saldo', ['admin', 'caja', 'supervisor']],
  ['Ver reportes y exportarlos', ['admin', 'supervisor', 'contador']],
  ['Monitor en vivo y conciliación', ['admin', 'supervisor', 'contador']],
  ['Anular cobros (con motivo)', ['admin', 'supervisor']],
  ['Ajustar saldo y dar crédito incluido (con motivo)', ['admin', 'supervisor']],
  ['Crear y cerrar eventos', ['admin', 'supervisor']],
  ['Abrir y cerrar turno de caja', ['admin', 'caja']],
  ['Configurar puntos, usuarios y políticas; importar operadores desde Excel', ['admin']],
  ['Conexión con iPass y sincronizar eventos', ['admin']],
];

// Puntos donde el usuario puede operar: del tipo pedido, abiertos y (si tiene puntos asignados) solo los suyos.
export function misPuntos(D, yo, tipo) {
  const info = D.puntosInfo || [];
  const asignados = info.filter((p) => p.operadores?.includes(yo.id)).map((p) => p.nombre);
  return info.filter((p) => p.tipo === tipo && p.abierto && (yo.rol === 'admin' || !asignados.length || asignados.includes(p.nombre))).map((p) => p.nombre);
}
