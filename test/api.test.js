// Pruebas de la API contra una base PostgreSQL real.
// Uso: DATABASE_URL=postgres://... npm test   (la base se vacía al empezar)
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { crearPool, prepararBase } = require('../db');
const { crearApp } = require('../app');
const { hashClave } = require('../auth');
const http = require('node:http');
const crypto = require('node:crypto');

let pool, server, base;
// iPass simulado: lista de eventos con cashless y validación de entradas (docs/integracion-ipass.md).
const SECRETO = 'clave-integracion-prueba';
const ipass = { eventos: [], entradas: {} };
const ipassSrv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (st, b) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
  if (req.headers.authorization !== 'Bearer ' + SECRETO) return send(401, { error: 'clave' });
  if (u.pathname === '/api/integracion/cashless/eventos') return send(200, { eventos: ipass.eventos });
  const m = u.pathname.match(/^\/api\/integracion\/cashless\/entradas\/(.+)$/);
  if (m) {
    const e = ipass.entradas[decodeURIComponent(m[1])];
    if (!e) return send(404, { valida: false, motivo: 'No existe' });
    if (e.evento !== u.searchParams.get('evento')) return send(200, { valida: false, motivo: 'Otro evento' });
    return send(200, { valida: true, codigo: e.codigo, titular: e.titular, tipoEntrada: e.tipo, funcion: null });
  }
  send(404, {});
});
const cookies = {};
before(async () => {
  pool = crearPool(process.env.DATABASE_URL);
  await pool.query('DROP TABLE IF EXISTS incidencias, entradas, puertas, puntos_usuarios, usuarios_eventos, auditoria, productos, eventos, sesiones, turnos, movimientos, manillas, puntos, tipos, metodos, usuarios, config CASCADE');
  await prepararBase(pool);
  await new Promise((r) => ipassSrv.listen(0, r));
  const app = crearApp(pool, { ipass: { url: `http://127.0.0.1:${ipassSrv.address().port}`, secreto: SECRETO } });
  server = app.listen(0);
  server.vencer = app.vencerPorFecha;
  base = `http://127.0.0.1:${server.address().port}/api/`;
  // Claves de prueba: admin con contraseña; el resto se asigna desde la API.
  await pool.query("UPDATE usuarios SET clave_hash = $1 WHERE id = 'u1'", [hashClave('admin-prueba-123')]);
  cookies.u1 = await login('u1', 'admin-prueba-123');
  for (const [id, clave] of [['u2', 'supervisor-prueba'], ['u3', '3333'], ['u4', '4444'], ['u5', 'contador-prueba']]) {
    const r = await api('PUT', `usuarios/${id}/clave`, { clave });
    assert.equal(r.status, 200);
    cookies[id] = await login(id, clave);
  }
});
after(async () => { server.close(); ipassSrv.close(); await pool.end(); });

async function login(id, clave) {
  const r = await fetch(base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: id, clave }) });
  assert.equal(r.status, 200, 'login ' + id);
  return r.headers.get('set-cookie').split(';')[0];
}
async function api(method, path, body, usuario = 'u1') {
  const headers = { 'Content-Type': 'application/json' };
  if (cookies[usuario]) headers.Cookie = cookies[usuario];
  const r = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
}

// Consulta pública con la clave impresa en la etiqueta.
async function claveDe(cod) { return (await api('GET', `etiquetas?desde=${cod}&hasta=${cod}`)).body[0].clave; }
async function saldoPublico(cod) { return fetch(base + `saldo/${cod}?k=${await claveDe(cod)}`); }

test('flujo completo: configurar, registrar, recargar, cobrar y cerrar', async () => {
  assert.equal((await api('POST', 'puntos', { nombre: 'Barra 1' })).status, 201);
  assert.equal((await api('POST', 'metodos', { nombre: 'Efectivo' })).status, 201);
  const reg = await api('POST', 'manillas/registrar', { desde: 1, cantidad: 5 });
  assert.equal(reg.body.creadas, 5);
  assert.equal((await api('POST', 'manillas/1/activar', { cli: 'Ana' })).status, 200);
  const rec = await api('POST', 'recargas', { cod: '1', monto: 100.5, metodo: 'Efectivo' });
  assert.equal(rec.body.saldo, 100.5);
  const cob = await api('POST', 'cobros', { cod: '000001', monto: 30.25, punto: 'Barra 1', idem: 'a1' });
  assert.equal(cob.status, 201);
  assert.equal(cob.body.saldo, 70.25);
  const cie = await api('POST', 'cierre/000001', { accion: 'devolver' });
  assert.equal(cie.body.devuelto, 70.25);
  const est = await api('GET', 'estado');
  assert.equal(est.body.manillas['000001'].est, 'Disponible');
  assert.equal(est.body.movs.length, 3);
});

test('el mismo cobro enviado dos veces se registra una sola vez', async () => {
  await api('POST', 'manillas/2/activar', {});
  await api('POST', 'recargas', { cod: '2', monto: 50, metodo: 'Efectivo' });
  const a = await api('POST', 'cobros', { cod: '2', monto: 10, punto: 'Barra 1', idem: 'dup-1' });
  const b = await api('POST', 'cobros', { cod: '2', monto: 10, punto: 'Barra 1', idem: 'dup-1' });
  assert.equal(a.body.saldo, 40);
  assert.equal(b.body.saldo, 40);
  assert.equal(b.body.repetido, true);
});

test('cobros simultáneos nunca dejan saldo negativo', async () => {
  await api('POST', 'manillas/3/activar', {});
  await api('POST', 'recargas', { cod: '3', monto: 100, metodo: 'Efectivo' });
  const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => api('POST', 'cobros', { cod: '3', monto: 30, punto: 'Barra 1', idem: 'par-' + i })));
  const ok = rs.filter((r) => r.status === 201).length;
  assert.equal(ok, 3);
  const est = await api('GET', 'estado');
  assert.equal(est.body.manillas['000003'].saldo, 10);
});

test('rechazos: saldo insuficiente, manilla bloqueada, desconocida', async () => {
  assert.equal((await api('POST', 'cobros', { cod: '2', monto: 999, punto: 'Barra 1' })).status, 409);
  await api('POST', 'manillas/2/bloquear');
  assert.equal((await api('POST', 'cobros', { cod: '2', monto: 1, punto: 'Barra 1' })).status, 409);
  assert.equal((await api('POST', 'cobros', { cod: '999', monto: 1, punto: 'Barra 1' })).status, 404);
});

test('reponer manilla perdida traspasa el saldo', async () => {
  const r = await api('POST', 'manillas/2/reponer', { nueva: '4' });
  assert.equal(r.body.saldo, 40);
  const est = await api('GET', 'estado');
  assert.equal(est.body.manillas['000002'].est, 'Cerrada');
  assert.equal(est.body.manillas['000004'].saldo, 40);
});

test('permisos por perfil', async () => {
  // u4 = Punto de consumo: puede cobrar, no recargar ni configurar
  assert.equal((await api('POST', 'recargas', { cod: '4', monto: 5, metodo: 'Efectivo' }, 'u4')).status, 403);
  assert.equal((await api('POST', 'puntos', { nombre: 'X' }, 'u4')).status, 403);
  assert.equal((await api('POST', 'cobros', { cod: '4', monto: 5, punto: 'Barra 1' }, 'u4')).status, 201);
  // u5 = Contador: solo lectura
  assert.equal((await api('GET', 'estado', null, 'u5')).status, 200);
  assert.equal((await api('POST', 'manillas/registrar', { desde: 50, cantidad: 1 }, 'u5')).status, 403);
  // sin sesión
  assert.equal((await api('GET', 'estado', null, 'nadie')).status, 401);
});

test('control de caja cuadra', async () => {
  const { body } = await api('GET', 'estado');
  const sum = (t) => body.movs.filter((m) => m.tipo === t).reduce((a, m) => a + m.monto, 0);
  const saldo = Object.values(body.manillas).reduce((a, m) => a + m.saldo, 0);
  const dif = Math.round((sum('Recarga') + sum('Cobro') + sum('Anulación') + sum('Devolución') + sum('Traspaso') - saldo) * 100);
  assert.equal(dif, 0);
});

test('inicio de sesión: clave incorrecta, bloqueo, PIN inválido y cierre de sesión', async () => {
  const mal = await fetch(base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: 'u4', clave: '0000' }) });
  assert.equal(mal.status, 401);
  for (let i = 0; i < 4; i++) await fetch(base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: 'u4', clave: '0000' }) });
  const bloq = await fetch(base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: 'u4', clave: '4444' }) });
  assert.equal(bloq.status, 429);
  // el administrador desbloquea asignando un PIN nuevo
  assert.equal((await api('PUT', 'usuarios/u4/clave', { clave: '12' })).status, 400);
  assert.equal((await api('PUT', 'usuarios/u4/clave', { clave: '5555' })).status, 200);
  await login('u4', '5555');
  // usuario sin clave no puede entrar
  const sin = await fetch(base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: 'u2', clave: 'lo-que-sea' }) });
  assert.equal(sin.status, 401);
  // cerrar sesión invalida la cookie
  const c = await login('u5', 'contador-prueba');
  await fetch(base + 'logout', { method: 'POST', headers: { Cookie: c } });
  const r = await fetch(base + 'estado', { headers: { Cookie: c } });
  assert.equal(r.status, 401);
});

test('anular un cobro devuelve el saldo una sola vez y solo con permiso', async () => {
  cookies.u4 = await login('u4', '5555'); // el PIN se cambió en la prueba anterior
  assert.equal((await api('POST', 'manillas/registrar', { desde: 10, cantidad: 2 })).status, 201);
  assert.equal((await api('POST', 'manillas/10/activar', {})).status, 200);
  await api('POST', 'recargas', { cod: '10', monto: 60, metodo: 'Efectivo' });
  await api('POST', 'cobros', { cod: '10', monto: 25, punto: 'Barra 1' });
  const { body } = await api('GET', 'estado');
  const cobro = body.movs.filter((m) => m.tipo === 'Cobro' && m.cod === '000010').pop();
  assert.equal((await api('POST', `movimientos/${cobro.id}/anular`, { motivo: 'x' }, 'u4')).status, 403);
  assert.equal((await api('POST', `movimientos/${cobro.id}/anular`, {}, 'u2')).status, 400);
  const r = await api('POST', `movimientos/${cobro.id}/anular`, { motivo: 'monto equivocado' }, 'u2');
  assert.equal(r.status, 200);
  assert.equal(r.body.saldo, 60);
  assert.equal((await api('POST', `movimientos/${cobro.id}/anular`, { motivo: 'otra vez' }, 'u2')).status, 409);
});

test('turno de caja: obligatorio para Caja, calcula efectivo esperado y diferencia', async () => {
  await api('POST', 'metodos', { nombre: 'QR' });
  await api('POST', 'manillas/11/activar', {});
  // sin turno, Caja no puede recargar
  assert.equal((await api('POST', 'recargas', { cod: '11', monto: 10, metodo: 'Efectivo' }, 'u3')).status, 409);
  assert.equal((await api('POST', 'turno/abrir', { inicial: 100 }, 'u3')).status, 201);
  assert.equal((await api('POST', 'turno/abrir', { inicial: 0 }, 'u3')).status, 409);
  await api('POST', 'recargas', { cod: '11', monto: 50, metodo: 'Efectivo' }, 'u3');
  await api('POST', 'recargas', { cod: '11', monto: 30, metodo: 'QR' }, 'u3');
  const est = await api('GET', 'estado', null, 'u3');
  assert.equal(est.body.miTurno.esperadoActual, 150);
  const cierre = await api('POST', 'turno/cerrar', { declarado: 145 }, 'u3');
  assert.equal(cierre.status, 200);
  assert.equal(cierre.body.esperado, 150);
  assert.equal(cierre.body.diferencia, -5);
  // Punto de consumo no maneja turnos
  assert.equal((await api('POST', 'turno/abrir', { inicial: 0 }, 'u4')).status, 403);
});

