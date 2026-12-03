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
  await pool.query('DROP TABLE IF EXISTS auditoria, productos, eventos, sesiones, turnos, movimientos, manillas, puntos, tipos, metodos, usuarios, config CASCADE');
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
  assert.ok(body.evento); // deja un evento abierto
  assert.equal((await api('GET', 'eventos')).body.length, 3);
  assert.equal((await api('POST', 'demo')).status, 409);
  await api('POST', 'eventos/cerrar');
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
  await api('POST', 'eventos/cerrar');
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
  await pool.query("INSERT INTO movimientos (tipo,cod,monto,punto,op,met) SELECT 'Recarga','000950',100,'Caja','Caja 1','Efectivo' FROM generate_series(1,2500)");
  await pool.query("UPDATE manillas SET saldo = saldo + 250000 WHERE cod = '000950'");
  const { body } = await api('GET', 'estado');
  const R = body.resumen;
  assert.equal(Math.round((R.rec - R.cob - R.dev - R.saldo) * 100), 0, 'la caja debe cuadrar');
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

test('eventos: los movimientos quedan asociados al evento abierto', async () => {
  assert.equal((await api('POST', 'eventos', { nombre: 'Noche 1' }, 'u3')).status, 403); // caja no abre eventos
  assert.equal((await api('POST', 'eventos', { nombre: 'Noche 1' }, 'u2')).status, 201);
  assert.equal((await api('POST', 'eventos', { nombre: 'Otra' })).status, 409); // uno a la vez
  await api('POST', 'puntos', { nombre: 'Barra Ev' });
  await api('POST', 'manillas/registrar', { desde: 970, cantidad: 1 });
  await api('POST', 'manillas/970/activar', {});
  await api('POST', 'recargas', { cod: '970', monto: 40, metodo: 'Efectivo' });
  await api('POST', 'cobros', { cod: '970', punto: 'Barra Ev', monto: 15 });
  const est = await api('GET', 'estado');
  assert.equal(est.body.evento.nombre, 'Noche 1');
  assert.equal((await api('POST', 'eventos/cerrar')).status, 200);
  await api('POST', 'cobros', { cod: '970', punto: 'Barra Ev', monto: 5 }); // fuera del evento
  const L = (await api('GET', 'eventos')).body;
  const ev = L.find((e) => e.nombre === 'Noche 1');
  assert.ok(ev.fin);
  assert.equal(ev.rec, 40);
  assert.equal(ev.ventas, 15);
  assert.equal(ev.nCobros, 1);
  const mv = (await api('GET', 'movimientos?evento=' + ev.id)).body;
  assert.equal(mv.total, 2);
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
