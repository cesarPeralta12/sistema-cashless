// Pruebas de la API contra una base PostgreSQL real.
// Uso: DATABASE_URL=postgres://... npm test   (la base se vacía al empezar)
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { crearPool, prepararBase } = require('../db');
const { crearApp } = require('../app');
const { hashClave } = require('../auth');

let pool, server, base;
const cookies = {};
before(async () => {
  pool = crearPool(process.env.DATABASE_URL);
  await pool.query('DROP TABLE IF EXISTS movimientos, manillas, puntos, tipos, metodos, usuarios, config');
  await prepararBase(pool);
  server = crearApp(pool).listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/`;
  // Claves de prueba: admin con contraseña; el resto se asigna desde la API.
  await pool.query("UPDATE usuarios SET clave_hash = $1 WHERE id = 'u1'", [hashClave('admin-prueba-123')]);
  cookies.u1 = await login('u1', 'admin-prueba-123');
  for (const [id, clave] of [['u4', '4444'], ['u5', 'contador-prueba']]) {
    const r = await api('PUT', `usuarios/${id}/clave`, { clave });
    assert.equal(r.status, 200);
    cookies[id] = await login(id, clave);
  }
});
after(async () => { server.close(); await pool.end(); });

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
  const dif = Math.round((sum('Recarga') + sum('Cobro') + sum('Devolución') - saldo) * 100);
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