test('cobro con productos: el servidor calcula el total con sus precios', async () => {
  assert.equal((await api('POST', 'productos', { punto: 'Barra 1', nombre: 'Cerveza', precio: 25 })).status, 201);
  assert.equal((await api('POST', 'productos', { punto: 'Barra 1', nombre: 'Agua', precio: 8.5 })).status, 201);
  assert.equal((await api('POST', 'productos', { punto: 'Barra 1', nombre: 'Cerveza', precio: 1 })).status, 409);
  const { body } = await api('GET', 'estado');
  const cer = body.productos.find((p) => p.nombre === 'Cerveza'), agua = body.productos.find((p) => p.nombre === 'Agua');
  await api('POST', 'recargas', { cod: '10', monto: 100, metodo: 'Efectivo' });
  const antes = (await api('GET', 'estado')).body.manillas['000010'].saldo;
  // el monto enviado se ignora cuando hay productos
  const r = await api('POST', 'cobros', { cod: '10', punto: 'Barra 1', monto: 1, items: [{ id: cer.id, cant: 2 }, { id: agua.id, cant: 1 }] }, 'u4');
  assert.equal(r.status, 201);
  assert.equal(r.body.monto, 58.5);
  assert.equal(r.body.saldo, antes - 58.5);
  assert.equal(r.body.detalle.length, 2);
  assert.equal((await api('POST', 'cobros', { cod: '10', punto: 'Barra 1', items: [{ id: 999999, cant: 1 }] }, 'u4')).status, 400);
});

test('consulta pública de saldo: solo estado y saldo', async () => {
  const r = await saldoPublico(10);
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.cod, '000010');
  assert.equal(j.cli, undefined);
  assert.equal((await saldoPublico(40)).status, 404); // registrada pero disponible
  assert.equal((await fetch(base + 'saldo/10')).status, 404); // sin clave
  assert.equal((await fetch(base + 'saldo/10?k=AAAAAA')).status, 404); // clave equivocada
  assert.equal((await api('GET', 'etiquetas?desde=1&hasta=2', null, 'u4')).status, 403);
});

test('datos de demostración solo en un sistema vacío', async () => {
  assert.equal((await api('POST', 'demo')).status, 409);
  assert.equal((await api('POST', 'reset')).status, 200);
  const r = await api('POST', 'demo');
  assert.equal(r.status, 201);
  const { body } = await api('GET', 'estado');
  assert.equal(Object.keys(body.manillas).length, 60);
  assert.ok(body.productos.length >= 10);
  assert.ok(body.movs.every((m) => m.t <= Date.now()));
  const sum = (t) => body.movs.filter((m) => m.tipo === t).reduce((a, m) => a + m.monto, 0);
  const saldo = Object.values(body.manillas).reduce((a, m) => a + m.saldo, 0);
  const neto = body.movs.reduce((x, m) => x + (m.tipo === 'Traspaso' ? 0 : m.monto), 0);
  assert.equal(Math.round((neto - saldo) * 100), 0);
  assert.ok(body.evento); // la demo se carga en el evento en uso
  assert.equal((await api('GET', 'eventos')).body.length, 1);
  assert.equal((await api('POST', 'demo')).status, 409);
});

test('editar producto, renombrar punto, editar usuario, ficha y auditoría', async () => {
  await api('POST', 'puntos', { nombre: 'Barra A' });
  await api('POST', 'productos', { punto: 'Barra A', nombre: 'Jugo', precio: 10 });
  let { body } = await api('GET', 'estado');
  const jugo = body.productos.find((p) => p.nombre === 'Jugo');
  assert.equal((await api('PUT', `productos/${jugo.id}`, { precio: 12.5 })).status, 200);
  assert.equal((await api('PUT', 'puntos/Barra%20A', { nombre: 'Barra B' })).status, 200);
  ({ body } = await api('GET', 'estado'));
  const j2 = body.productos.find((p) => p.id === jugo.id);
  assert.equal(j2.precio, 12.5);
  assert.equal(j2.punto, 'Barra B'); // el producto sigue al punto renombrado
  // editar usuario: de Contador (contraseña) a Caja (PIN) exige clave nueva
  const r = await api('PUT', 'usuarios/u5', { rol: 'caja' });
  assert.equal(r.body.requiereClave, true);
  assert.equal((await api('PUT', 'usuarios/u1', { rol: 'caja' })).status, 400);
  await api('PUT', 'usuarios/u5', { rol: 'contador', nombre: 'Contador' });
  // ficha de manilla
  const f = await api('GET', 'manillas/1');
  assert.equal(f.status, 200);
  assert.ok(Array.isArray(f.body.movs));
  assert.equal((await api('GET', 'manillas/1', null, 'u4')).status, 403);
  // auditoría
  const a = await api('GET', 'auditoria');
  assert.equal(a.status, 200);
  const acciones = a.body.map((x) => x.accion);
  for (const esperado of ['Editó producto', 'Renombró punto de consumo', 'Editó usuario', 'Cargó datos de demostración', 'Borró todos los datos']) {
    assert.ok(acciones.includes(esperado), 'falta en auditoría: ' + esperado);
  }
  assert.equal((await api('GET', 'auditoria', null, 'u4')).status, 403);
});

test('marca del cliente: pública, validada y auditada', async () => {
  assert.equal((await api('PUT', 'config', { marca: { nombre: 'Club Andino', lema: 'Bienvenidos', color: '#0e7490' } })).status, 200);
  const m = await (await fetch(base + 'marca')).json();
  assert.equal(m.nombre, 'Club Andino');
  assert.equal(m.color, '#0e7490');
  assert.equal((await api('PUT', 'config', { marca: { color: 'rojo' } })).status, 400);
  assert.equal((await api('PUT', 'config', { marca: { logo: 'javascript:alert(1)' } })).status, 400);
  assert.equal((await api('PUT', 'config', { marca: { logo: 'data:image/png;base64,iVBORw0KGgo=' } })).status, 200);
  assert.equal((await api('PUT', 'config', { marca: { nombre: 'X' } }, 'u2')).status, 403);
  await api('PUT', 'config', { marca: { nombre: 'Sistema Cashless', logo: null, color: '#2457d6' } });
});

test('límites: monto máximo por cobro, tope diario y productos restringidos', async () => {
  await api('POST', 'tipos', { nombre: 'Menor' });
  assert.equal((await api('PUT', 'tipos/Menor/reglas', { tope: 50, restringido: true })).status, 200);
  await api('POST', 'productos', { punto: 'Barra B', nombre: 'Cerveza', precio: 20, restringido: true });
  await api('POST', 'productos', { punto: 'Barra B', nombre: 'Agua', precio: 20 });
  await api('POST', 'manillas/registrar', { desde: 900, cantidad: 2 });
  await api('POST', 'manillas/900/activar', { tipo: 'Menor' });
  await api('POST', 'recargas', { cod: '900', monto: 200, metodo: 'Efectivo' });
  const { body } = await api('GET', 'estado');
  const id = (n) => body.productos.find((p) => p.nombre === n && p.punto === 'Barra B').id;
  assert.equal(body.tiposInfo.find((t) => t.nombre === 'Menor').tope, 50);
  // producto restringido rechazado para el tipo Menor
  const r1 = await api('POST', 'cobros', { cod: '900', punto: 'Barra B', items: [{ id: id('Cerveza'), cant: 1 }] });
  assert.equal(r1.status, 409);
  assert.match(r1.body.error, /no permitido/);
  // tope diario de 50: 40 pasa, 20 más no
  assert.equal((await api('POST', 'cobros', { cod: '900', punto: 'Barra B', items: [{ id: id('Agua'), cant: 2 }] })).status, 201);
  const r2 = await api('POST', 'cobros', { cod: '900', punto: 'Barra B', items: [{ id: id('Agua'), cant: 1 }] });
  assert.equal(r2.status, 409);
  assert.match(r2.body.error, /tope diario/);
  // monto máximo por cobro (general)
  await api('POST', 'manillas/901/activar', {});
  await api('POST', 'recargas', { cod: '901', monto: 500, metodo: 'Efectivo' });
  await api('PUT', 'config', { limCobro: 100 });
  assert.equal((await api('POST', 'cobros', { cod: '901', punto: 'Barra B', monto: 150 })).status, 409);
  assert.equal((await api('POST', 'cobros', { cod: '901', punto: 'Barra B', monto: 100 })).status, 201);
  await api('PUT', 'config', { limCobro: 0 });
  assert.equal((await api('POST', 'cobros', { cod: '901', punto: 'Barra B', monto: 150 })).status, 201);
});

test('cierre de jornada: totales del día y permisos', async () => {
  const r = await api('GET', 'jornada');
  assert.equal(r.status, 200);
  const t = r.body.totales;
  assert.ok(t.nCobros > 0 && t.cobros > 0);
  assert.ok(r.body.porPunto.some((p) => p.nombre === 'Barra B'));
  assert.equal(Math.round(r.body.porPunto.reduce((a, p) => a + p.total, 0) * 100), Math.round(t.cobros * 100));
  assert.equal((await api('GET', 'jornada', null, 'u2')).status, 200); // supervisor
  assert.equal((await api('GET', 'jornada', null, 'u4')).status, 403);
  const vacio = await api('GET', 'jornada?fecha=2020-01-01');
  assert.equal(vacio.body.totales.nCobros, 0);
});

test('respaldo: solo administrador y sin claves', async () => {
  const r = await fetch(base + 'respaldo', { headers: { Cookie: cookies.u1 } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /respaldo-cashless/);
  const txt = await r.text();
  const j = JSON.parse(txt);
  assert.ok(j.movimientos.length > 0);
  assert.ok(!/clave_hash|token_hash/.test(txt));
  assert.equal((await api('GET', 'respaldo', null, 'u2')).status, 403);
});

test('demo por rubro: hotel con sus puntos y reglas', async () => {
  const rub = await (await fetch(base + 'demo/rubros')).json();
  assert.deepEqual(rub.map((x) => x.id), ['evento', 'hotel', 'colegio', 'parque']);
  await api('POST', 'reset');
  const r = await api('POST', 'demo', { rubro: 'hotel' });
  assert.equal(r.status, 201);
  const { body } = await api('GET', 'estado');
  assert.ok(body.puntos.includes('Spa'));
  assert.ok(body.metodos.includes('Cargo a la habitación'));
  assert.equal(body.tiposInfo.find((t) => t.nombre === 'Niño').restringido, true);
  assert.equal(body.marca.nombre, 'Resort Cashless');
  // ningún niño compró productos restringidos en la demo
  const restr = new Set(body.productos.filter((p) => p.restringido).map((p) => p.id));
  const ninos = new Set(Object.values(body.manillas).filter((m) => m.tipo === 'Niño').map((m) => m.cod));
  assert.ok(!body.movs.some((m) => ninos.has(m.cod) && (m.detalle || []).some((d) => restr.has(d.id))));
});

test('renombrar un tipo de cliente conserva los límites de sus manillas', async () => {
  await api('POST', 'tipos', { nombre: 'Infantil' });
  await api('PUT', 'tipos/Infantil/reglas', { tope: 10 });
  await api('POST', 'puntos', { nombre: 'Kiosco' });
  await api('POST', 'manillas/registrar', { desde: 950, cantidad: 1 });
  await api('POST', 'manillas/950/activar', { tipo: 'Infantil' });
  await api('POST', 'recargas', { cod: '950', monto: 100, metodo: 'Efectivo' });
  assert.equal((await api('PUT', 'tipos/Infantil', { nombre: 'Niños' })).status, 200);
  const { body } = await api('GET', 'estado');
  assert.equal(body.manillas['000950'].tipo, 'Niños');
  assert.equal((await api('POST', 'cobros', { cod: '950', punto: 'Kiosco', monto: 50 })).status, 409);
});

test('totales e informes cuentan todos los movimientos, no solo los últimos 2.000', async () => {
  const ev = (await pool.query("SELECT evento_id FROM manillas WHERE cod = '000950'")).rows[0].evento_id;
  await pool.query("INSERT INTO movimientos (evento_id,tipo,cod,monto,punto,op,met) SELECT $1,'Recarga','000950',100,'Caja','Caja 1','Efectivo' FROM generate_series(1,2500)", [ev]);
  await pool.query("UPDATE manillas SET saldo = saldo + 250000 WHERE evento_id = $1 AND cod = '000950'", [ev]);
  const { body } = await api('GET', 'estado');
  const R = body.resumen;
  assert.equal(Math.round((R.rec - R.cob - R.dev + R.aju + R.cre - R.ven - R.saldo) * 100), 0, 'la caja debe cuadrar');
  assert.ok(R.n > 2500);
  const m = await api('GET', 'movimientos?tipo=Recarga');
  assert.ok(m.body.total > 2500);
  assert.equal(m.body.sumas.Recarga.total, R.rec);
  assert.equal(m.body.movs.length, Math.min(3000, m.body.total));
  assert.equal((await api('GET', 'movimientos', null, 'u4')).status, 403);
});

test('el logo se sirve aparte y no infla los datos', async () => {
  const logo = 'data:image/png;base64,' + 'A'.repeat(200000);
  await api('PUT', 'config', { marca: { logo } });
  const { body } = await api('GET', 'estado');
  assert.match(body.marca.logo, /^api\/logo\?v=/);
  const r = await fetch(base + 'logo');
  assert.equal(r.headers.get('content-type'), 'image/png');
  assert.match(r.headers.get('cache-control'), /immutable/);
  await api('PUT', 'config', { marca: { logo: null } });
  assert.equal((await fetch(base + 'logo')).status, 404);
});

test('cliente restringido no puede pagar con monto libre donde hay productos restringidos', async () => {
  // Tipo restringido en un bar que vende un producto restringido
  await api('POST', 'tipos', { nombre: 'Menor R' });
  await api('PUT', 'tipos/Menor%20R/reglas', { restringido: true });
  await api('POST', 'puntos', { nombre: 'Bar R' });
  await api('POST', 'productos', { punto: 'Bar R', nombre: 'Vino', precio: 30, restringido: true });
  await api('POST', 'manillas/registrar', { desde: 960, cantidad: 1 });
  await api('POST', 'manillas/960/activar', { tipo: 'Menor R' });
  await api('POST', 'recargas', { cod: '960', monto: 30, metodo: 'Efectivo' });
  const r = await api('POST', 'cobros', { cod: '960', punto: 'Bar R', monto: 20 });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /monto libre/);
  // en un punto sin productos restringidos sí puede
  assert.equal((await api('POST', 'cobros', { cod: '960', punto: 'Kiosco', monto: 5 })).status, 201);
});

