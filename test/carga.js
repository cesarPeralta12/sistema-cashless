// Prueba de carga: muchas terminales cobrando al mismo tiempo.
// Uso: DATABASE_URL=postgres://... npm run carga   (¡la base se vacía! usar solo una base de prueba)
// Opcional: MANILLAS=300 COBROS=3000 TERMINALES=40
const { crearPool, prepararBase } = require('../db');
const { crearApp } = require('../app');
const { hashClave } = require('../auth');

const MANILLAS = Number(process.env.MANILLAS) || 300;
const COBROS = Number(process.env.COBROS) || 3000;
const TERMINALES = Number(process.env.TERMINALES) || 40;

(async () => {
  const pool = crearPool(process.env.DATABASE_URL);
  await pool.query('DROP TABLE IF EXISTS auditoria, productos, sesiones, turnos, movimientos, manillas, puntos, tipos, metodos, usuarios, config CASCADE');
  await prepararBase(pool);
  await pool.query("UPDATE usuarios SET clave_hash = $1 WHERE id = 'u1'", [hashClave('carga-prueba-123')]);
  const server = crearApp(pool).listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  const lg = await fetch(base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: 'u1', clave: 'carga-prueba-123' }) });
  const cookie = lg.headers.get('set-cookie').split(';')[0];
  const api = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };

  console.log(`Preparando ${MANILLAS} manillas con saldo...`);
  await api('POST', 'puntos', { nombre: 'Barra' });
  await api('POST', 'puntos', { nombre: 'Comidas' });
  await api('POST', 'metodos', { nombre: 'Efectivo' });
  await api('POST', 'manillas/registrar', { desde: 1, cantidad: MANILLAS });
  for (let i = 1; i <= MANILLAS; i++) {
    await api('POST', `manillas/${i}/activar`, {});
    await api('POST', 'recargas', { cod: String(i), monto: 100, metodo: 'Efectivo' });
  }

  // Cada cobro va a una manilla al azar; varias terminales chocan sobre las mismas manillas.
  console.log(`Enviando ${COBROS} cobros desde ${TERMINALES} terminales a la vez...`);
  const tiempos = [], res = { 201: 0, 409: 0, otro: 0 };
  let siguiente = 0, repetidos = 0;
  const inicio = Date.now();
  async function terminal(n) {
    while (siguiente < COBROS) {
      const i = siguiente++;
      const cod = String(1 + Math.floor(Math.random() * MANILLAS));
      const body = { cod, monto: 5 + Math.floor(Math.random() * 20), punto: n % 2 ? 'Barra' : 'Comidas', idem: `carga-${i}` };
      const t0 = performance.now();
      const r = await api('POST', 'cobros', body);
      tiempos.push(performance.now() - t0);
      res[r.status] !== undefined ? res[r.status]++ : res.otro++;
      // Uno de cada 20 cobros se reenvía (simula corte de conexión): no debe cobrarse dos veces.
      if (i % 20 === 0) { const r2 = await api('POST', 'cobros', body); if (r2.body.repetido || r2.status === 409) repetidos++; }
    }
  }
  await Promise.all(Array.from({ length: TERMINALES }, (_, n) => terminal(n)));
  const seg = (Date.now() - inicio) / 1000;

  // Verificación: el dinero cuadra y ningún saldo es negativo.
  const q = (await pool.query(`SELECT
      (SELECT COALESCE(SUM(monto),0) FROM movimientos WHERE tipo='Recarga') AS rec,
      (SELECT COALESCE(-SUM(monto),0) FROM movimientos WHERE tipo='Cobro') AS cob,
      (SELECT COALESCE(SUM(saldo),0) FROM manillas) AS saldo,
      (SELECT COUNT(*) FROM manillas WHERE saldo < 0) AS negativos,
      (SELECT COUNT(*) FROM movimientos WHERE tipo='Cobro') AS n_cob`)).rows[0];
  tiempos.sort((a, b) => a - b);
  const p = (x) => tiempos[Math.min(tiempos.length - 1, Math.floor(tiempos.length * x))].toFixed(0);
  const cuadra = Number(q.rec) - Number(q.cob) === Number(q.saldo);
  console.log(`
Resultado
  Cobros procesados:    ${COBROS} en ${seg.toFixed(1)} s  (${(COBROS / seg).toFixed(0)} por segundo)
  Aprobados:            ${res[201]}   Rechazados por saldo: ${res[409]}   Errores: ${res.otro}
  Tiempo de respuesta:  mediana ${p(0.5)} ms · p95 ${p(0.95)} ms · máximo ${p(0.999)} ms
  Reenvíos sin duplicar: ${repetidos} de ${Math.ceil(COBROS / 20)}
  Cobros en la base:    ${q.n_cob} (deben ser ${res[201]})
  Saldos negativos:     ${q.negativos}
  Caja cuadra:          ${cuadra ? 'sí' : 'NO'} (recargas ${q.rec / 100} − cobros ${q.cob / 100} = saldo ${q.saldo / 100})`);
  const ok = cuadra && Number(q.negativos) === 0 && Number(q.n_cob) === res[201] && res.otro === 0 && repetidos === Math.ceil(COBROS / 20);
  console.log(ok ? '\nPRUEBA DE CARGA SUPERADA' : '\nPRUEBA DE CARGA CON FALLAS');
  server.close(); await pool.end();
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
