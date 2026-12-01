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
  await pool.query('DROP TABLE IF EXISTS auditoria, productos, sesiones, turnos, movimientos, manillas, puntos, tipos, metodos, usuarios, config CASCADE');
  await prepararBase(pool);
  server = crearApp(pool).listen(0);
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
  const r = await fetch(base + 'saldo/10');
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.cod, '000010');
  assert.equal(j.cli, undefined);
  assert.equal((await fetch(base + 'saldo/40')).status, 404); // registrada pero disponible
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
  assert.equal(Math.round((sum('Recarga') + sum('Cobro') - saldo) * 100), 0);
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