test('el perfil Punto de consumo no recibe clientes ni movimientos ajenos', async () => {
  cookies.u4 = await login('u4', '5555');
  const { status, body } = await api('GET', 'estado', null, 'u4');
  assert.equal(status, 200);
  assert.deepEqual(body.manillas, {});
  assert.equal(body.resumen, null);
  assert.deepEqual(body.turnos, []);
  assert.equal(body.usuarios.length, 1);
  assert.ok(body.movs.every((m) => m.op === body.usuarios[0].nombre));
  assert.ok(body.puntos.length > 0 && body.productos.length > 0); // lo necesario para cobrar
  // y puede seguir cobrando
  assert.equal((await api('POST', 'cobros', { cod: '950', punto: 'Kiosco', monto: 1 }, 'u4')).status, 201);
});

test('eventos independientes: cada evento con sus manillas, puntos, saldos y reportes', async () => {
  const inicial = (await api('GET', 'sesion')).body.evento;
  assert.ok(inicial);
  assert.equal((await api('POST', 'eventos', { nombre: 'Noche 1' }, 'u3')).status, 403); // caja no crea eventos
  const n1 = await api('POST', 'eventos', { nombre: 'Noche 1', lugar: 'Sucre', copiarDe: inicial.id }, 'u2');
  assert.equal(n1.status, 201);
  assert.equal(n1.body.lugar, 'Sucre');
  // varios eventos abiertos a la vez
  const otro = await api('POST', 'eventos', { nombre: 'Otra' });
  assert.equal(otro.status, 201);
  // el supervisor quedó trabajando en Noche 1; el administrador elige
  assert.equal((await api('GET', 'sesion', null, 'u2')).body.evento.nombre, 'Noche 1');
  assert.equal((await api('POST', 'sesion/evento', { id: n1.body.id })).status, 200);
  // la configuración se copió (puntos y métodos), sin manillas ni movimientos
  let est = (await api('GET', 'estado')).body;
  assert.ok(est.puntos.includes('Kiosco'));
  assert.ok(est.metodos.includes('Efectivo'));
  assert.deepEqual(est.manillas, {});
  assert.equal(est.movs.length, 0);
  // el mismo código de manilla existe en los dos eventos, con saldos separados
  await api('POST', 'puntos', { nombre: 'Barra Ev' });
  await api('POST', 'manillas/registrar', { desde: 1, cantidad: 1 });
  await api('POST', 'manillas/1/activar', { cli: 'Rosa' });
  await api('POST', 'recargas', { cod: '1', monto: 40, metodo: 'Efectivo' });
  await api('POST', 'cobros', { cod: '1', punto: 'Barra Ev', monto: 15 });
  assert.equal((await api('GET', 'manillas/1')).body.saldo, 25);
  await api('POST', 'sesion/evento', { id: inicial.id });
  const enInicial = await api('GET', 'manillas/1');
  assert.notEqual(enInicial.body.cli, 'Rosa');
  // el punto de Noche 1 no existe en el evento inicial
  assert.equal((await api('POST', 'cobros', { cod: '950', punto: 'Barra Ev', monto: 1 })).status, 400);
  // reportes por evento
  const L = (await api('GET', 'eventos')).body;
  const ev = L.find((e) => e.nombre === 'Noche 1');
  assert.equal(ev.rec, 40);
  assert.equal(ev.ventas, 15);
  assert.equal(ev.saldo, 25);
  assert.equal(ev.nCobros, 1);
  // cerrar el evento: ya no acepta operaciones
  assert.equal((await api('POST', `eventos/${n1.body.id}/cerrar`, {}, 'u2')).status, 200);
  await api('POST', 'sesion/evento', { id: n1.body.id });
  const cerrado = await api('POST', 'cobros', { cod: '1', punto: 'Barra Ev', monto: 5 });
  assert.equal(cerrado.status, 409);
  assert.match(cerrado.body.error, /cerrado/);
  assert.equal((await api('GET', 'movimientos')).body.total, 2);
  await api('POST', 'sesion/evento', { id: inicial.id });
});

test('operadores asignados: cada uno solo entra a sus eventos', async () => {
  const A = (await api('GET', 'sesion')).body.evento;
  const B = (await api('POST', 'eventos', { nombre: 'Solo admin' })).body;
  await api('POST', 'sesion/evento', { id: A.id });
  // u4 (Punto) solo tiene el evento inicial: no ve ni puede elegir el otro
  const s4 = (await api('GET', 'sesion', null, 'u4')).body;
  assert.ok(s4.eventos.every((e) => e.id !== B.id));
  assert.equal((await api('POST', 'sesion/evento', { id: B.id }, 'u4')).status, 403);
  // se le asigna y ya puede entrar
  assert.equal((await api('PUT', `eventos/${B.id}/usuarios`, { ids: ['u4'] })).status, 200);
  assert.equal((await api('POST', 'sesion/evento', { id: B.id }, 'u4')).status, 200);
  assert.equal((await api('GET', 'sesion', null, 'u4')).body.evento.id, B.id);
  // se le quita: su sesión pierde ese evento
  await api('PUT', `eventos/${B.id}/usuarios`, { ids: [] });
  assert.equal((await api('GET', 'sesion', null, 'u4')).body.evento?.id ?? null, A.id); // vuelve al único que tiene
  assert.equal((await api('GET', `eventos/${B.id}/usuarios`)).body.includes('u1'), true); // el administrador siempre
  // sin evento elegido (dos abiertos, ninguno elegido) se pide elegir
  await api('PUT', `eventos/${B.id}/usuarios`, { ids: ['u2'] });
  await pool.query('UPDATE sesiones SET evento_id = NULL');
  const r = await api('GET', 'movimientos', null, 'u2');
  assert.equal(r.status, 409);
  assert.equal(r.body.elegirEvento, true);
  await api('POST', 'sesion/evento', { id: A.id }, 'u2');
  await api('POST', 'sesion/evento', { id: A.id });
  await api('POST', `eventos/${B.id}/cerrar`);
});

test('stock: se descuenta al cobrar, bloquea al agotarse y vuelve al anular', async () => {
  await api('POST', 'puntos', { nombre: 'Barra St' });
  assert.equal((await api('POST', 'productos', { punto: 'Barra St', nombre: 'Lata', precio: 10, stock: 'x' })).status, 400);
  await api('POST', 'productos', { punto: 'Barra St', nombre: 'Lata', precio: 10, stock: 3 });
  await api('POST', 'productos', { punto: 'Barra St', nombre: 'Agua', precio: 5 });
  const prods = (await api('GET', 'estado')).body.productos.filter((p) => p.punto === 'Barra St');
  const lata = prods.find((p) => p.nombre === 'Lata'), agua = prods.find((p) => p.nombre === 'Agua');
  assert.equal(lata.stock, 3);
  assert.equal(agua.stock, null);
  await api('POST', 'manillas/registrar', { desde: 980, cantidad: 1 });
  await api('POST', 'manillas/980/activar', {});
  await api('POST', 'recargas', { cod: '980', monto: 200, metodo: 'Efectivo' });
  const c1 = await api('POST', 'cobros', { cod: '980', punto: 'Barra St', items: [{ id: lata.id, cant: 2 }, { id: agua.id, cant: 4 }] });
  assert.equal(c1.status, 201, JSON.stringify(c1.body));
  const sin = await api('POST', 'cobros', { cod: '980', punto: 'Barra St', items: [{ id: lata.id, cant: 2 }] });
  assert.equal(sin.status, 409);
  assert.match(sin.body.error, /Lata \(quedan 1\)/);
  const saldo = (await api('GET', 'manillas/980')).body.saldo;
  assert.equal(saldo, 200 - 40); // el cobro rechazado no tocó el saldo
  assert.equal((await api('POST', `movimientos/${c1.body.id}/anular`, { motivo: 'prueba' })).status, 200);
  assert.equal((await api('GET', 'estado')).body.productos.find((p) => p.id === lata.id).stock, 3);
  assert.equal((await api('PUT', `productos/${lata.id}`, { stock: '' })).status, 200);
  assert.equal((await api('GET', 'estado')).body.productos.find((p) => p.id === lata.id).stock, null);
});

test('la consulta pública de saldo muestra los últimos consumos sin datos personales', async () => {
  const r = await (await saldoPublico(980)).json();
  assert.equal(r.saldo, 200);
  assert.ok(r.movs.length >= 3);
  const cobro = r.movs.find((m) => m.tipo === 'Cobro');
  assert.equal(cobro.punto, 'Barra St');
  assert.match(cobro.detalle, /2 × Lata/);
  assert.ok(r.movs.every((m) => !('op' in m) && !('cli' in m)));
});

test('borrar todos los datos vuelve la marca a la de fábrica', async () => {
  // Con un evento real que ya tiene movimientos no se puede; con eventos de prueba sí.
  assert.equal((await api('POST', 'reset')).status, 409);
  await pool.query('UPDATE eventos SET prueba = TRUE');
  await api('PUT', 'config', { marca: { nombre: 'Resort X', lema: 'Hola', color: '#0e7490', logo: 'data:image/png;base64,iVBORw0KGgo=' } });
  assert.equal((await api('POST', 'reset')).status, 200);
  const m = await (await fetch(base + 'marca')).json();
  assert.equal(m.nombre, 'Sistema Cashless');
  assert.equal(m.color, '#2457d6');
  assert.equal(m.logo, null);
});

test('seguridad del dinero: recarga repetida, anulación tras devolución, libro inmutable y bloqueo simultáneo', async () => {
  await api('POST', 'puntos', { nombre: 'Barra 1' });
  await api('POST', 'metodos', { nombre: 'Efectivo' });
  await api('POST', 'manillas/registrar', { desde: 1200, cantidad: 2 });
  await api('POST', 'manillas/1200/activar', { cli: 'Uno' });
  // La misma recarga enviada dos veces (doble clic o corte) se registra una vez.
  const a = await api('POST', 'recargas', { cod: '1200', monto: 40, metodo: 'Efectivo', idem: 'rec-1200' });
  const b = await api('POST', 'recargas', { cod: '1200', monto: 40, metodo: 'Efectivo', idem: 'rec-1200' });
  assert.equal(a.body.saldo, 40);
  assert.equal(b.body.saldo, 40);
  assert.equal(b.body.repetido, true);
  // Cobro, devolución y la manilla pasa a otra persona: anular ya no puede abonarle el dinero.
  const cob = await api('POST', 'cobros', { cod: '1200', monto: 10, punto: 'Barra 1', idem: 'c-1200' });
  assert.equal((await api('POST', 'cierre/1200', { accion: 'devolver' })).status, 200);
  await api('POST', 'manillas/1200/activar', { cli: 'Otra persona' });
  const an = await api('POST', `movimientos/${cob.body.id}/anular`, { motivo: 'prueba' });
  assert.equal(an.status, 409);
  assert.equal((await api('GET', 'manillas/1200')).body.saldo, 0);
  // El libro de movimientos no se puede editar ni borrar.
  await assert.rejects(pool.query('UPDATE movimientos SET monto = 1 WHERE id = $1', [cob.body.id]));
  await assert.rejects(pool.query('DELETE FROM movimientos WHERE id = $1', [cob.body.id]));
  // Muchas claves incorrectas a la vez no se saltan el bloqueo.
  await pool.query("UPDATE usuarios SET intentos = 0, bloqueado_hasta = NULL, clave_hash = $1 WHERE id = 'u5'", [hashClave('contador-prueba')]);
  const malas = await Promise.all(Array.from({ length: 12 }, () => fetch(base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: 'u5', clave: 'mala-clave' }) })));
  assert.ok(malas.some((r) => r.status === 429), JSON.stringify(malas.map((r) => r.status)));
  const u = (await pool.query("SELECT bloqueado_hasta > now() AS b FROM usuarios WHERE id = 'u5'")).rows[0];
  assert.equal(u.b, true);
  await pool.query("UPDATE usuarios SET intentos = 0, bloqueado_hasta = NULL WHERE id = 'u5'");
});

test('chip NFC: vincular, leer y no repetir', async () => {
  await api('POST', 'manillas/registrar', { desde: 1300, cantidad: 2 });
  assert.equal((await api('POST', 'manillas/1300/chip', { uid: '04:a1:b2:c3:d4:e5:f6' })).status, 200);
  const r = await api('GET', 'chip/04A1B2C3D4E5F6', null, 'u4');
  assert.equal(r.status, 200);
  assert.equal(r.body.cod, '001300');
  assert.equal(r.body.cli, undefined);
  assert.equal((await api('POST', 'manillas/1301/chip', { uid: '04A1B2C3D4E5F6' })).status, 409);
  assert.equal((await api('GET', 'chip/0011223344', null, 'u4')).status, 404);
  assert.equal((await api('POST', 'manillas/1301/chip', { uid: '0011223344' }, 'u4')).status, 403);
});

// ---------- Bloques 2 y 3: monedero, ajustes, créditos incluidos y vencimientos ----------
// Evento de prueba propio, con su punto, método y manillas.
async function eventoDePrueba(nombre, extra = {}) {
  const ev = (await api('POST', 'eventos', { nombre, ...extra })).body;
  await api('POST', 'puntos', { nombre: 'Barra' });
  await api('POST', 'metodos', { nombre: 'Efectivo' });
  await api('POST', 'manillas/registrar', { desde: 1, cantidad: 10 });
  return ev;
}
// El libro cuadra: por manilla, la suma de movimientos es el saldo y la suma de crédito es la cortesía.
async function libroCuadra() {
  const { rows } = await pool.query(`SELECT m.evento_id, m.cod, m.saldo, m.cortesia, COALESCE(SUM(v.monto),0) AS s, COALESCE(SUM(v.cort),0) AS c
    FROM manillas m LEFT JOIN movimientos v ON v.evento_id = m.evento_id AND v.cod = m.cod GROUP BY 1,2,3,4
    HAVING m.saldo <> COALESCE(SUM(v.monto),0) OR m.cortesia <> COALESCE(SUM(v.cort),0)`);
  assert.deepEqual(rows, [], 'manillas que no cuadran');
}

test('monedero: titular con documento y teléfono, moneda del evento, reasignar y desbloquear', async () => {
  const ev = await eventoDePrueba('Monedero', { moneda: 'USD' });
  assert.equal(ev.moneda, 'USD');
  assert.equal((await api('POST', 'manillas/1/activar', { cli: 'Ana Pérez', doc: '1234567 LP', tel: '70000001' })).status, 200);
  let f = (await api('GET', 'manillas/1')).body;
  assert.equal(f.doc, '1234567 LP');
  assert.equal(f.tel, '70000001');
  assert.equal(f.moneda, 'USD');
  assert.equal((await api('GET', 'estado')).body.moneda, 'USD');
  await api('POST', 'recargas', { cod: '1', monto: 30, metodo: 'Efectivo' });
  // reasignar: requiere motivo y nombre; conserva el saldo y deja constancia
  assert.equal((await api('POST', 'manillas/1/reasignar', { cli: 'Beto' })).status, 400);
  const r = await api('POST', 'manillas/1/reasignar', { cli: 'Beto Rojas', doc: '999', motivo: 'Se la regaló a su hermano' });
  assert.equal(r.status, 200);
  assert.equal(r.body.anterior, 'Ana Pérez');
  f = (await api('GET', 'manillas/1')).body;
  assert.equal(f.cli, 'Beto Rojas');
  assert.equal(f.saldo, 30);
  const aud = (await api('GET', 'auditoria')).body;
  assert.ok(aud.some((a) => a.accion === 'Reasignó manilla' && /Ana Pérez/.test(a.detalle) && /Beto Rojas/.test(a.detalle)));
  // corregir datos del titular
  assert.equal((await api('PUT', 'manillas/1/titular', { cli: 'Beto Rojas', doc: '999 CB', tel: '71111111' })).status, 200);
  assert.equal((await api('GET', 'manillas/1')).body.tel, '71111111');
  // bloquear y desbloquear (apareció): vuelve a cobrar con su saldo
  await api('POST', 'manillas/1/bloquear', { motivo: 'perdida' });
  assert.equal((await api('POST', 'cobros', { cod: '1', punto: 'Barra', monto: 5 })).status, 409);
  assert.equal((await api('POST', 'manillas/1/desbloquear')).status, 200);
  assert.equal((await api('POST', 'cobros', { cod: '1', punto: 'Barra', monto: 5 })).status, 201);
  // reponer: la nueva conserva titular y saldo
  await api('POST', 'manillas/1/bloquear');
  const rp = await api('POST', 'manillas/1/reponer', { nueva: '2' });
  assert.equal(rp.body.saldo, 25);
  f = (await api('GET', 'manillas/2')).body;
  assert.equal(f.cli, 'Beto Rojas');
  assert.equal(f.doc, '999 CB');
  await libroCuadra();
});

test('ajustes: solo con permiso, con motivo, sin dejar saldo negativo y auditados', async () => {
  await eventoDePrueba('Ajustes');
  await api('PUT', 'eventos/' + (await api('GET', 'sesion')).body.evento.id + '/usuarios', { ids: ['u2', 'u3', 'u4'] });
  await api('POST', 'manillas/1/activar', {});
  await api('POST', 'recargas', { cod: '1', monto: 50, metodo: 'Efectivo' });
  const evId = (await api('GET', 'sesion')).body.evento.id;
  for (const u of ['u2', 'u3', 'u4']) await api('POST', 'sesion/evento', { id: evId }, u);
  // caja y punto no pueden ajustar
  assert.equal((await api('POST', 'manillas/1/ajuste', { monto: 10, motivo: 'x' }, 'u3')).status, 403);
  assert.equal((await api('POST', 'manillas/1/ajuste', { monto: 10, motivo: 'x' }, 'u4')).status, 403);
  // sin motivo, no
  assert.equal((await api('POST', 'manillas/1/ajuste', { monto: 10 }, 'u2')).status, 400);
  // supervisor sí: suma y resta
  const a = await api('POST', 'manillas/1/ajuste', { monto: 10, motivo: 'Recarga no registrada' }, 'u2');
  assert.equal(a.status, 201);
  assert.equal(a.body.saldo, 60);
  assert.equal((await api('POST', 'manillas/1/ajuste', { monto: -100, motivo: 'error' }, 'u2')).status, 409);
  const b = await api('POST', 'manillas/1/ajuste', { monto: -20.5, motivo: 'Cobro en efectivo por error' }, 'u2');
  assert.equal(b.body.saldo, 39.5);
  const mv = (await api('GET', 'movimientos?tipo=Ajuste')).body;
  assert.equal(mv.total, 2);
  assert.ok(mv.movs.every((m) => m.op === 'Supervisor' && m.motivo));
  const aud = (await api('GET', 'auditoria')).body.filter((x) => x.accion === 'Ajustó saldo');
  assert.equal(aud.length, 2);
  assert.match(aud[0].detalle, /Cobro en efectivo por error/);
  await libroCuadra();
});

test('crédito incluido: se acredita por tipo de cliente, se gasta primero y no se devuelve en dinero', async () => {
  await eventoDePrueba('Créditos');
  await api('POST', 'tipos', { nombre: 'VIP' });
  await api('PUT', 'tipos/VIP/reglas', { credito: 50 });
  // al activar como VIP recibe 50 de crédito incluido
  const act = await api('POST', 'manillas/1/activar', { cli: 'Vip', tipo: 'VIP' });
  assert.equal(act.body.saldo, 50);
  assert.equal(act.body.cortesia, 50);
  await api('POST', 'recargas', { cod: '1', monto: 100, metodo: 'Efectivo' });
  // un cobro de 30 sale del crédito incluido
  const c1 = await api('POST', 'cobros', { cod: '1', punto: 'Barra', monto: 30 });
  assert.equal(c1.body.saldo, 120);
  assert.equal(c1.body.cortesia, 20);
  // anularlo devuelve también el crédito incluido
  await api('POST', `movimientos/${c1.body.id}/anular`, { motivo: 'prueba' });
  let f = (await api('GET', 'manillas/1')).body;
  assert.equal(f.saldo, 150);
  assert.equal(f.cortesia, 50);
  // crédito manual con permiso y motivo
  assert.equal((await api('POST', 'manillas/1/credito', { monto: 10, motivo: 'Cortesía de la organización' }, 'u3')).status, 403);
  assert.equal((await api('POST', 'manillas/1/credito', { monto: 10, motivo: 'Cortesía de la organización' })).status, 201);
  await api('POST', 'cobros', { cod: '1', punto: 'Barra', monto: 70 }); // 60 de crédito + 10 propio
  f = (await api('GET', 'manillas/1')).body;
  assert.equal(f.saldo, 90);
  assert.equal(f.cortesia, 0);
  // devolución: solo el saldo propio vuelve en dinero
  await api('POST', 'manillas/2/activar', { tipo: 'VIP' });
  await api('POST', 'recargas', { cod: '2', monto: 20, metodo: 'Efectivo' });
  const d = await api('POST', 'cierre/2', { accion: 'devolver' });
  assert.equal(d.body.devuelto, 20);
  assert.equal(d.body.cortesiaVencida, 50);
  const mv = (await api('GET', 'movimientos?cod=2')).body.movs.map((m) => m.tipo).sort();
  assert.deepEqual(mv, ['Crédito', 'Devolución', 'Recarga', 'Vencimiento']);
  await libroCuadra();
});

test('vencimiento: al cerrar el evento y por fecha, el saldo vencido queda como movimiento', async () => {
  // vence todo al cerrar
  const e1 = await eventoDePrueba('Vence todo');
  await api('PUT', `eventos/${e1.id}`, { vence: 'todo' });
  await api('POST', 'manillas/1/activar', {});
  await api('POST', 'recargas', { cod: '1', monto: 40, metodo: 'Efectivo' });
  await api('POST', 'manillas/2/activar', {});
  await api('POST', 'recargas', { cod: '2', monto: 15, metodo: 'Efectivo' });
  const c = await api('POST', `eventos/${e1.id}/cerrar`);
  assert.deepEqual(c.body.vencido, { n: 2, total: 55 });
  assert.equal((await api('GET', 'manillas/1')).body.saldo, 0);
  assert.equal((await api('GET', 'movimientos?tipo=Vencimiento')).body.total, 2);
  await libroCuadra();
  // solo el crédito incluido, por fecha
  const e2 = await eventoDePrueba('Vence cortesía');
  await api('POST', 'tipos', { nombre: 'Invitado' });
  await api('PUT', 'tipos/Invitado/reglas', { credito: 25 });
  await api('POST', 'manillas/1/activar', { tipo: 'Invitado' });
  await api('POST', 'recargas', { cod: '1', monto: 10, metodo: 'Efectivo' });
  assert.equal((await api('PUT', `eventos/${e2.id}`, { vence: 'mal' })).status, 400);
  await api('PUT', `eventos/${e2.id}`, { vence: 'cortesia', venceEn: new Date(Date.now() - 1000).toISOString() });
  await server.vencer();
  const f = (await api('GET', 'manillas/1')).body;
  assert.equal(f.saldo, 10);
  assert.equal(f.cortesia, 0);
  await server.vencer(); // no vence dos veces
  assert.equal((await api('GET', 'movimientos?tipo=Vencimiento')).body.total, 1);
  assert.ok((await api('GET', 'sesion')).body.evento.vencido);
  await libroCuadra();
});

test('consulta pública: el mismo código en dos eventos responde con el de su clave', async () => {
  const s = (await api('GET', 'sesion')).body.evento; // evento «Vence cortesía», manilla 1 con saldo 10
  const k1 = (await api('GET', 'etiquetas?desde=1&hasta=1')).body[0].clave;
  await eventoDePrueba('Otro con 000001');
  await api('POST', 'manillas/1/activar', {});
  await api('POST', 'recargas', { cod: '1', monto: 77, metodo: 'Efectivo' });
  const k2 = (await api('GET', 'etiquetas?desde=1&hasta=1')).body[0].clave;
  assert.notEqual(k1, k2);
  const r1 = await (await fetch(base + `saldo/1?k=${k1}`)).json();
  const r2 = await (await fetch(base + `saldo/1?k=${k2}`)).json();
  assert.equal(r1.saldo, 10);
  assert.equal(r1.evento, s.nombre);
  assert.equal(r2.saldo, 77);
});

// ---------- integración con iPass ----------
function aviso(evento, { secreto = SECRETO, fecha = Date.now() } = {}) {
  const cuerpo = JSON.stringify(evento);
  const firma = 'sha256=' + crypto.createHmac('sha256', secreto).update(fecha + '.' + cuerpo).digest('hex');
  return fetch(base + 'integracion/ipass/eventos', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ipass-Fecha': String(fecha), 'X-Ipass-Firma': firma }, body: cuerpo })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
}
const evIpass = (o = {}) => ({
  id: 'ip-carnaval', titulo: 'Carnaval 2027', estado: 'PUBLISHED', cashless: true, moneda: 'BOB',
  organizador: { id: 'o1', nombre: 'Andes Live' },
  funciones: [
    { id: 's2', inicio: '2027-02-14T20:00:00.000Z', fin: null, recinto: 'Arena Pampa', ciudad: 'Santa Cruz', cancelada: false },
    { id: 's1', inicio: '2027-02-13T20:00:00.000Z', fin: null, recinto: 'Arena Pampa', ciudad: 'Santa Cruz', cancelada: false },
  ],
  ...o,
});

test('iPass: el aviso firmado crea el evento, es idempotente y bloquea nombre y lugar', async () => {
  assert.equal((await aviso(evIpass(), { secreto: 'otra' })).status, 401, 'firma con otra clave');
  assert.equal((await aviso(evIpass(), { fecha: Date.now() - 10 * 60 * 1000 })).status, 401, 'aviso viejo');
  assert.equal((await aviso({ ...evIpass(), id: 'ip-nada', cashless: false })).body.accion, 'ignorado');
  const r = await aviso(evIpass());
  assert.equal(r.status, 200);
  assert.equal(r.body.accion, 'creado');
  assert.equal((await aviso(evIpass())).body.accion, 'sin cambios');
  const ev = (await api('GET', 'eventos')).body.find((e) => e.id === r.body.eventoId);
  assert.equal(ev.nombre, 'Carnaval 2027');
  assert.equal(ev.lugar, 'Arena Pampa · Santa Cruz');
  assert.equal(ev.moneda, 'Bs');
  assert.equal(ev.ipass.org, 'Andes Live');
  assert.deepEqual(ev.ipass.funciones.map((f) => f.id), ['s1', 's2'], 'funciones ordenadas por fecha');
  // Cambio en iPass: se actualiza.
  assert.equal((await aviso(evIpass({ titulo: 'Carnaval 2027 · Oficial' }))).body.accion, 'actualizado');
  // En cashless no se puede renombrar, pero sí configurar lo propio.
  assert.equal((await api('PUT', `eventos/${ev.id}`, { nombre: 'Otro' })).status, 409);
  assert.equal((await api('PUT', `eventos/${ev.id}`, { limCobro: 300 })).status, 200);
});

test('iPass: cancelar cierra el evento si no tiene movimientos, y nunca lo borra', async () => {
  const r = await aviso(evIpass({ id: 'ip-chico', titulo: 'Peña chica' }));
  assert.equal(r.body.accion, 'creado');
  assert.equal((await aviso(evIpass({ id: 'ip-chico', titulo: 'Peña chica', estado: 'CANCELLED' }))).body.accion, 'actualizado');
  const ev = (await api('GET', 'eventos')).body.find((e) => e.id === r.body.eventoId);
  assert.ok(ev.fin, 'quedó cerrado');
  assert.equal(ev.ipass.activo, false);
});

test('iPass: sincronizar trae los eventos con cashless', async () => {
  ipass.eventos = [evIpass({ id: 'ip-sync', titulo: 'Festival Sync' }), evIpass({ id: 'ip-carnaval', titulo: 'Carnaval 2027 · Oficial' }), { id: 'roto' }];
  const r = await api('POST', 'integracion/ipass/sincronizar');
  assert.equal(r.status, 200);
  assert.equal(r.body.creado, 1);
  assert.equal(r.body.errores, 1);
  const st = await api('GET', 'integracion/ipass');
  assert.equal(st.body.configurado, true);
  assert.ok(st.body.eventos >= 3);
  assert.equal((await api('POST', 'integracion/ipass/sincronizar', null, 'u3')).status, 403, 'solo admin');
});

test('iPass: canje de entrada por manilla (una entrada, una manilla)', async () => {
  const ev = (await api('GET', 'eventos')).body.find((e) => e.ipass?.id === 'ip-carnaval');
  assert.equal((await api('POST', 'sesion/evento', { id: ev.id })).status, 200);
  await api('POST', 'tipos', { nombre: 'VIP' });
  await api('PUT', 'tipos/VIP/reglas', { credito: 50 });
  await api('POST', 'manillas/registrar', { desde: 1, cantidad: 3 });
  ipass.entradas['https://ipassticket.com/e?code=AB12C-D34EF'] = { evento: 'ip-carnaval', codigo: 'AB12C-D34EF', titular: { nombre: 'Juan Pérez', doc: '123 LP' }, tipo: 'vip' };
  ipass.entradas['OTRO-EVENTO'] = { evento: 'ip-otro', codigo: 'OTRO-EVENTO', titular: { nombre: 'X' }, tipo: 'General' };
  const ok = await api('POST', 'manillas/1/canjear', { entrada: 'https://ipassticket.com/e?code=AB12C-D34EF' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.cli, 'Juan Pérez');
  assert.equal(ok.body.tipo, 'VIP', 'tipo de cliente por nombre del tipo de entrada');
  assert.equal(ok.body.saldo, 50, 'crédito incluido del VIP');
  const dup = await api('POST', 'manillas/2/canjear', { entrada: 'https://ipassticket.com/e?code=AB12C-D34EF' });
  assert.equal(dup.status, 409);
  assert.match(dup.body.error, /#000001/);
  assert.equal((await api('POST', 'manillas/2/canjear', { entrada: 'OTRO-EVENTO' })).status, 409);
  assert.equal((await api('POST', 'manillas/2/canjear', { entrada: 'NO-EXISTE' })).status, 409);
  const est = await api('GET', 'estado');
  assert.equal(est.body.manillas['000001'].entrada, 'AB12C-D34EF');
  // Al reponer una manilla perdida, la entrada pasa a la nueva.
  await api('POST', 'manillas/1/bloquear', { motivo: 'perdida' });
  assert.equal((await api('POST', 'manillas/1/reponer', { nueva: '3' })).status, 200);
  assert.equal((await api('GET', 'estado')).body.manillas['000003'].entrada, 'AB12C-D34EF');
});

test('iPass: los tipos de entrada crean tipos de cliente, se vinculan y no se borran', async () => {
  const r = await aviso(evIpass({ id: 'ip-tipos', titulo: 'Fiesta Tipos', tiposEntrada: [{ id: 't1', nombre: 'General' }, { id: 't2', nombre: 'VIP' }] }));
  assert.equal(r.body.accion, 'creado');
  assert.equal((await api('POST', 'sesion/evento', { id: r.body.eventoId })).status, 200);
  let tipos = (await api('GET', 'estado')).body.tiposInfo;
  assert.deepEqual(tipos.map((t) => [t.nombre, t.ipass?.activo]), [['General', true], ['VIP', true]]);
  // Se ponen límites aquí; no se renombra ni se quita.
  assert.equal((await api('PUT', 'tipos/VIP/reglas', { credito: 30, tope: 100 })).status, 200);
  assert.equal((await api('PUT', 'tipos/VIP', { nombre: 'Vip2' })).status, 409);
  assert.equal((await api('DELETE', 'tipos/VIP')).status, 409);
  // Un tipo creado a mano con el mismo nombre que uno nuevo de iPass se vincula y conserva su crédito.
  await api('POST', 'tipos', { nombre: 'palco' });
  await api('PUT', 'tipos/palco/reglas', { credito: 80 });
  assert.equal((await aviso(evIpass({ id: 'ip-tipos', titulo: 'Fiesta Tipos', tiposEntrada: [{ id: 't1', nombre: 'General' }, { id: 't2', nombre: 'VIP Gold' }, { id: 't3', nombre: 'Palco' }] }))).body.accion, 'actualizado');
  tipos = (await api('GET', 'estado')).body.tiposInfo;
  const T = Object.fromEntries(tipos.map((t) => [t.nombre, t]));
  assert.equal(T['VIP Gold'].credito, 30, 'renombrado en iPass conserva sus reglas');
  assert.equal(T.palco.credito, 80); assert.ok(T.palco.ipass);
  // Sin el campo no se toca nada; sin un tipo, queda marcado, no se borra.
  assert.equal((await aviso(evIpass({ id: 'ip-tipos', titulo: 'Fiesta Tipos' }))).body.accion, 'sin cambios');
  await aviso(evIpass({ id: 'ip-tipos', titulo: 'Fiesta Tipos', tiposEntrada: [{ id: 't1', nombre: 'General' }, { id: 't3', nombre: 'Palco' }] }));
  tipos = (await api('GET', 'estado')).body.tiposInfo;
  assert.equal(tipos.find((t) => t.nombre === 'VIP Gold').ipass.activo, false);
  assert.equal(tipos.length, 3);
  // Varias fechas: «General» llega con un id por fecha → un solo tipo; si se borra una fecha, sigue activo.
  await aviso(evIpass({ id: 'ip-tipos', titulo: 'Fiesta Tipos', tiposEntrada: [{ id: 't1', nombre: 'General' }, { id: 't4', nombre: 'general' }, { id: 't5', nombre: 'General' }, { id: 't3', nombre: 'Palco' }] }));
  await aviso(evIpass({ id: 'ip-tipos', titulo: 'Fiesta Tipos', tiposEntrada: [{ id: 't5', nombre: 'General' }, { id: 't3', nombre: 'Palco' }] }));
  tipos = (await api('GET', 'estado')).body.tiposInfo;
  assert.equal(tipos.filter((t) => t.nombre.toLowerCase() === 'general').length, 1);
  assert.equal(tipos.find((t) => t.nombre === 'General').ipass.activo, true);
  // Vuelve un tipo que se había quitado: se reactiva, no se duplica.
  await aviso(evIpass({ id: 'ip-tipos', titulo: 'Fiesta Tipos', tiposEntrada: [{ id: 't5', nombre: 'General' }, { id: 't3', nombre: 'Palco' }, { id: 't9', nombre: 'VIP Gold' }] }));
  tipos = (await api('GET', 'estado')).body.tiposInfo;
  assert.equal(tipos.length, 3);
  assert.equal(tipos.find((t) => t.nombre === 'VIP Gold').ipass.activo, true);
});

test('iPass: un evento propio no permite canje', async () => {
  const propio = (await api('GET', 'eventos')).body.find((e) => !e.ipass && !e.fin);
  await api('POST', 'sesion/evento', { id: propio.id });
  const r = await api('POST', 'manillas/1/canjear', { entrada: 'X' });
  assert.equal(r.status, 409);
});

// ---------- puntos, operadores, stock, monitor, reportes ----------
test('puntos: tipo, estado y operadores asignados limitan dónde se cobra', async () => {
  const r = await api('POST', 'eventos', { nombre: 'Feria Puntos' });
  assert.equal(r.status, 201);
  await api('POST', 'puntos', { nombre: 'Barra A' });
  await api('POST', 'puntos', { nombre: 'Barra B' });
  await api('POST', 'puntos', { nombre: 'Recarga 1' });
  await api('POST', 'metodos', { nombre: 'Efectivo' });
  assert.equal((await api('PUT', 'puntos/Recarga%201/datos', { tipo: 'recarga', ubicacion: 'Entrada norte' })).status, 200);
  assert.equal((await api('PUT', 'puntos/Barra%20A/datos', { tipo: 'mal' })).status, 400);
  await api('POST', 'manillas/registrar', { desde: 1, cantidad: 2 });
  await api('POST', 'manillas/1/activar', {});
  assert.equal((await api('POST', 'recargas', { cod: '1', monto: 100, metodo: 'Efectivo', punto: 'Recarga 1' })).status, 201);
  assert.equal((await api('POST', 'recargas', { cod: '1', monto: 1, metodo: 'Efectivo', punto: 'Barra A' })).status, 409, 'no es punto de recarga');
  assert.equal((await api('POST', 'cobros', { cod: '1', monto: 5, punto: 'Recarga 1' })).status, 409, 'no es punto de venta');
  // Punto cerrado.
  await api('PUT', 'puntos/Barra%20B/datos', { abierto: false });
  const cer = await api('POST', 'cobros', { cod: '1', monto: 5, punto: 'Barra B' });
  assert.equal(cer.status, 409);
  assert.match(cer.body.error, /cerrado/);
  // El operador u4 (punto) asignado solo a Barra A.
  const ev = r.body.id;
  await api('PUT', `eventos/${ev}/usuarios`, { ids: ['u4'] });
  assert.equal((await api('PUT', 'puntos/Barra%20A/operadores', { ids: ['u4'] })).status, 200);
  await api('POST', 'sesion/evento', { id: ev }, 'u4');
  assert.equal((await api('POST', 'cobros', { cod: '1', monto: 5, punto: 'Barra A' }, 'u4')).status, 201);
  await api('PUT', 'puntos/Barra%20B/datos', { abierto: true });
  const otro = await api('POST', 'cobros', { cod: '1', monto: 5, punto: 'Barra B' }, 'u4');
  assert.equal(otro.status, 403);
  const est = await api('GET', 'estado');
  const pa = est.body.puntosInfo.find((p) => p.nombre === 'Barra A');
  assert.deepEqual(pa.operadores, ['u4']);
  assert.equal(est.body.puntosInfo.find((p) => p.nombre === 'Recarga 1').ubicacion, 'Entrada norte');
});

test('stock: mínimo, alerta al cruzarlo y lista de alertas', async () => {
  await api('POST', 'productos', { punto: 'Barra A', nombre: 'Singani', precio: 10, stock: 5, stockMin: 3 });
  const est0 = await api('GET', 'estado');
  const pr = est0.body.productos.find((p) => p.nombre === 'Singani');
  assert.equal(pr.stockMin, 3);
  const c1 = await api('POST', 'cobros', { cod: '1', punto: 'Barra A', items: [{ id: pr.id, cant: 1 }] });
  assert.equal(c1.body.stockBajo.length, 0);
  const c2 = await api('POST', 'cobros', { cod: '1', punto: 'Barra A', items: [{ id: pr.id, cant: 1 }] });
  assert.deepEqual(c2.body.stockBajo, [{ nombre: 'Singani', stock: 3 }], 'avisa al llegar al mínimo');
  const c3 = await api('POST', 'cobros', { cod: '1', punto: 'Barra A', items: [{ id: pr.id, cant: 1 }] });
  assert.equal(c3.body.stockBajo.length, 0, 'no repite el aviso');
  const est = await api('GET', 'estado');
  assert.equal(est.body.alertasStock.find((a) => a.nombre === 'Singani').stock, 2);
});

test('monitor y conciliación', async () => {
  const m = await api('GET', 'monitor');
  assert.equal(m.status, 200);
  assert.equal(m.body.total.rec, 100);
  assert.ok(m.body.puntos.some((p) => p.punto === 'Barra A'));
  assert.ok(m.body.ultimos.length > 0);
  assert.equal((await api('GET', 'monitor', null, 'u4')).status, 403);
  const c = await api('GET', 'conciliacion');
  assert.equal(c.body.ok, true, JSON.stringify(c.body.diferencias));
  // Una diferencia forzada se detecta.
  await pool.query("UPDATE manillas SET saldo = saldo + 1 WHERE evento_id = (SELECT max(id) FROM eventos WHERE nombre = 'Feria Puntos') AND cod = '000001'");
  const c2 = await api('GET', 'conciliacion');
  assert.equal(c2.body.ok, false);
  assert.equal(c2.body.diferencias[0].cod, '000001');
  assert.equal(c2.body.diferencias[0].dif, 0.01);
  await pool.query("UPDATE manillas SET saldo = saldo - 1 WHERE evento_id = (SELECT max(id) FROM eventos WHERE nombre = 'Feria Puntos') AND cod = '000001'");
});

test('reporte Excel: un .xlsx con todas las hojas', async () => {
  const XLSX = require('../xlsx');
  const r = await fetch(base + 'reporte.xlsx', { headers: { Cookie: cookies.u1 } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /spreadsheetml/);
  const buf = Buffer.from(await r.arrayBuffer());
  const resumen = XLSX.leer(buf);
  assert.equal(resumen[0][0], 'Concepto');
  assert.ok(resumen.some((f) => f[0] === 'Conciliación' && /OK/.test(f[1])));
  const zip = buf.toString('latin1');
  for (const h of ['Movimientos', 'Medios de pago', 'Productos', 'Por punto', 'Por operador', 'Devoluciones', 'Conciliación']) assert.ok(zip.includes('xl/worksheets/sheet'), h);
});

test('operadores desde Excel: vista previa, errores y alta todo o nada', async () => {
  const XLSX = require('../xlsx');
  const archivo = (filas) => XLSX.escribir([{ nombre: 'Operadores', filas }]).toString('base64');
  const plantilla = await fetch(base + 'usuarios/plantilla', { headers: { Cookie: cookies.u1 } });
  assert.equal(plantilla.status, 200);
  const malo = await api('POST', 'usuarios/importar', { archivo: archivo([
    ['Nombre', 'Perfil', 'PIN o contraseña', 'Punto'],
    ['Pepito Condori', 'Barra', '', 'Barra A'],
    ['Pepito Condori', 'Caja', '', ''],
    ['Sin perfil', 'Jefe', '', ''],
    ['Rosa', 'Caja', '12', 'No existe'],
  ]), confirmar: true });
  assert.equal(malo.status, 200);
  assert.equal(malo.body.creados, 0);
  assert.equal(malo.body.conError, 3);
  assert.ok(!('clave' in malo.body.filas[0]), 'no devuelve claves en la vista previa');
  const ok = await api('POST', 'usuarios/importar', { archivo: archivo([
    ['Nombre', 'Perfil', 'PIN o contraseña', 'Documento', 'Equipo', 'Punto'],
    ['Pepito Condori', 'Barra', '', '123 LP', 'POS-01', 'barra a'],
    ['Rosa Mamani', 'Cajero', '4821', '', 'POS-02', ''],
  ]), confirmar: true });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.creados, 2);
  const pep = ok.body.credenciales.find((x) => x.nombre === 'Pepito Condori');
  assert.match(pep.clave, /^\d{6}$/, 'PIN generado');
  assert.equal(ok.body.credenciales.find((x) => x.nombre === 'Rosa Mamani').clave, null);
  const est = await api('GET', 'estado');
  const u = est.body.usuarios.find((x) => x.nombre === 'Pepito Condori');
  assert.equal(u.equipo, 'POS-01');
  assert.ok(est.body.puntosInfo.find((p) => p.nombre === 'Barra A').operadores.includes(u.id));
  // Con el PIN generado puede entrar.
  const l = await fetch(base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: u.id, clave: pep.clave }) });
  assert.equal(l.status, 200);
});

test('manillas desde Excel: código, chip y tipo; los archivos se suman', async () => {
  const XLSX = require('../xlsx');
  const archivo = (filas) => XLSX.escribir([{ nombre: 'Manillas', filas }]).toString('base64');
  const plantilla = await fetch(base + 'plantilla-manillas', { headers: { Cookie: cookies.u1 } });
  assert.equal(plantilla.status, 200);
  const ev = (await api('POST', 'eventos', { nombre: 'Excel manillas' })).body;
  assert.equal((await api('POST', 'sesion/evento', { id: ev.id })).status, 200);
  // Errores: código repetido y chip inválido. No se carga nada.
  const malo = await api('POST', 'manillas/importar', { archivo: archivo([['Código', 'Chip', 'Tipo'], ['A100', '04AABBCCDD', 'VIP'], ['A100', 'xyz', 'VIP']]), confirmar: true });
  assert.equal(malo.status, 200);
  assert.equal(malo.body.conError, 1);
  assert.equal(malo.body.creadas, 0);
  // Caja 1: el tipo «Menores» no existe y se crea.
  const c1 = await api('POST', 'manillas/importar', { archivo: archivo([['Codigo', 'UID', 'Sector'], ['A100', '04:aa:bb:cc:dd', 'Menores'], ['A101', '', 'General']]), confirmar: true, lote: 'Caja 1' });
  assert.equal(c1.status, 201);
  assert.equal(c1.body.creadas, 2);
  assert.deepEqual(c1.body.tiposNuevos.sort(), ['General', 'Menores']);
  // Caja 2 se suma; repetir un código de la caja 1 da error.
  const rep = await api('POST', 'manillas/importar', { archivo: archivo([['Código'], ['A101']]) });
  assert.equal(rep.body.conError, 1);
  assert.equal((await api('POST', 'manillas/importar', { archivo: archivo([['Código'], ['A102'], ['7']]), confirmar: true })).body.creadas, 2);
  const est = (await api('GET', 'estado')).body;
  assert.equal(Object.keys(est.manillas).length, 4);
  assert.ok(est.manillas['000007']);
  assert.equal(est.manillas.A100.lote, 'Caja 1');
  // El chip del Excel identifica la manilla; al activarla conserva el tipo del Excel.
  assert.equal((await api('GET', 'chip/04AABBCCDD')).body.cod, 'A100');
  await api('POST', 'metodos', { nombre: 'Efectivo' });
  assert.equal((await api('POST', 'manillas/A100/activar', { cli: 'Ana' })).status, 200);
  assert.equal((await api('GET', 'manillas/A100')).body.tipo, 'Menores');
});

test('puertas y accesos por tipo de cliente', async () => {
  for (const p of ['Norte', 'Oeste']) assert.equal((await api('POST', 'puertas', { nombre: p })).status, 201);
  assert.equal((await api('PUT', 'tipos/Menores/accesos', { puertas: ['Norte', 'Sur'] })).status, 400);
  assert.equal((await api('PUT', 'tipos/Menores/accesos', { puertas: ['Norte', 'Oeste'], ingresos: 4 })).status, 200);
  assert.equal((await api('PUT', 'tipos/Menores/accesos', { puertas: ['Norte'] }, 'u3')).status, 403);
  // Renombrar o quitar una puerta actualiza los tipos.
  await api('PUT', 'puertas/Norte', { nombre: 'Puerta 1' });
  await api('DELETE', 'puertas/Oeste');
  const est = (await api('GET', 'estado')).body;
  assert.deepEqual(est.puertas, ['Puerta 1']);
  const t = est.tiposInfo.find((x) => x.nombre === 'Menores');
  assert.deepEqual(t.puertas, ['Puerta 1']);
  assert.equal(t.ingresos, 4);
});

test('evento sin iPass: entradas por Excel se canjean una sola vez; días por tipo', async () => {
  const XLSX = require('../xlsx');
  const archivo = (filas) => XLSX.escribir([{ nombre: 'Entradas', filas }]).toString('base64');
  // Sigue en el evento «Excel manillas» (sin iPass), con manillas A101, A102 y 000007.
  const c = await api('POST', 'entradas/importar', { archivo: archivo([['Código', 'Tipo', 'Titular'], ['VT-1', 'VIP', 'Luis'], ['vt-2', '', '']]), confirmar: true, lote: 'Ventic' });
  assert.equal(c.status, 201);
  assert.equal((await api('POST', 'entradas/importar', { archivo: archivo([['Código'], ['VT-1']]) })).body.conError, 1);
  await api('POST', 'tipos', { nombre: 'VIP' });
  assert.equal((await api('POST', 'manillas/A102/canjear', { entrada: 'NO-EXISTE' })).status, 409);
  const ok = await api('POST', 'manillas/A102/canjear', { entrada: 'vt-1' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.cli, 'Luis');
  assert.equal(ok.body.tipo, 'VIP');
  // La misma entrada no se canjea dos veces.
  assert.equal((await api('POST', 'manillas/000007/canjear', { entrada: 'VT-1' })).status, 409);
  // La manilla A101 trae tipo General del Excel: manda sobre el de la entrada.
  assert.equal((await api('POST', 'manillas/A101/canjear', { entrada: 'VT-2' })).body.tipo, 'General');
  const est = (await api('GET', 'estado')).body;
  assert.deepEqual(est.entradas, { total: 2, canjeadas: 2 });
  // Días válidos por tipo.
  assert.equal((await api('PUT', 'tipos/VIP/accesos', { dias: ['2026-13-40'] })).status, 400);
  assert.equal((await api('PUT', 'tipos/VIP/accesos', { puertas: ['Puerta 1'], ingresos: 2, dias: ['2026-12-20', '2026-12-19'] })).status, 200);
  assert.deepEqual((await api('GET', 'estado')).body.tiposInfo.find((t) => t.nombre === 'VIP').dias, ['2026-12-19', '2026-12-20']);
});

test('eliminar manilla: solo administrador, con saldo y movimientos; el libro sigue protegido', async () => {
  // Sigue en el evento «Excel manillas»: A100 está activa.
  const rec = await api('POST', 'recargas', { cod: 'A100', monto: 100, metodo: 'Efectivo' });
  assert.equal(rec.status, 201);
  // Evento real: ni se elimina ni se borran sus datos, y no puede volver a ser de prueba.
  assert.equal((await api('DELETE', 'manillas/A100')).status, 409);
  assert.equal((await api('POST', 'manillas/A100/reiniciar')).status, 409);
  const evId = (await api('GET', 'estado')).body.evento.id;
  assert.equal((await api('PUT', 'eventos/' + evId, { prueba: true })).status, 409);
  await pool.query('UPDATE eventos SET prueba = TRUE WHERE id = $1', [evId]);
  assert.equal((await api('DELETE', 'manillas/A100', null, 'u2')).status, 403);
  assert.equal((await api('DELETE', 'manillas/A100', null, 'u3')).status, 403);
  const r = await api('DELETE', 'manillas/A100');
  assert.equal(r.status, 200);
  assert.ok(r.body.movimientos >= 1);
  const est = (await api('GET', 'estado')).body;
  assert.equal(est.manillas.A100, undefined);
  assert.equal((await api('DELETE', 'manillas/A100')).status, 404);
  // Fuera de esa acción, los movimientos no se pueden borrar.
  await assert.rejects(pool.query('DELETE FROM movimientos'), /no se puede modificar ni borrar/);
  const aud = (await pool.query("SELECT detalle FROM auditoria WHERE accion = 'Eliminó manilla'")).rows;
  assert.ok(aud.some((a) => a.detalle.includes('#A100')));
});

test('productos desde Excel: «Todos», punto propio, actualizar precio y errores', async () => {
  const XLSX = require('../xlsx');
  const archivo = (filas) => XLSX.escribir([{ nombre: 'Productos', filas }]).toString('base64');
  const ev = (await api('POST', 'eventos', { nombre: 'Productos Excel' })).body;
  await api('POST', 'sesion/evento', { id: ev.id });
  for (const p of ['Barra 1', 'Barra 2']) await api('POST', 'puntos', { nombre: p });
  assert.equal((await fetch(base + 'plantilla-productos', { headers: { Cookie: cookies.u1 } })).status, 200);
  const malo = await api('POST', 'productos/importar', { archivo: archivo([['Punto', 'Producto', 'Precio'], ['Nada', 'Agua', 10], ['Todos', 'Agua', 'x']]), confirmar: true });
  assert.equal(malo.body.conError, 2);
  assert.equal(malo.body.creadas, 0);
  const ok = await api('POST', 'productos/importar', { archivo: archivo([['Punto', 'Producto', 'Precio', 'Stock', 'Avisar en', 'Restringido'], ['Todos', 'Agua', 10, '', '', ''], ['barra 1', 'Cerveza', '25,5', 100, 10, 'Sí']]), confirmar: true });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.creados, 3);
  let prods = (await api('GET', 'estado')).body.productos;
  assert.equal(prods.filter((p) => p.nombre === 'Agua').length, 2);
  const cerveza = prods.find((p) => p.nombre === 'Cerveza');
  assert.deepEqual([cerveza.punto, cerveza.precio, cerveza.stock, cerveza.restringido], ['Barra 1', 25.5, 100, true]);
  // El mismo Excel con otro precio actualiza, no duplica.
  const upd = await api('POST', 'productos/importar', { archivo: archivo([['Punto', 'Producto', 'Precio'], ['Todos', 'agua', 12]]), confirmar: true });
  assert.deepEqual([upd.body.creados, upd.body.cambiados], [0, 2]);
  prods = (await api('GET', 'estado')).body.productos;
  assert.deepEqual(prods.filter((p) => p.nombre === 'Agua').map((p) => p.precio), [12, 12]);
  assert.equal((await api('POST', 'productos/importar', { archivo: archivo([['Punto', 'Producto', 'Precio'], ['Todos', 'Agua', 1]]) }, 'u3')).status, 403);
});

test('borrar solo los datos de una manilla: queda disponible, conserva código y chip, libera la entrada', async () => {
  const XLSX = require('../xlsx');
  const archivo = (filas) => XLSX.escribir([{ nombre: 'H', filas }]).toString('base64');
  const ev = (await api('POST', 'eventos', { nombre: 'Reiniciar manilla' })).body;
  assert.equal((await api('PUT', 'eventos/' + ev.id, { prueba: true })).body.prueba, true);
  await api('POST', 'sesion/evento', { id: ev.id });
  await api('POST', 'manillas/importar', { confirmar: true, archivo: archivo([['Código', 'Chip'], ['000001', '04AABBCCDD0011']]) });
  await api('POST', 'entradas/importar', { confirmar: true, archivo: archivo([['Código', 'Tipo', 'Titular'], ['RE-1', '', 'Ana']]) });
  assert.equal((await api('POST', 'manillas/000001/canjear', { entrada: 'RE-1' })).status, 200);
  await api('POST', 'metodos', { nombre: 'Efectivo' });
  await api('POST', 'turno/abrir', { inicial: 0 });
  assert.equal((await api('POST', 'recargas', { cod: '000001', monto: 30, metodo: 'Efectivo' })).status, 201);
  assert.equal((await api('POST', 'manillas/000001/reiniciar', {}, 'u3')).status, 403);
  const r = await api('POST', 'manillas/000001/reiniciar', {});
  assert.equal(r.status, 200);
  assert.equal(r.body.entrada, 'RE-1');
  const m = (await api('GET', 'estado')).body.manillas['000001'];
  assert.deepEqual([m.est, m.cli, m.saldo, m.chip, m.entrada], ['Disponible', '', 0, '04AABBCCDD0011', null]);
  // La entrada se puede volver a canjear con la misma manilla.
  assert.equal((await api('POST', 'manillas/000001/canjear', { entrada: 'RE-1' })).status, 200);
  assert.equal((await api('GET', 'conciliacion')).body.ok, true);
});

// ===== Modo sin internet =====
const CH = require('../chip');
// Un celular simulado: guarda chips en memoria y hace lo mismo que la app (aprobar en el servidor, o en el chip y encolar).
const chips = {};
function celular(usuario = 'u1') {
  const cola = [];
  let clave, ev;
  const leer = (uid) => (chips[uid] ? CH.leerBloque(chips[uid], clave, uid) : null);
  const t0 = () => Math.floor(Date.now() / 1000);
  const grabar = (uid, d) => { chips[uid] = CH.armarBloque({ evento: ev, t: t0(), ...d, cont: (d.cont + 1) & 0xFFFF }, clave, uid); return (d.cont + 1) & 0xFFFF; };
  return {
    cola, leer,
    async iniciar() { const e = (await api('GET', 'estado', null, usuario)).body; clave = Buffer.from(e.chipClave, 'hex'); ev = e.evento.id; return e; },
    async enLinea(ruta, uid, b) {
      const r = await api('POST', ruta, { uid, bloque: chips[uid], ...b }, usuario);
      if (r.body.chip?.cod) { const cont = grabar(uid, r.body.chip); await api('POST', 'chip/grabado', { uid, cont, mov: r.body.chip.mov }, usuario); }
      return r;
    },
    sinRed(ruta, uid, monto, b = {}) {
      const d = leer(uid), s = ruta === 'cobros' ? -monto : monto;
      const cont = grabar(uid, { ...d, saldo: d.saldo + Math.round(s * 100), gastado: d.gastado + (s < 0 ? monto * 100 : 0), sinRed: d.sinRed + (s < 0 ? monto * 100 : 0) });
      cola.push([ruta, { cod: d.cod, uid, cont, monto, offline: true, t: t0(), evento: ev, idem: 'cel-' + Math.random(), ...b }]);
    },
    async subir() { const R = []; while (cola.length) { const [ruta, b] = cola.shift(); R.push(await api('POST', ruta, b, usuario)); } return R; },
  };
}
async function eventoChip(nombre, n = 3) {
  const XLSX = require('../xlsx');
  const ev = (await api('POST', 'eventos', { nombre })).body;
  await api('POST', 'sesion/evento', { id: ev.id });
  await api('POST', 'metodos', { nombre: 'Efectivo' });
  await api('POST', 'puntos', { nombre: 'Barra' });
  await api('POST', 'turno/abrir', { inicial: 0 });
  const uids = Array.from({ length: n }, (_, i) => '04' + String(ev.id).padStart(6, '0') + String(i + 1).padStart(6, '0'));
  await api('POST', 'manillas/importar', { confirmar: true, archivo: XLSX.escribir([{ nombre: 'H', filas: [['Código', 'Chip'], ...uids.map((u, i) => [String(i + 1).padStart(6, '0'), u])] }]).toString('base64') });
  return { ev, uids };
}
const estadoM = async (cod) => (await api('GET', 'manillas/' + cod)).body;

test('chip: con internet aprueba el servidor, y lo hecho en la web llega al chip', async () => {
  const { uids: [u] } = await eventoChip('Chip en línea');
  const A = celular(); await A.iniciar();
  await api('POST', 'manillas/1/activar', { cli: 'Ana' });
  assert.equal((await A.enLinea('recargas', u, { monto: 50, metodo: 'Efectivo' })).body.saldo, 50);
  assert.equal(A.leer(u).saldo, 5000);
  // La web recarga 30 y cobra 5: al leer el chip se suman.
  await api('POST', 'recargas', { cod: '1', monto: 30, metodo: 'Efectivo' });
  await api('POST', 'cobros', { cod: '1', punto: 'Barra', monto: 5 });
  const r = await A.enLinea('cobros', u, { punto: 'Barra', monto: 10 });
  assert.deepEqual([r.status, r.body.antes, A.leer(u).saldo, r.body.saldo], [201, 75, 6500, 65]);
  // Leer dos veces no suma dos veces.
  await A.enLinea('chip/leer', u, {}); await A.enLinea('chip/leer', u, {});
  assert.equal(A.leer(u).saldo, 6500);
  // El servidor rechaza y el chip no cambia.
  const antes = chips[u];
  assert.equal((await A.enLinea('cobros', u, { punto: 'Barra', monto: 500 })).status, 409);
  assert.equal(chips[u], antes);
  assert.equal((await api('GET', 'conciliacion')).body.ok, true);
});

test('chip: un cobro sin internet que sube antes que su recarga no se pierde', async () => {
  const { uids: [u] } = await eventoChip('Orden de subida');
  const caja = celular(), barra = celular(); await caja.iniciar(); await barra.iniciar();
  await api('POST', 'manillas/1/activar', {}); await caja.enLinea('chip/leer', u, {});
  caja.sinRed('recargas', u, 40, { metodo: 'Efectivo' });
  barra.sinRed('cobros', u, 25, { punto: 'Barra' });
  const [c] = await barra.subir();
  assert.deepEqual([c.status, c.body.saldo, c.body.incidencia], [201, -25, undefined]);
  assert.equal((await api('GET', 'incidencias')).body.negativas[0].saldo, -25);
  // Con saldo negativo no se devuelve ni se libera.
  assert.equal((await api('POST', 'cierre/1', { accion: 'devolver' })).status, 409);
  // Con internet manda el chip, que sí conoce la recarga.
  assert.equal((await barra.enLinea('cobros', u, { punto: 'Barra', monto: 5 })).status, 201);
  assert.equal(barra.leer(u).saldo, 1000);
  await caja.subir();
  assert.equal((await estadoM('1')).saldo, 10);
  assert.equal((await api('GET', 'incidencias')).body.negativas.length, 0);
  assert.equal((await api('GET', 'conciliacion')).body.ok, true);
});

test('chip: una venta sin internet fuera de regla se registra y queda como incidencia', async () => {
  const { uids: [u] } = await eventoChip('Reglas');
  await api('POST', 'tipos', { nombre: 'Menor' });
  await api('PUT', 'tipos/Menor/reglas', { tope: 20, restringido: true });
  await api('POST', 'productos', { punto: 'Barra', nombre: 'Cerveza', precio: 15, restringido: true, stock: 1 });
  const A = celular(), e = await A.iniciar(), p = e.productos[0];
  await api('POST', 'manillas/1/activar', { tipo: 'Menor' });
  await A.enLinea('recargas', u, { monto: 100, metodo: 'Efectivo' });
  // El chip lleva las reglas para que la app las aplique sola.
  assert.deepEqual([A.leer(u).restringido, A.leer(u).tope], [true, 2000]);
  const items = [{ id: p.id, cant: 2, precio: 15, nombre: 'Cerveza' }];
  assert.equal((await A.enLinea('cobros', u, { punto: 'Barra', items })).status, 409);
  A.sinRed('cobros', u, 30, { punto: 'Barra', items });
  const [r] = await A.subir();
  assert.equal(r.status, 201);
  for (const x of [/no permitido/i, /tope diario/, /stock/]) assert.match(r.body.incidencia, x);
  assert.equal((await estadoM('1')).saldo, 70);
  const L = (await api('GET', 'incidencias')).body.lista;
  assert.deepEqual([L.length, L[0].registrada, L[0].monto], [1, true, 30]);
  assert.equal((await api('GET', 'estado')).body.incidencias, 1);
  assert.equal((await api('POST', `incidencias/${L[0].id}/revisar`, {})).status, 400);
  assert.equal((await api('POST', `incidencias/${L[0].id}/revisar`, { nota: 'Hablado con la barra' })).status, 200);
  assert.equal((await api('GET', 'estado')).body.incidencias, 0);
  assert.equal((await api('GET', 'incidencias', null, 'u4')).status, 403);
});

test('chip: lo que no se puede registrar queda guardado y se puede registrar después', async () => {
  const { uids: [u] } = await eventoChip('No registrada');
  const A = celular(); await A.iniciar();
  await api('POST', 'manillas/1/activar', {}); await A.enLinea('recargas', u, { monto: 50, metodo: 'Efectivo' });
  // Se devolvió el saldo en caja antes de que subiera el cobro: la manilla ya puede ser de otra persona.
  A.sinRed('cobros', u, 20, { punto: 'Barra' });
  await api('POST', 'cierre/1', { accion: 'devolver' });
  const [r] = await A.subir();
  assert.equal(r.status, 202);
  assert.equal((await estadoM('1')).saldo, 0);
  const i = (await api('GET', 'incidencias')).body.lista[0];
  assert.deepEqual([i.registrada, i.monto, i.cod], [false, 20, '000001']);
  assert.equal((await api('POST', `incidencias/${i.id}/registrar`)).status, 409);
  // Una operación que sube con el mismo identificador no se repite.
  A.sinRed('cobros', u, 1, { punto: 'Barra', cod: '999999', idem: 'rep-1' }); await A.subir();
  A.sinRed('cobros', u, 1, { punto: 'Barra', cod: '999999', idem: 'rep-1' }); await A.subir();
  assert.equal((await api('GET', 'incidencias')).body.lista.length, 2);
  await api('POST', 'manillas/registrar', { desde: 999999, cantidad: 1 }); await api('POST', 'manillas/999999/activar', {});
  await pool.query("UPDATE manillas SET titular_t = now() - interval '1 hour' WHERE cod = '999999'");
  const j = (await api('GET', 'incidencias')).body.lista.find((x) => x.cod === '999999');
  assert.equal((await api('POST', `incidencias/${j.id}/registrar`)).status, 200);
  assert.equal((await api('GET', 'conciliacion')).body.ok, true);
});

test('chip: copia vieja, chip vacío, datos alterados, bloqueo y chip de otro evento', async () => {
  const { uids: [u, v] } = await eventoChip('Copias');
  const A = celular(); await A.iniciar();
  for (const n of [1, 2]) await api('POST', `manillas/${n}/activar`, {});
  await A.enLinea('recargas', u, { monto: 50, metodo: 'Efectivo' });
  const copia = chips[u];
  await A.enLinea('cobros', u, { punto: 'Barra', monto: 45 });
  const bueno = chips[u];
  // Restaurar la copia con 50: otro celular la rechaza porque el contador va en el servidor.
  chips[u] = copia;
  const r = await api('POST', 'cobros', { uid: u, bloque: copia, punto: 'Barra', monto: 10 });
  assert.deepEqual([r.status, r.body.chip], [409, 'copia']);
  assert.ok((await api('GET', 'estado')).body.conts['000001'] > 0);
  // Copiada a otro chip o alterada: firma inválida.
  assert.equal((await api('POST', 'cobros', { uid: v, bloque: bueno, punto: 'Barra', monto: 1 })).body.chip, 'invalido');
  assert.equal((await api('POST', 'cobros', { uid: u, bloque: bueno.slice(0, 30) + (bueno[30] === '0' ? '1' : '0') + bueno.slice(31), punto: 'Barra', monto: 1 })).body.chip, 'invalido');
  // Chip borrado: no se cobra hasta que alguien con permiso lo vuelva a grabar.
  assert.equal((await api('POST', 'cobros', { uid: u, punto: 'Barra', monto: 1 })).body.chip, 'vacio');
  assert.equal((await api('POST', 'chip/leer', { uid: u, forzar: true }, 'u4')).status, 403);
  chips[u] = undefined; await A.enLinea('chip/leer', u, { forzar: true });
  assert.equal(A.leer(u).saldo, 500);
  assert.ok(!CH.masViejo(A.leer(u).cont, CH.leerBloque(bueno, CH.claveChip((await pool.query('SELECT secreto FROM eventos ORDER BY id DESC LIMIT 1')).rows[0].secreto), u).cont));
  // Bloqueada: el chip se actualiza y ya no sirve; desbloqueada vuelve con su saldo.
  await api('POST', 'manillas/1/bloquear', {});
  await A.enLinea('chip/leer', u, {}); assert.equal(A.leer(u).est, 'Bloqueada');
  await api('POST', 'manillas/1/desbloquear', {});
  await A.enLinea('chip/leer', u, {}); assert.deepEqual([A.leer(u).est, A.leer(u).saldo], ['Activa', 500]);
  // El mismo chip en otro evento: se graba de cero.
  const XLSX = require('../xlsx');
  const ev2 = (await api('POST', 'eventos', { nombre: 'Otro evento' })).body;
  await api('POST', 'sesion/evento', { id: ev2.id });
  await api('POST', 'manillas/importar', { confirmar: true, archivo: XLSX.escribir([{ nombre: 'H', filas: [['Código', 'Chip'], ['000009', u]] }]).toString('base64') });
  const B = celular(); await B.iniciar();
  assert.equal((await B.enLinea('chip/leer', u, {})).status, 200);
  assert.deepEqual([B.leer(u).cod, B.leer(u).saldo, B.leer(u).est], ['000009', 0, 'Disponible']);
});

test('chip: respuesta perdida, mismo identificador y cobro solo con la manilla', async () => {
  const { ev, uids: [u] } = await eventoChip('Respuesta perdida');
  const A = celular(); await A.iniciar();
  await api('POST', 'manillas/1/activar', {}); await A.enLinea('recargas', u, { monto: 50, metodo: 'Efectivo' });
  // El servidor registró el cobro pero la app no se enteró: lo hace en el chip y lo sube con el mismo identificador.
  await api('POST', 'cobros', { uid: u, bloque: chips[u], punto: 'Barra', monto: 10, idem: 'perdida-1' });
  A.sinRed('cobros', u, 10, { punto: 'Barra', idem: 'perdida-1' });
  const [r] = await A.subir();
  assert.deepEqual([r.status, r.body.repetido, r.body.saldo], [201, true, 40]);
  await A.enLinea('chip/leer', u, {});
  assert.equal(A.leer(u).saldo, 4000);
  // El mismo identificador con otro monto no se acepta.
  assert.equal((await api('POST', 'cobros', { cod: '1', punto: 'Barra', monto: 11, idem: 'perdida-1' })).status, 409);
  // Cobro solo con la manilla.
  await api('PUT', 'eventos/' + ev.id, { soloManilla: true, sinRed: { cobro: 30, total: 100, horas: 6 } });
  assert.equal((await api('POST', 'cobros', { cod: '1', punto: 'Barra', monto: 1 })).status, 409);
  assert.equal((await A.enLinea('cobros', u, { punto: 'Barra', monto: 1 })).status, 201);
  const e = (await api('GET', 'estado')).body;
  assert.deepEqual([e.soloManilla, e.sinRed], [true, { cobro: 30, total: 100, horas: 6 }]);
  assert.equal((await api('GET', 'estado', null, 'u5')).body.chipClave, undefined);
  // Manilla cerrada con saldo: se puede devolver.
  await api('POST', 'cierre/1', { accion: 'cerrar' });
  assert.equal((await api('POST', 'cierre/1', { accion: 'devolver' })).body.devuelto, 39);
});

test('anular no abona a la persona siguiente, y los intentos de ingreso simultáneos no saltan el bloqueo', async () => {
  await eventoChip('Titulares');
  await api('POST', 'manillas/1/activar', { cli: 'Ana' });
  await api('POST', 'recargas', { cod: '1', monto: 10, metodo: 'Efectivo' });
  const c = await api('POST', 'cobros', { cod: '1', punto: 'Barra', monto: 10 });
  await api('POST', 'cierre/1', { accion: 'cerrar' }); await api('POST', 'manillas/1/liberar');
  await api('POST', 'manillas/1/activar', { cli: 'Beto' });
  assert.equal((await api('POST', `movimientos/${c.body.id}/anular`, { motivo: 'Error' })).status, 409);
  const R = await Promise.all(Array.from({ length: 12 }, () => fetch(base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: 'u4', clave: '0000' }) })));
  assert.ok(R.filter((r) => r.status === 401).length < 5);
  assert.equal((await fetch(base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: 'u4', clave: '4444' }) })).status, 429);
});

test('canje: consultar la entrada antes de entregarla', async () => {
  const XLSX = require('../xlsx');
  const { uids: [u] } = await eventoChip('Consulta');
  await api('POST', 'entradas/importar', { confirmar: true, archivo: XLSX.escribir([{ nombre: 'H', filas: [['Código', 'Tipo', 'Titular'], ['CH-1', '', 'Ana']] }]).toString('base64') });
  let q = await api('GET', 'entradas/consultar?codigo=ch-1');
  assert.deepEqual([q.status, q.body.codigo, q.body.titular, q.body.canjeada], [200, 'CH-1', 'Ana', null]);
  assert.equal((await api('GET', 'entradas/consultar?codigo=NADA')).status, 409);
  await api('POST', 'manillas/1/canjear', { entrada: 'CH-1' });
  q = await api('GET', 'entradas/consultar?codigo=CH-1');
  assert.equal(q.body.canjeada, '000001');
  const A = celular(); await A.iniciar(); await A.enLinea('chip/leer', u, { forzar: true });
  assert.equal(A.leer(u).est, 'Activa');
});

test('chip: 400 operaciones al azar con 4 celulares y la web; al final chip y servidor coinciden', async () => {
  const { uids } = await eventoChip('Azar', 5);
  const cel = [celular(), celular(), celular(), celular()];
  for (const c of cel) await c.iniciar();
  for (let i = 1; i <= 5; i++) { await api('POST', `manillas/${i}/activar`, {}); await cel[0].enLinea('recargas', uids[i - 1], { monto: 100, metodo: 'Efectivo' }); }
  let semilla = 7;
  const az = (n) => { semilla = (semilla * 1103515245 + 12345) % 2147483648; return semilla % n; };
  for (let i = 0; i < 400; i++) {
    const k = az(5), u = uids[k], c = cel[az(4)], monto = 1 + az(15), d = c.leer(u);
    switch (az(7)) {
      case 0: await c.enLinea('cobros', u, { punto: 'Barra', monto }); break;
      case 1: await c.enLinea('recargas', u, { monto, metodo: 'Efectivo' }); break;
      case 2: case 3: if (d.saldo >= monto * 100) c.sinRed('cobros', u, monto, { punto: 'Barra' }); break;
      case 4: c.sinRed('recargas', u, monto, { metodo: 'Efectivo' }); break;
      case 5: await api('POST', 'recargas', { cod: String(k + 1), monto, metodo: 'Efectivo' }); break;
      default: await c.subir();
    }
  }
  for (const c of cel) for (const r of await c.subir()) assert.equal(r.status, 201);
  for (let i = 0; i < 5; i++) {
    await cel[0].enLinea('chip/leer', uids[i], {});
    assert.equal(cel[0].leer(uids[i]).saldo, Math.round((await estadoM(String(i + 1))).saldo * 100), 'manilla ' + (i + 1));
  }
  const inc = (await api('GET', 'incidencias')).body;
  assert.deepEqual([inc.lista.length, inc.negativas.length], [0, 0]);
  assert.equal((await api('GET', 'conciliacion')).body.ok, true);
});
