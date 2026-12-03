// API del sistema cashless.
// El servidor es la única fuente de verdad del saldo: cada operación de dinero
// corre en una transacción y valida estado y saldo en la base de datos.
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const A = require('./auth');

// Qué perfil puede hacer cada acción (la misma tabla que se ve en Configuración).
const PERMISOS = {
  ver_resumen:  ['admin', 'supervisor', 'contador'],
  manillas:     ['admin', 'caja', 'supervisor'],
  recargar:     ['admin', 'caja'],
  cobrar:       ['admin', 'punto'],
  cerrar:       ['admin', 'caja', 'supervisor'],
  reportes:     ['admin', 'supervisor', 'contador'],
  configurar:   ['admin'],
  anular:       ['admin', 'supervisor'],
  turno:        ['admin', 'caja'],
  eventos:      ['admin', 'supervisor'],
};
// Una recarga cuenta como efectivo en el turno si su método contiene "efectivo".
const ES_EFECTIVO = "met ILIKE '%efectivo%'";
const ROLES = ['admin', 'supervisor', 'caja', 'punto', 'contador'];

class Fallo extends Error {
  constructor(status, mensaje) { super(mensaje); this.status = status; }
}

const pad = (n) => String(n).padStart(6, '0');
function normCod(c) {
  c = String(c ?? '').trim().replace(/^#/, '');
  if (!c) throw new Fallo(400, 'Falta el código de la manilla.');
  return /^\d+$/.test(c) ? pad(Number(c)) : c;
}
function aCentavos(x) {
  const n = Number(x);
  if (!Number.isFinite(n) || n <= 0) throw new Fallo(400, 'Ingresa un monto mayor a 0.');
  const c = Math.round(n * 100);
  if (c > 100000000) throw new Fallo(400, 'El monto es demasiado alto.');
  return c;
}
const aUnidades = (c) => Number(c) / 100;
function texto(x, campo, max = 80) {
  const v = String(x ?? '').trim();
  if (!v) throw new Fallo(400, `Falta ${campo.charAt(0).toLowerCase() + campo.slice(1)}.`);
  if (v.length > max) throw new Fallo(400, `${campo} es demasiado largo.`);
  return v;
}

function crearApp(pool) {
  const app = express();
  app.set('trust proxy', 1); // detrás del proxy de Coolify: detectar HTTPS para la cookie segura
  app.use(express.json({ limit: '400kb' }));

  // Transacción con reintento simple.
  async function tx(fn) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  // Usuario que opera: sale de la sesión iniciada (cookie HttpOnly).
  async function usuario(req) {
    const t = A.leerCookie(req, A.COOKIE);
    if (!t) throw new Fallo(401, 'Inicia sesión para continuar.');
    const { rows } = await pool.query(
      'SELECT u.id, u.nombre, u.rol FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id WHERE s.token_hash = $1 AND s.expira > now()',
      [A.hashToken(t)]);
    if (!rows[0]) throw new Fallo(401, 'Tu sesión expiró. Vuelve a iniciar sesión.');
    return rows[0];
  }
  const puede = (accion) => async (req, _res, next) => {
    try {
      const u = await usuario(req);
      if (!PERMISOS[accion].includes(u.rol)) throw new Fallo(403, 'Tu perfil no tiene permiso para esta acción.');
      req.u = u;
      next();
    } catch (e) { next(e); }
  };
  const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
  // Deja constancia de un cambio de configuración o de una acción sensible.
  async function auditar(quien, accion, detalle, c = pool) {
    await c.query('INSERT INTO auditoria (usuario, accion, detalle) VALUES ($1, $2, $3)', [quien, accion, detalle == null ? null : String(detalle).slice(0, 300)]);
  }

  // ---------- lectura ----------
  app.get('/api/salud', h(async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  }));

  // Lista para la pantalla de ingreso: nombre, perfil y si entra con PIN.
  app.get('/api/usuarios', h(async (_req, res) => {
    const { rows } = await pool.query('SELECT id, nombre, rol, (clave_hash IS NOT NULL) AS activo FROM usuarios ORDER BY creado, id');
    res.json(rows.map((u) => ({ ...u, pin: A.ROLES_PIN.includes(u.rol) })));
  }));

  // Marca del cliente: pública para la pantalla de ingreso, la consulta de saldo y las etiquetas.
  // El logo no viaja con los datos: se entrega como dirección propia (api/logo?v=…) que el navegador guarda en caché.
  const versionLogo = (l) => crypto.createHash('sha1').update(l).digest('hex').slice(0, 12);
  const marcaDe = (c) => ({ nombre: c.marca_nombre, lema: c.marca_lema, color: c.marca_color, logo: c.marca_logo ? 'api/logo?v=' + versionLogo(c.marca_logo) : null });
  app.get('/api/marca', h(async (_req, res) => {
    const { rows } = await pool.query('SELECT * FROM config WHERE id = 1');
    res.set('Cache-Control', 'no-cache');
    res.json({ ...marcaDe(rows[0]), moneda: rows[0].moneda });
  }));
  app.get('/api/logo', h(async (_req, res) => {
    const { rows } = await pool.query('SELECT marca_logo FROM config WHERE id = 1');
    const m = /^data:(image\/[a-z+]+);base64,(.+)$/.exec(rows[0].marca_logo || '');
    if (!m) throw new Fallo(404, 'Sin logo.');
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'"); // un SVG no puede ejecutar código
    res.type(m[1]).send(Buffer.from(m[2], 'base64'));
  }));

  // ---------- sesión ----------
  const intentosIp = new Map();
  app.post('/api/login', h(async (req, res) => {
    const id = String(req.body.usuario ?? ''), clave = String(req.body.clave ?? '');
    const { rows } = await pool.query('SELECT * FROM usuarios WHERE id = $1', [id]);
    const u = rows[0];
    const malo = new Fallo(401, 'Usuario o clave incorrectos.');
    if (!u || !u.clave_hash) throw malo;
    if (u.bloqueado_hasta && new Date(u.bloqueado_hasta) > new Date()) {
      const min = Math.ceil((new Date(u.bloqueado_hasta) - new Date()) / 60000);
      throw new Fallo(429, `Demasiados intentos fallidos. Prueba de nuevo en ${min} minuto${min === 1 ? '' : 's'}.`);
    }
    // Límite por IP, además del bloqueo por usuario.
    const ip = req.ip || 'x', ahoraL = Date.now();
    const vi = (intentosIp.get(ip) || []).filter((t) => ahoraL - t < 15 * 60000);
    if (vi.length >= 30) throw new Fallo(429, 'Demasiados intentos desde este equipo. Espera unos minutos.');
    if (!A.verificarClave(clave, u.clave_hash)) {
      vi.push(ahoraL); intentosIp.set(ip, vi);
      if (intentosIp.size > 5000) intentosIp.clear();
      // Contador atómico en la base: peticiones simultáneas no pueden saltarse el bloqueo.
      const n = (await pool.query(`UPDATE usuarios SET intentos = intentos + 1,
          bloqueado_hasta = CASE WHEN intentos + 1 >= $2 THEN now() + interval '${A.MINUTOS_BLOQUEO} minutes' ELSE bloqueado_hasta END
        WHERE id = $1 AND (bloqueado_hasta IS NULL OR bloqueado_hasta <= now()) RETURNING intentos`, [id, A.MAX_INTENTOS])).rows[0];
      if (!n) throw new Fallo(429, 'Demasiados intentos fallidos. Prueba de nuevo más tarde.');
      if (n.intentos >= A.MAX_INTENTOS) {
        await pool.query('UPDATE usuarios SET intentos = 0 WHERE id = $1', [id]);
        await auditar(u.nombre, 'Usuario bloqueado', `${A.MAX_INTENTOS} intentos fallidos de inicio de sesión`);
        throw new Fallo(429, `Demasiados intentos fallidos. Usuario bloqueado por ${A.MINUTOS_BLOQUEO} minutos.`);
      }
      throw malo;
    }
    await pool.query('UPDATE usuarios SET intentos = 0, bloqueado_hasta = NULL WHERE id = $1', [id]);
    await pool.query('DELETE FROM sesiones WHERE expira < now()');
    const token = A.nuevoToken();
    await pool.query(`INSERT INTO sesiones (token_hash, usuario_id, expira) VALUES ($1, $2, now() + interval '${A.HORAS_SESION} hours')`, [A.hashToken(token), id]);
    A.ponerCookie(req, res, token, A.HORAS_SESION * 3600);
    res.json({ id: u.id, nombre: u.nombre, rol: u.rol });
  }));

  app.post('/api/logout', h(async (req, res) => {
    const t = A.leerCookie(req, A.COOKIE);
    if (t) await pool.query('DELETE FROM sesiones WHERE token_hash = $1', [A.hashToken(t)]);
    A.ponerCookie(req, res, '', 0);
    res.json({ ok: true });
  }));

  app.get('/api/yo', h(async (req, res) => res.json(await usuario(req))));

  app.get('/api/estado', h(async (req, res) => {
    // El perfil Punto de consumo solo recibe lo necesario para cobrar: sin clientes, saldos ni movimientos ajenos.
    const solo = (await usuario(req)).rol === 'punto';
    const [cfg, us, pt, tp, mt, ma, mv] = await Promise.all([
      pool.query('SELECT * FROM config WHERE id = 1'),
      pool.query('SELECT id, nombre, rol, (clave_hash IS NOT NULL) AS activo, (bloqueado_hasta > now()) AS bloqueado FROM usuarios ORDER BY creado, id'),
      pool.query('SELECT nombre FROM puntos ORDER BY creado'),
      pool.query('SELECT nombre, tope_diario, restringido FROM tipos ORDER BY creado'),
      pool.query('SELECT nombre FROM metodos ORDER BY creado'),
      pool.query('SELECT cod, est, cli, tipo, saldo FROM manillas ORDER BY cod'),
      pool.query('SELECT id, t, tipo, cod, monto, punto, op, met, anula, motivo, turno_id, detalle FROM movimientos ORDER BY id DESC LIMIT 2000'),
    ]);
    const pr = await pool.query('SELECT id, punto, nombre, precio, restringido, stock FROM productos ORDER BY punto, creado, id');
    const ev = await pool.query('SELECT * FROM eventos WHERE fin IS NULL');
    const tu = await pool.query('SELECT * FROM turnos ORDER BY id DESC LIMIT 100');
    const yo = await usuario(req);
    const mio = await pool.query('SELECT * FROM turnos WHERE usuario_id = $1 AND cerrado IS NULL', [yo.id]);
    const c = cfg.rows[0];
    const resumen = solo ? null : await resumenGeneral(c.zona);
    const manillas = {};
    if (!solo) for (const m of ma.rows) manillas[m.cod] = { ...m, saldo: aUnidades(m.saldo) };
    const movs = solo ? mv.rows.filter((m) => m.op === yo.nombre).slice(0, 50) : mv.rows;
    res.json({
      moneda: c.moneda,
      marca: marcaDe(c),
      limCobro: aUnidades(c.lim_cobro),
      tiposInfo: tp.rows.map((r) => ({ nombre: r.nombre, tope: aUnidades(r.tope_diario), restringido: r.restringido })),
      pol: { devolver: c.pol_devolver, mantener: c.pol_mantener, cerrar: c.pol_cerrar },
      usuarios: solo ? us.rows.filter((u) => u.id === yo.id) : us.rows,
      puntos: pt.rows.map((r) => r.nombre),
      tipos: tp.rows.map((r) => r.nombre),
      metodos: mt.rows.map((r) => r.nombre),
      manillas,
      movs: movs.reverse().map((m) => ({ ...m, id: Number(m.id), anula: m.anula ? Number(m.anula) : null, turno_id: m.turno_id ? Number(m.turno_id) : null, t: new Date(m.t).getTime(), monto: aUnidades(m.monto) })),
      productos: pr.rows.map((p) => ({ id: Number(p.id), punto: p.punto, nombre: p.nombre, precio: aUnidades(p.precio), restringido: p.restringido, stock: p.stock })),
      evento: ev.rows[0] ? fmtEvento(ev.rows[0]) : null,
      resumen,
      turnos: solo ? [] : tu.rows.map(fmtTurno),
      miTurno: mio.rows[0] ? await resumenTurno(pool, mio.rows[0]) : null,
    });
  }));

  // Totales sobre TODOS los movimientos (la pantalla solo recibe los últimos 2.000).
  // Ventas netas = cobros − anulaciones. Las estadísticas excluyen los cobros anulados.
  async function resumenGeneral(zona) {
    const tot = (await pool.query(`SELECT
        COALESCE(SUM(monto) FILTER (WHERE tipo='Recarga'),0) AS rec,
        COALESCE(-SUM(monto) FILTER (WHERE tipo IN ('Cobro','Anulación')),0) AS cob,
        COALESCE(-SUM(monto) FILTER (WHERE tipo='Devolución'),0) AS dev,
        COUNT(*) AS n,
        (SELECT COALESCE(SUM(saldo),0) FROM manillas) AS saldo
      FROM movimientos`)).rows[0];
    const pp = (await pool.query(`SELECT punto, -SUM(monto) AS total FROM movimientos WHERE tipo IN ('Cobro','Anulación') GROUP BY punto HAVING SUM(monto) <> 0 ORDER BY 2 DESC`)).rows;
    const validos = `tipo='Cobro' AND NOT EXISTS (SELECT 1 FROM movimientos a WHERE a.anula = m.id)`;
    const hr = (await pool.query(`SELECT EXTRACT(HOUR FROM t AT TIME ZONE $1)::int AS h, -SUM(monto) AS total, COUNT(*) AS n
      FROM movimientos m WHERE ${validos} AND t >= now() - interval '24 hours' GROUP BY 1`, [zona])).rows;
    const top = (await pool.query(`SELECT d->>'nombre' AS nombre, SUM((d->>'cant')::int) AS n, SUM((d->>'cant')::int * (d->>'precio')::numeric) AS total
      FROM movimientos m, jsonb_array_elements(m.detalle) d WHERE ${validos} AND m.detalle IS NOT NULL GROUP BY 1 ORDER BY 3 DESC LIMIT 5`)).rows;
    const dist = async (col) => (await pool.query(`SELECT DISTINCT ${col} AS v FROM movimientos ORDER BY 1`)).rows.map((x) => x.v);
    const horas = Array(24).fill(0);
    for (const x of hr) horas[x.h] = aUnidades(x.total);
    return {
      rec: aUnidades(tot.rec), cob: aUnidades(tot.cob), dev: aUnidades(tot.dev), saldo: aUnidades(tot.saldo), n: Number(tot.n),
      porPunto: pp.map((x) => ({ punto: x.punto, total: aUnidades(x.total) })),
      horas, nCobros24: hr.reduce((a, x) => a + Number(x.n), 0), total24: aUnidades(hr.reduce((a, x) => a + Number(x.total), 0)),
      top: top.map((x) => ({ nombre: x.nombre, n: Number(x.n), total: Number(x.total) })),
      ops: await dist('op'), puntosMov: await dist('punto'),
    };
  }

  // Reportes: el filtrado y las sumas se hacen en el servidor sobre todos los movimientos.
  app.get('/api/movimientos', puede('reportes'), h(async (req, res) => {
    const zona = (await pool.query('SELECT zona FROM config WHERE id = 1')).rows[0].zona;
    const cond = [], p = [];
    const f = String(req.query.fecha || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(f)) { p.push(f, zona); cond.push(`m.t >= ($1::date::timestamp AT TIME ZONE $2) AND m.t < (($1::date + 1)::timestamp AT TIME ZONE $2)`); }
    for (const k of ['punto', 'op', 'tipo']) if (req.query[k]) { p.push(String(req.query[k])); cond.push(`m.${k} = $${p.length}`); }
    if (/^\d+$/.test(String(req.query.evento || ''))) { p.push(Number(req.query.evento)); cond.push(`m.evento_id = $${p.length}`); }
    const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
    const sum = (await pool.query(`SELECT tipo, COUNT(*) AS n, SUM(ABS(monto)) AS total FROM movimientos m ${where} GROUP BY tipo`, p)).rows;
    const L = (await pool.query(`SELECT m.id, m.t, m.tipo, m.cod, m.monto, m.punto, m.op, m.met, m.motivo, m.anula,
        EXISTS (SELECT 1 FROM movimientos a WHERE a.anula = m.id) AS anulado
      FROM movimientos m ${where} ORDER BY m.id DESC LIMIT 3000`, p)).rows;
    const sumas = {};
    for (const x of sum) sumas[x.tipo] = { n: Number(x.n), total: aUnidades(x.total) };
    res.json({
      total: sum.reduce((a, x) => a + Number(x.n), 0), sumas,
      movs: L.map((m) => ({ ...m, id: Number(m.id), anula: m.anula ? Number(m.anula) : null, t: new Date(m.t).getTime(), monto: aUnidades(m.monto) })),
    });
  }));

  // ---------- eventos ----------
  function fmtEvento(e) {
    return { id: Number(e.id), nombre: e.nombre, inicio: new Date(e.inicio).getTime(), fin: e.fin ? new Date(e.fin).getTime() : null, abrio: e.abrio, cerro: e.cerro };
  }
  // Lista de eventos con sus totales (ventas netas = cobros − anulaciones).
  app.get('/api/eventos', puede('reportes'), h(async (_req, res) => {
    const { rows } = await pool.query(`SELECT e.*,
        COALESCE(SUM(m.monto) FILTER (WHERE m.tipo='Recarga'),0) AS rec,
        COALESCE(-SUM(m.monto) FILTER (WHERE m.tipo IN ('Cobro','Anulación')),0) AS ventas,
        COALESCE(-SUM(m.monto) FILTER (WHERE m.tipo='Devolución'),0) AS dev,
        COUNT(m.id) FILTER (WHERE m.tipo='Cobro') AS n_cobros,
        COUNT(DISTINCT m.cod) AS manillas
      FROM eventos e LEFT JOIN movimientos m ON m.evento_id = e.id
      GROUP BY e.id ORDER BY e.id DESC LIMIT 200`);
    res.json(rows.map((e) => ({ ...fmtEvento(e), rec: aUnidades(e.rec), ventas: aUnidades(e.ventas), dev: aUnidades(e.dev), nCobros: Number(e.n_cobros), manillas: Number(e.manillas) })));
  }));
  app.post('/api/eventos', puede('eventos'), h(async (req, res) => {
    const nombre = texto(req.body.nombre, 'El nombre del evento', 60);
    try {
      await pool.query('INSERT INTO eventos (nombre, abrio) VALUES ($1, $2)', [nombre, req.u.nombre]);
    } catch (e) {
      if (e.code === '23505') throw new Fallo(409, 'Ya hay un evento abierto. Ciérralo antes de abrir otro.');
      throw e;
    }
    await auditar(req.u.nombre, 'Abrió evento', nombre);
    res.status(201).json({ ok: true });
  }));
  app.post('/api/eventos/cerrar', puede('eventos'), h(async (req, res) => {
    const r = await pool.query('UPDATE eventos SET fin = now(), cerro = $1 WHERE fin IS NULL RETURNING nombre', [req.u.nombre]);
    if (!r.rowCount) throw new Fallo(409, 'No hay ningún evento abierto.');
    await auditar(req.u.nombre, 'Cerró evento', r.rows[0].nombre);
    res.json({ ok: true });
  }));

  // ---------- turnos de caja ----------
  function fmtTurno(t) {
    return {
      id: Number(t.id), usuario: t.usuario, usuario_id: t.usuario_id,
      abierto: new Date(t.abierto).getTime(), cerrado: t.cerrado ? new Date(t.cerrado).getTime() : null,
      inicial: aUnidades(t.inicial),
      esperado: t.esperado == null ? null : aUnidades(t.esperado),
      declarado: t.declarado == null ? null : aUnidades(t.declarado),
      diferencia: t.declarado == null ? null : aUnidades(Number(t.declarado) - Number(t.esperado)),
    };
  }
  // Totales de un turno: efectivo esperado = inicial + recargas en efectivo − devoluciones.
  async function resumenTurno(c, t) {
    const { rows } = await c.query(
      `SELECT
         COALESCE(SUM(monto) FILTER (WHERE tipo='Recarga' AND ${ES_EFECTIVO}),0) AS efectivo,
         COALESCE(SUM(monto) FILTER (WHERE tipo='Recarga' AND NOT ${ES_EFECTIVO}),0) AS otros,
         COALESCE(-SUM(monto) FILTER (WHERE tipo='Devolución'),0) AS devoluciones,
         COUNT(*) FILTER (WHERE tipo='Recarga') AS n_recargas
       FROM movimientos WHERE turno_id = $1`, [t.id]);
    const r = rows[0];
    const esperado = Number(t.inicial) + Number(r.efectivo) - Number(r.devoluciones);
    return {
      ...fmtTurno(t),
      recargasEfectivo: aUnidades(r.efectivo), recargasOtros: aUnidades(r.otros),
      devoluciones: aUnidades(r.devoluciones), nRecargas: Number(r.n_recargas),
      esperadoActual: aUnidades(esperado), esperadoCent: esperado,
    };
  }
  async function turnoAbierto(c, usuarioId) {
    const { rows } = await c.query('SELECT * FROM turnos WHERE usuario_id = $1 AND cerrado IS NULL', [usuarioId]);
    return rows[0] || null;
  }
  // El perfil Caja necesita un turno abierto para mover efectivo.
  async function turnoRequerido(c, u) {
    const t = await turnoAbierto(c, u.id);
    if (!t && u.rol === 'caja') throw new Fallo(409, 'Abre tu turno de caja antes de recargar o devolver saldo.');
    return t;
  }

  app.post('/api/turno/abrir', puede('turno'), h(async (req, res) => {
    const ini = req.body.inicial === '' || req.body.inicial == null ? 0 : Number(req.body.inicial);
    if (!Number.isFinite(ini) || ini < 0) throw new Fallo(400, 'El efectivo inicial no es válido.');
    try {
      await pool.query('INSERT INTO turnos (usuario_id, usuario, inicial) VALUES ($1, $2, $3)', [req.u.id, req.u.nombre, Math.round(ini * 100)]);
    } catch (e) {
      if (e.code === '23505') throw new Fallo(409, 'Ya tienes un turno abierto.');
      throw e;
    }
    res.status(201).json({ ok: true });
  }));

  app.post('/api/turno/cerrar', puede('turno'), h(async (req, res) => {
    const dec = Number(req.body.declarado);
    if (req.body.declarado === '' || !Number.isFinite(dec) || dec < 0) throw new Fallo(400, 'Ingresa el efectivo contado.');
    const r = await tx(async (c) => {
      const t = await turnoAbierto(c, req.u.id);
      if (!t) throw new Fallo(409, 'No tienes un turno abierto.');
      const s = await resumenTurno(c, t);
      const upd = await c.query('UPDATE turnos SET cerrado = now(), esperado = $2, declarado = $3 WHERE id = $1 RETURNING *',
        [t.id, s.esperadoCent, Math.round(dec * 100)]);
      return { ...s, ...fmtTurno(upd.rows[0]) };
    });
    res.json(r);
  }));

  // ---------- anulaciones ----------
  app.post('/api/movimientos/:id/anular', puede('anular'), h(async (req, res) => {
    const id = Number(req.params.id);
    const motivo = texto(req.body.motivo, 'El motivo de la anulación', 120);
    const r = await tx(async (c) => {
      const { rows } = await c.query('SELECT * FROM movimientos WHERE id = $1 FOR UPDATE', [id]);
      const m = rows[0];
      if (!m) throw new Fallo(404, 'Movimiento no encontrado.');
      if (m.tipo !== 'Cobro') throw new Fallo(400, 'Solo se pueden anular cobros.');
      const ya = await c.query('SELECT 1 FROM movimientos WHERE anula = $1', [id]);
      if (ya.rowCount) throw new Fallo(409, 'Ese cobro ya fue anulado.');
      const man = await manillaPara(c, m.cod);
      if (man.est === 'Disponible') throw new Fallo(409, `La manilla #${m.cod} ya fue devuelta y liberada; resuelve la devolución en caja.`);
      // Si después del cobro el saldo se devolvió o se traspasó, la manilla puede ser de otra persona: no se le abona.
      const despues = await c.query("SELECT tipo FROM movimientos WHERE cod = $1 AND id > $2 AND tipo IN ('Devolución','Traspaso') LIMIT 1", [m.cod, id]);
      if (despues.rowCount) throw new Fallo(409, `Después de este cobro la manilla #${m.cod} tuvo una ${despues.rows[0].tipo.toLowerCase()}; no se puede anular desde aquí. Resuélvelo en caja.`);
      const monto = -Number(m.monto);
      const u = await c.query('UPDATE manillas SET saldo = saldo + $2 WHERE cod = $1 RETURNING saldo', [m.cod, monto]);
      await c.query("INSERT INTO movimientos (tipo,cod,monto,punto,op,anula,motivo) VALUES ('Anulación',$1,$2,$3,$4,$5,$6)",
        [m.cod, monto, m.punto, req.u.nombre, id, motivo]);
      // Lo vendido vuelve al stock (si el producto sigue existiendo y controla stock).
      for (const d of m.detalle || []) await c.query('UPDATE productos SET stock = stock + $2 WHERE id = $1 AND stock IS NOT NULL', [d.id, d.cant]);
      await auditar(req.u.nombre, 'Anuló un cobro', `Cobro N.º ${id} de ${aUnidades(monto)} · manilla #${m.cod} · ${m.punto} · motivo: ${motivo}`, c);
      return { cod: m.cod, devuelto: aUnidades(monto), saldo: aUnidades(u.rows[0].saldo) };
    });
    res.json(r);
  }));

  // ---------- configuración ----------
  const ETIQ = { puntos: 'punto de consumo', tipos: 'tipo de cliente', metodos: 'método de recarga' };
  for (const [ruta, tabla, campo] of [['puntos', 'puntos', 'El nombre del punto'], ['tipos', 'tipos', 'El tipo'], ['metodos', 'metodos', 'El método']]) {
    app.post(`/api/${ruta}`, puede('configurar'), h(async (req, res) => {
      const nombre = texto(req.body.nombre, campo, 40);
      const r = await pool.query(`INSERT INTO ${tabla} (nombre) VALUES ($1) ON CONFLICT DO NOTHING`, [nombre]);
      if (!r.rowCount) throw new Fallo(409, 'Ya existe.');
      await auditar(req.u.nombre, `Creó ${ETIQ[ruta]}`, nombre);
      res.status(201).json({ ok: true });
    }));
    app.put(`/api/${ruta}/:nombre`, puede('configurar'), h(async (req, res) => {
      const nuevo = texto(req.body.nombre, campo, 40);
      const viejo = req.params.nombre;
      if (nuevo === viejo) return res.json({ ok: true });
      try {
        await tx(async (c) => {
          const r = await c.query(`UPDATE ${tabla} SET nombre = $2 WHERE nombre = $1`, [viejo, nuevo]);
          if (!r.rowCount) throw new Fallo(404, 'No encontrado.');
          // Las manillas guardan el nombre del tipo: se actualizan para que conserven sus límites.
          if (tabla === 'tipos') await c.query('UPDATE manillas SET tipo = $2 WHERE tipo = $1', [viejo, nuevo]);
        });
      } catch (e) {
        if (e.code === '23505') throw new Fallo(409, 'Ya existe otro con ese nombre.');
        throw e;
      }
      await auditar(req.u.nombre, `Renombró ${ETIQ[ruta]}`, `${viejo} → ${nuevo}`);
      res.json({ ok: true });
    }));
    app.delete(`/api/${ruta}/:nombre`, puede('configurar'), h(async (req, res) => {
      const r = await pool.query(`DELETE FROM ${tabla} WHERE nombre = $1`, [req.params.nombre]);
      if (r.rowCount) await auditar(req.u.nombre, `Quitó ${ETIQ[ruta]}`, req.params.nombre);
      res.json({ ok: true });
    }));
  }

  // Reglas por tipo de cliente: tope de gasto diario y restricción de productos (p. ej. menores de edad).
  app.put('/api/tipos/:nombre/reglas', puede('configurar'), h(async (req, res) => {
    const tope = req.body.tope === '' || req.body.tope == null || Number(req.body.tope) === 0 ? 0 : aCentavos(req.body.tope);
    const restringido = !!req.body.restringido;
    const r = await pool.query('UPDATE tipos SET tope_diario = $2, restringido = $3 WHERE nombre = $1', [req.params.nombre, tope, restringido]);
    if (!r.rowCount) throw new Fallo(404, 'Tipo de cliente no encontrado.');
    await auditar(req.u.nombre, 'Cambió reglas de tipo de cliente', `${req.params.nombre} · tope diario: ${tope ? aUnidades(tope) : 'sin límite'} · ${restringido ? 'con' : 'sin'} restricción de productos`);
    res.json({ ok: true });
  }));

  app.post('/api/usuarios', puede('configurar'), h(async (req, res) => {
    const nombre = texto(req.body.nombre, 'El nombre', 40);
    const rol = req.body.rol;
    if (!ROLES.includes(rol)) throw new Fallo(400, 'Perfil no válido.');
    const err = A.validarClave(rol, req.body.clave);
    if (err) throw new Fallo(400, err);
    const id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await pool.query('INSERT INTO usuarios (id, nombre, rol, clave_hash) VALUES ($1, $2, $3, $4)', [id, nombre, rol, A.hashClave(String(req.body.clave))]);
    await auditar(req.u.nombre, 'Creó usuario', `${nombre} · ${rol}`);
    res.status(201).json({ id });
  }));
  // Editar nombre o perfil de un usuario. Si pasa de PIN a contraseña (o al revés), debe recibir una clave nueva.
  app.put('/api/usuarios/:id', puede('configurar'), h(async (req, res) => {
    const { rows } = await pool.query('SELECT * FROM usuarios WHERE id = $1', [req.params.id]);
    const u = rows[0];
    if (!u) throw new Fallo(404, 'Usuario no encontrado.');
    const nombre = req.body.nombre === undefined ? u.nombre : texto(req.body.nombre, 'El nombre', 40);
    const rol = req.body.rol === undefined ? u.rol : req.body.rol;
    if (!ROLES.includes(rol)) throw new Fallo(400, 'Perfil no válido.');
    if (u.id === 'u1' && rol !== 'admin') throw new Fallo(400, 'El administrador principal no puede cambiar de perfil.');
    const cambiaTipo = A.ROLES_PIN.includes(u.rol) !== A.ROLES_PIN.includes(rol);
    await pool.query(`UPDATE usuarios SET nombre = $2, rol = $3${cambiaTipo ? ', clave_hash = NULL' : ''} WHERE id = $1`, [u.id, nombre, rol]);
    if (rol !== u.rol) await pool.query('DELETE FROM sesiones WHERE usuario_id = $1', [u.id]);
    await auditar(req.u.nombre, 'Editó usuario', `${u.nombre} · ${u.rol} → ${nombre} · ${rol}${cambiaTipo ? ' (debe recibir clave nueva)' : ''}`);
    res.json({ ok: true, requiereClave: cambiaTipo });
  }));
  // Asignar o cambiar la contraseña / PIN de un usuario (también desbloquea).
  app.put('/api/usuarios/:id/clave', puede('configurar'), h(async (req, res) => {
    const { rows } = await pool.query('SELECT rol, nombre FROM usuarios WHERE id = $1', [req.params.id]);
    if (!rows[0]) throw new Fallo(404, 'Usuario no encontrado.');
    const err = A.validarClave(rows[0].rol, req.body.clave);
    if (err) throw new Fallo(400, err);
    await pool.query('UPDATE usuarios SET clave_hash = $2, intentos = 0, bloqueado_hasta = NULL WHERE id = $1', [req.params.id, A.hashClave(String(req.body.clave))]);
    // Cerrar sus otras sesiones abiertas.
    await pool.query('DELETE FROM sesiones WHERE usuario_id = $1', [req.params.id]);
    await auditar(req.u.nombre, 'Cambió clave de usuario', rows[0].nombre);
    res.json({ ok: true });
  }));
  app.delete('/api/usuarios/:id', puede('configurar'), h(async (req, res) => {
    if (req.params.id === 'u1') throw new Fallo(400, 'El administrador principal no se puede quitar.');
    const r = await pool.query('DELETE FROM usuarios WHERE id = $1 RETURNING nombre, rol', [req.params.id]);
    if (r.rows[0]) await auditar(req.u.nombre, 'Quitó usuario', `${r.rows[0].nombre} · ${r.rows[0].rol}`);
    res.json({ ok: true });
  }));

  app.put('/api/config', puede('configurar'), h(async (req, res) => {
    const b = req.body || {};
    if (b.moneda !== undefined) {
      const m = texto(b.moneda, 'La moneda', 5);
      await pool.query('UPDATE config SET moneda = $1 WHERE id = 1', [m]);
      await auditar(req.u.nombre, 'Cambió la moneda', m);
    }
    if (b.marca) {
      const m = b.marca;
      if (m.nombre !== undefined) await pool.query('UPDATE config SET marca_nombre = $1 WHERE id = 1', [texto(m.nombre, 'El nombre del negocio', 40)]);
      if (m.lema !== undefined) await pool.query('UPDATE config SET marca_lema = $1 WHERE id = 1', [String(m.lema ?? '').trim().slice(0, 80)]);
      if (m.color !== undefined) {
        if (!/^#[0-9a-fA-F]{6}$/.test(String(m.color))) throw new Fallo(400, 'El color no es válido.');
        await pool.query('UPDATE config SET marca_color = $1 WHERE id = 1', [m.color]);
      }
      if (m.logo !== undefined) {
        const l = m.logo === null || m.logo === '' ? null : String(m.logo);
        if (l && (!/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(l) || l.length > 300000)) throw new Fallo(400, 'El logo debe ser una imagen PNG, JPG, WEBP o SVG de hasta 200 KB.');
        await pool.query('UPDATE config SET marca_logo = $1 WHERE id = 1', [l]);
      }
      await auditar(req.u.nombre, 'Cambió la marca', Object.keys(m).filter((k) => k !== 'logo').map((k) => `${k}: ${m[k]}`).concat(m.logo !== undefined ? ['logo'] : []).join(' · '));
    }
    if (b.limCobro !== undefined) {
      const v = b.limCobro === '' || Number(b.limCobro) === 0 ? 0 : aCentavos(b.limCobro);
      await pool.query('UPDATE config SET lim_cobro = $1 WHERE id = 1', [v]);
      await auditar(req.u.nombre, 'Cambió el monto máximo por cobro', v ? String(aUnidades(v)) : 'sin límite');
    }
    if (b.pol) {
      for (const k of ['devolver', 'mantener', 'cerrar']) {
        if (typeof b.pol[k] === 'boolean') {
          await pool.query(`UPDATE config SET pol_${k} = $1 WHERE id = 1`, [b.pol[k]]);
          await auditar(req.u.nombre, 'Cambió la política de cierre', `${k}: ${b.pol[k] ? 'permitido' : 'no permitido'}`);
        }
      }
    }
    res.json({ ok: true });
  }));

  app.post('/api/reset', puede('configurar'), h(async (req, res) => {
    await tx(async (c) => {
      await c.query('TRUNCATE movimientos, eventos, manillas, productos, puntos, tipos, metodos, turnos RESTART IDENTITY');
      await c.query("DELETE FROM usuarios WHERE id NOT IN ('u1','u2','u3','u4','u5')");
      await c.query(`UPDATE config SET moneda='Bs', pol_devolver=TRUE, pol_mantener=TRUE, pol_cerrar=TRUE, lim_cobro=0,
        marca_nombre=DEFAULT, marca_lema=DEFAULT, marca_color=DEFAULT, marca_logo=NULL WHERE id = 1`);
      await auditar(req.u.nombre, 'Borró todos los datos', 'Manillas, movimientos, puntos, productos, tipos, métodos, turnos y marca', c);
    });
    res.json({ ok: true });
  }));

  // Registro de auditoría (más reciente primero).
  app.get('/api/auditoria', puede('reportes'), h(async (_req, res) => {
    const { rows } = await pool.query('SELECT id, t, usuario, accion, detalle FROM auditoria ORDER BY id DESC LIMIT 500');
    res.json(rows.map((a) => ({ ...a, id: Number(a.id), t: new Date(a.t).getTime() })));
  }));

  // Ficha de una manilla con su historial completo.
  app.get('/api/manillas/:cod', h(async (req, res) => {
    const u = await usuario(req);
    if (![...PERMISOS.manillas, ...PERMISOS.reportes].includes(u.rol)) throw new Fallo(403, 'Tu perfil no tiene permiso para esta acción.');
    const cod = normCod(req.params.cod);
    const m = await pool.query('SELECT cod, est, cli, tipo, saldo FROM manillas WHERE cod = $1', [cod]);
    if (!m.rows[0]) throw new Fallo(404, 'Esa manilla no está registrada.');
    const mv = await pool.query('SELECT id, t, tipo, monto, punto, op, met, motivo, anula, detalle FROM movimientos WHERE cod = $1 ORDER BY id DESC LIMIT 500', [cod]);
    res.json({
      ...m.rows[0], saldo: aUnidades(m.rows[0].saldo), clave: await claveDe(cod),
      movs: mv.rows.map((x) => ({ ...x, id: Number(x.id), anula: x.anula ? Number(x.anula) : null, t: new Date(x.t).getTime(), monto: aUnidades(x.monto) })),
    });
  }));

  // ---------- manillas ----------
  app.post('/api/manillas/registrar', puede('manillas'), h(async (req, res) => {
    const d = Math.floor(Number(req.body.desde)), n = Math.floor(Number(req.body.cantidad));
    if (!(d >= 1) || !(n >= 1) || n > 5000) throw new Fallo(400, 'Indica un código inicial y una cantidad entre 1 y 5.000.');
    const cods = Array.from({ length: n }, (_, i) => pad(d + i));
    const r = await pool.query('INSERT INTO manillas (cod) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING', [cods]);
    res.status(201).json({ creadas: r.rowCount, desde: cods[0], hasta: cods[cods.length - 1] });
  }));

  async function manillaPara(c, cod) {
    const { rows } = await c.query('SELECT * FROM manillas WHERE cod = $1 FOR UPDATE', [cod]);
    if (!rows[0]) throw new Fallo(404, 'Esa manilla no está registrada.');
    return rows[0];
  }

  app.post('/api/manillas/:cod/activar', puede('manillas'), h(async (req, res) => {
    const cod = normCod(req.params.cod);
    const cli = String(req.body.cli ?? '').trim().slice(0, 80);
    const tipo = String(req.body.tipo ?? '').trim().slice(0, 40);
    await tx(async (c) => {
      const m = await manillaPara(c, cod);
      if (m.est !== 'Disponible') throw new Fallo(409, `La manilla #${cod} está ${m.est.toLowerCase()}.`);
      await c.query("UPDATE manillas SET est='Activa', cli=$2, tipo=$3 WHERE cod=$1", [cod, cli, tipo]);
    });
    res.json({ cod });
  }));

  // ---------- chip NFC ----------
  // La app de cobro lee el número de serie del chip y lo traduce al código de la manilla.
  const normChip = (v) => {
    const s = String(v ?? '').toUpperCase().replace(/[^0-9A-F]/g, '');
    if (s.length < 8 || s.length > 20) throw new Fallo(400, 'Número de chip no válido.');
    return s;
  };
  app.get('/api/chip/:uid', h(async (req, res) => {
    const u = await usuario(req);
    if (![...PERMISOS.cobrar, ...PERMISOS.recargar, ...PERMISOS.manillas].includes(u.rol)) throw new Fallo(403, 'Tu perfil no tiene permiso para esta acción.');
    const { rows } = await pool.query('SELECT cod, est, saldo FROM manillas WHERE chip = $1', [normChip(req.params.uid)]);
    if (!rows[0]) throw new Fallo(404, 'Este chip no está vinculado a ninguna manilla. Vincúlalo en caja.');
    res.json({ cod: rows[0].cod, est: rows[0].est, saldo: aUnidades(rows[0].saldo) });
  }));
  app.post('/api/manillas/:cod/chip', puede('manillas'), h(async (req, res) => {
    const cod = normCod(req.params.cod), chip = normChip(req.body.uid);
    await tx(async (c) => {
      const m = await manillaPara(c, cod);
      const otra = await c.query('SELECT cod FROM manillas WHERE chip = $1 AND cod <> $2', [chip, cod]);
      if (otra.rowCount) throw new Fallo(409, `Ese chip ya está vinculado a la manilla #${otra.rows[0].cod}.`);
      if (m.chip && m.chip !== chip && !req.body.reemplazar) throw new Fallo(409, `La manilla #${cod} ya tiene otro chip vinculado.`);
      await c.query('UPDATE manillas SET chip = $2 WHERE cod = $1', [cod, chip]);
      await auditar(req.u.nombre, 'Vinculó un chip', `Manilla #${cod} · chip ${chip}`, c);
    });
    res.json({ cod, chip });
  }));

  app.post('/api/manillas/:cod/bloquear', puede('manillas'), h(async (req, res) => {
    const cod = normCod(req.params.cod);
    await tx(async (c) => {
      const m = await manillaPara(c, cod);
      if (m.est !== 'Activa') throw new Fallo(409, `Solo se puede bloquear una manilla activa.`);
      await c.query("UPDATE manillas SET est='Bloqueada' WHERE cod=$1", [cod]);
    });
    res.json({ cod });
  }));

  app.post('/api/manillas/:cod/liberar', puede('manillas'), h(async (req, res) => {
    const cod = normCod(req.params.cod);
    await tx(async (c) => {
      const m = await manillaPara(c, cod);
      if (m.est !== 'Cerrada') throw new Fallo(409, 'Solo se puede liberar una manilla cerrada.');
      if (Number(m.saldo) > 0) throw new Fallo(409, 'La manilla tiene saldo: devuélvelo antes de liberarla.');
      await c.query("UPDATE manillas SET est='Disponible', cli='', tipo='', saldo=0 WHERE cod=$1", [cod]);
    });
    res.json({ cod });
  }));

  app.post('/api/manillas/:cod/reponer', puede('manillas'), h(async (req, res) => {
    const vieja = normCod(req.params.cod), nueva = normCod(req.body.nueva);
    if (vieja === nueva) throw new Fallo(400, 'La nueva manilla debe ser otra.');
    const r = await tx(async (c) => {
      // Bloquear en orden fijo para evitar bloqueos cruzados.
      const [a, b] = [vieja, nueva].sort();
      const ma = await manillaPara(c, a), mb = await manillaPara(c, b);
      const o = a === vieja ? ma : mb, n = a === vieja ? mb : ma;
      if (o.est !== 'Bloqueada') throw new Fallo(409, 'Primero bloquea la manilla perdida.');
      if (n.est !== 'Disponible') throw new Fallo(409, 'La nueva manilla debe estar disponible.');
      const s = Number(o.saldo);
      await c.query("UPDATE manillas SET est='Activa', cli=$2, tipo=$3, saldo=$4 WHERE cod=$1", [nueva, o.cli, o.tipo, s]);
      await c.query("UPDATE manillas SET est='Cerrada', saldo=0 WHERE cod=$1", [vieja]);
      if (s > 0) {
        await c.query("INSERT INTO movimientos (tipo,cod,monto,punto,op) VALUES ('Traspaso',$1,$2,'Caja',$3),('Traspaso',$4,$5,'Caja',$3)", [vieja, -s, req.u.nombre, nueva, s]);
      }
      return { saldo: aUnidades(s) };
    });
    res.json({ nueva, ...r });
  }));

  // ---------- dinero ----------
  app.post('/api/recargas', puede('recargar'), h(async (req, res) => {
    const cod = normCod(req.body.cod), monto = aCentavos(req.body.monto);
    const metodo = texto(req.body.metodo, 'El método de recarga', 40);
    const idem = req.body.idem ? String(req.body.idem).slice(0, 80) : null;
    const r = await tx(async (c) => {
      // Reintento de una recarga ya registrada (doble clic o corte de conexión): no se vuelve a cargar.
      if (idem) {
        const prev = (await c.query("SELECT id, t, cod, monto, met FROM movimientos WHERE idem = $1 AND tipo = 'Recarga'", [idem])).rows[0];
        if (prev) {
          const s = Number((await c.query('SELECT saldo FROM manillas WHERE cod = $1', [prev.cod])).rows[0].saldo);
          return { repetido: true, id: Number(prev.id), t: new Date(prev.t).getTime(), monto: aUnidades(prev.monto), metodo: prev.met, antes: aUnidades(s - Number(prev.monto)), saldo: aUnidades(s) };
        }
      }
      const ok = await c.query('SELECT 1 FROM metodos WHERE nombre=$1', [metodo]);
      if (!ok.rowCount) throw new Fallo(400, 'Ese método de recarga no existe.');
      const turno = await turnoRequerido(c, req.u);
      const m = await manillaPara(c, cod);
      if (m.est !== 'Activa') throw new Fallo(409, `La manilla #${cod} no está activa (${m.est.toLowerCase()}).`);
      const u = await c.query('UPDATE manillas SET saldo = saldo + $2 WHERE cod=$1 RETURNING saldo', [cod, monto]);
      const ins = await c.query("INSERT INTO movimientos (tipo,cod,monto,punto,op,met,turno_id,idem) VALUES ('Recarga',$1,$2,'Caja',$3,$4,$5,$6) RETURNING id, t", [cod, monto, req.u.nombre, metodo, turno ? turno.id : null, idem]);
      return { id: Number(ins.rows[0].id), t: new Date(ins.rows[0].t).getTime(), monto: aUnidades(monto), metodo, antes: aUnidades(m.saldo), saldo: aUnidades(u.rows[0].saldo) };
    });
    res.status(201).json({ cod, ...r });
  }));

  app.post('/api/cobros', puede('cobrar'), h(async (req, res) => {
    const cod = normCod(req.body.cod);
    const punto = texto(req.body.punto, 'El punto de venta', 40);
    // Con productos, el servidor calcula el total con los precios guardados (no confía en el monto enviado).
    let monto, detalle = null, restringidos = [];
    if (Array.isArray(req.body.items) && req.body.items.length) {
      const pedidos = new Map();
      for (const it of req.body.items.slice(0, 50)) {
        const id = Number(it.id), cant = Math.floor(Number(it.cant));
        if (!id || !(cant >= 1) || cant > 999) throw new Fallo(400, 'Cantidad de producto no válida.');
        pedidos.set(id, (pedidos.get(id) || 0) + cant);
      }
      const { rows } = await pool.query('SELECT id, nombre, precio, restringido FROM productos WHERE punto = $1 AND id = ANY($2::bigint[])', [punto, [...pedidos.keys()]]);
      if (rows.length !== pedidos.size) throw new Fallo(400, 'Algún producto no existe en este punto de venta.');
      detalle = rows.map((p) => ({ id: Number(p.id), nombre: p.nombre, cant: pedidos.get(Number(p.id)), precio: aUnidades(p.precio) }));
      restringidos = rows.filter((p) => p.restringido).map((p) => p.nombre);
      monto = rows.reduce((a, p) => a + Number(p.precio) * pedidos.get(Number(p.id)), 0);
    } else {
      monto = aCentavos(req.body.monto);
    }
    const idem = req.body.idem ? String(req.body.idem).slice(0, 80) : null;
    const r = await tx(async (c) => {
      // Si este cobro ya se registró (reintento por corte de conexión), se devuelve el mismo resultado.
      if (idem) {
        const prev = await c.query('SELECT cod, monto FROM movimientos WHERE idem=$1', [idem]);
        if (prev.rows[0]) {
          const s = await c.query('SELECT saldo FROM manillas WHERE cod=$1', [prev.rows[0].cod]);
          const saldo = Number(s.rows[0].saldo);
          return { repetido: true, antes: aUnidades(saldo - Number(prev.rows[0].monto)), saldo: aUnidades(saldo) };
        }
      }
      const ok = await c.query('SELECT 1 FROM puntos WHERE nombre=$1', [punto]);
      if (!ok.rowCount) throw new Fallo(400, 'Ese punto de venta no existe.');
      const m = await manillaPara(c, cod);
      if (m.est !== 'Activa') throw new Fallo(409, `Manilla #${cod} ${m.est.toLowerCase()}.`);
      if (Number(m.saldo) < monto) throw new Fallo(409, `Saldo insuficiente. Saldo: ${aUnidades(m.saldo)}.`);
      // Límites configurables: monto máximo por cobro, productos restringidos y tope diario por tipo de cliente.
      const cfg = (await c.query('SELECT lim_cobro, zona FROM config WHERE id = 1')).rows[0];
      if (Number(cfg.lim_cobro) > 0 && monto > Number(cfg.lim_cobro)) throw new Fallo(409, `Supera el monto máximo por cobro (${aUnidades(cfg.lim_cobro)}).`);
      const tp = m.tipo ? (await c.query('SELECT tope_diario, restringido FROM tipos WHERE nombre = $1', [m.tipo])).rows[0] : null;
      if (tp && tp.restringido && restringidos.length) throw new Fallo(409, `Producto no permitido para clientes ${m.tipo}: ${restringidos.join(', ')}.`);
      // Con monto libre no se sabe qué se compra: si el punto vende productos restringidos, un cliente restringido debe pagar eligiendo productos.
      if (tp && tp.restringido && !detalle) {
        const hay = await c.query('SELECT 1 FROM productos WHERE punto = $1 AND restringido LIMIT 1', [punto]);
        if (hay.rowCount) throw new Fallo(409, `Este punto vende productos restringidos: a clientes ${m.tipo} se les cobra eligiendo los productos, no con monto libre.`);
      }
      if (tp && Number(tp.tope_diario) > 0) {
        const g = await c.query(`SELECT COALESCE(SUM(-monto),0) AS g FROM movimientos WHERE cod = $1 AND tipo IN ('Cobro','Anulación')
          AND t >= (date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2)`, [cod, cfg.zona]);
        const gastado = Number(g.rows[0].g), queda = Number(tp.tope_diario) - gastado;
        if (monto > queda) throw new Fallo(409, `Supera el tope diario de ${aUnidades(tp.tope_diario)} para clientes ${m.tipo}. Hoy le queda ${aUnidades(Math.max(0, queda))}.`);
      }
      // Stock: se bloquean los productos y se descuenta lo vendido (sin stock definido = sin control).
      if (detalle) {
        const st = await c.query('SELECT id, nombre, stock FROM productos WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [detalle.map((d) => d.id)]);
        const cant = (id) => detalle.find((d) => d.id === Number(id)).cant;
        const sin = st.rows.filter((p) => p.stock != null && p.stock < cant(p.id));
        if (sin.length) throw new Fallo(409, 'Sin stock suficiente: ' + sin.map((p) => `${p.nombre} (quedan ${p.stock})`).join(', ') + '.');
        for (const p of st.rows) if (p.stock != null) await c.query('UPDATE productos SET stock = stock - $2 WHERE id = $1', [p.id, cant(p.id)]);
      }
      const u = await c.query('UPDATE manillas SET saldo = saldo - $2 WHERE cod=$1 RETURNING saldo', [cod, monto]);
      const ins = await c.query("INSERT INTO movimientos (tipo,cod,monto,punto,op,idem,detalle) VALUES ('Cobro',$1,$2,$3,$4,$5,$6) RETURNING id, t", [cod, -monto, punto, req.u.nombre, idem, detalle ? JSON.stringify(detalle) : null]);
      return { id: Number(ins.rows[0].id), t: new Date(ins.rows[0].t).getTime(), monto: aUnidades(monto), detalle, antes: aUnidades(m.saldo), saldo: aUnidades(u.rows[0].saldo) };
    });
    res.status(201).json({ cod, ...r });
  }));

  app.post('/api/cierre/:cod', puede('cerrar'), h(async (req, res) => {
    const cod = normCod(req.params.cod), accion = req.body.accion;
    const r = await tx(async (c) => {
      const pol = (await c.query('SELECT * FROM config WHERE id=1')).rows[0];
      const m = await manillaPara(c, cod);
      if (m.est !== 'Activa') throw new Fallo(409, `La manilla #${cod} está ${m.est.toLowerCase()}.`);
      const s = Number(m.saldo);
      if (accion === 'devolver') {
        if (!pol.pol_devolver) throw new Fallo(403, 'La devolución de saldo está desactivada.');
        const turno = s > 0 ? await turnoRequerido(c, req.u) : null;
        if (s > 0) await c.query("INSERT INTO movimientos (tipo,cod,monto,punto,op,turno_id) VALUES ('Devolución',$1,$2,'Caja',$3,$4)", [cod, -s, req.u.nombre, turno ? turno.id : null]);
        await c.query("UPDATE manillas SET est='Disponible', cli='', tipo='', saldo=0 WHERE cod=$1", [cod]);
        return { mensaje: 'Saldo devuelto. La manilla quedó disponible.', devuelto: aUnidades(s) };
      }
      if (accion === 'mantener') {
        if (!pol.pol_mantener) throw new Fallo(403, 'Mantener saldo está desactivado.');
        return { mensaje: 'Saldo guardado para la próxima visita.' };
      }
      if (accion === 'cerrar') {
        if (!pol.pol_cerrar) throw new Fallo(403, 'Cerrar manillas está desactivado.');
        await c.query("UPDATE manillas SET est='Cerrada' WHERE cod=$1", [cod]);
        return { mensaje: `Manilla #${cod} cerrada.` + (s > 0 ? ` Conserva ${aUnidades(s)} de saldo.` : '') };
      }
      throw new Fallo(400, 'Acción no válida.');
    });
    res.json(r);
  }));

  // ---------- productos ----------
  // Stock: vacío = sin control; si no, un entero entre 0 y 1.000.000.
  function leerStock(x) {
    if (x === undefined || x === null || x === '') return null;
    const n = Number(x);
    if (!Number.isInteger(n) || n < 0 || n > 1000000) throw new Fallo(400, 'El stock debe ser un número entero (o vacío para no controlarlo).');
    return n;
  }
  app.post('/api/productos', puede('configurar'), h(async (req, res) => {
    const punto = texto(req.body.punto, 'El punto de venta', 40);
    const nombre = texto(req.body.nombre, 'El nombre del producto', 40);
    const precio = aCentavos(req.body.precio);
    const stock = leerStock(req.body.stock);
    const ok = await pool.query('SELECT 1 FROM puntos WHERE nombre = $1', [punto]);
    if (!ok.rowCount) throw new Fallo(400, 'Ese punto de venta no existe.');
    const r = await pool.query('INSERT INTO productos (punto, nombre, precio, restringido, stock) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [punto, nombre, precio, !!req.body.restringido, stock]);
    if (!r.rowCount) throw new Fallo(409, 'Ese producto ya existe en este punto.');
    await auditar(req.u.nombre, 'Creó producto', `${punto} · ${nombre} · ${aUnidades(precio)}`);
    res.status(201).json({ ok: true });
  }));
  app.put('/api/productos/:id', puede('configurar'), h(async (req, res) => {
    const id = Number(req.params.id) || 0;
    const { rows } = await pool.query('SELECT * FROM productos WHERE id = $1', [id]);
    const p = rows[0];
    if (!p) throw new Fallo(404, 'Producto no encontrado.');
    const nombre = req.body.nombre === undefined ? p.nombre : texto(req.body.nombre, 'El nombre del producto', 40);
    const precio = req.body.precio === undefined ? Number(p.precio) : aCentavos(req.body.precio);
    try {
      const restr = req.body.restringido === undefined ? p.restringido : !!req.body.restringido;
      const stock = req.body.stock === undefined ? p.stock : leerStock(req.body.stock);
      await pool.query('UPDATE productos SET nombre = $2, precio = $3, restringido = $4, stock = $5 WHERE id = $1', [id, nombre, precio, restr, stock]);
      if (stock !== p.stock) await auditar(req.u.nombre, 'Cambió stock', `${p.punto} · ${nombre}: ${p.stock ?? 'sin control'} → ${stock ?? 'sin control'}`);
    } catch (e) {
      if (e.code === '23505') throw new Fallo(409, 'Ya existe otro producto con ese nombre en este punto.');
      throw e;
    }
    await auditar(req.u.nombre, 'Editó producto', `${p.punto} · ${p.nombre} ${aUnidades(p.precio)} → ${nombre} ${aUnidades(precio)}`);
    res.json({ ok: true });
  }));
  app.delete('/api/productos/:id', puede('configurar'), h(async (req, res) => {
    const r = await pool.query('DELETE FROM productos WHERE id = $1 RETURNING punto, nombre', [Number(req.params.id) || 0]);
    if (r.rows[0]) await auditar(req.u.nombre, 'Quitó producto', `${r.rows[0].punto} · ${r.rows[0].nombre}`);
    res.json({ ok: true });
  }));

  // ---------- clave de consulta ----------
  // Cada manilla tiene una clave de 6 caracteres derivada de su código y del secreto del negocio.
  // Va impresa en la etiqueta (y dentro del QR): sin ella no se puede consultar el saldo de otra manilla.
  const LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let secretoCache = null;
  async function claveDe(cod) {
    if (!secretoCache) secretoCache = (await pool.query('SELECT secreto FROM config WHERE id = 1')).rows[0].secreto;
    const b = crypto.createHmac('sha256', secretoCache).update('consulta|' + cod).digest();
    let s = ''; for (let i = 0; i < 6; i++) s += LETRAS[b[i] % 32];
    return s;
  }
  app.get('/api/etiquetas', puede('manillas'), h(async (req, res) => {
    const d = Math.floor(Number(req.query.desde)), hh = Math.floor(Number(req.query.hasta));
    if (!(d >= 1) || !(hh >= d) || hh - d > 499) throw new Fallo(400, 'Rango no válido (máximo 500 etiquetas).');
    const L = [];
    for (let i = d; i <= hh; i++) { const cod = String(i).padStart(6, '0'); L.push({ cod, clave: await claveDe(cod) }); }
    res.json(L);
  }));

  // ---------- consulta pública de saldo ----------
  // Solo devuelve estado y saldo (sin nombre ni historial). Límite de consultas por IP.
  const consultas = new Map();
  app.get('/api/saldo/:cod', h(async (req, res) => {
    const ahora = Date.now(), ip = req.ip || 'x';
    const v = (consultas.get(ip) || []).filter((t) => ahora - t < 60000);
    if (v.length >= 20) throw new Fallo(429, 'Demasiadas consultas. Espera un minuto.');
    v.push(ahora); consultas.set(ip, v);
    if (consultas.size > 5000) consultas.clear();
    const cod = normCod(req.params.cod);
    const k = String(req.query.k || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const bien = await claveDe(cod);
    if (k.length !== 6 || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(bien))) throw new Fallo(404, 'Código o clave incorrectos. Revisa la etiqueta de tu manilla.');
    const { rows } = await pool.query('SELECT m.est, m.saldo, c.moneda FROM manillas m, config c WHERE m.cod = $1 AND c.id = 1', [cod]);
    if (!rows[0] || rows[0].est === 'Disponible') throw new Fallo(404, 'No encontramos una manilla activa con ese código.');
    // Últimos movimientos, sin nombre de cliente ni de operador.
    const mv = await pool.query(`SELECT t, tipo, monto, punto, detalle FROM movimientos WHERE cod = $1 AND tipo IN ('Recarga','Cobro','Anulación','Devolución')
      AND t >= COALESCE((SELECT MAX(t) FROM movimientos WHERE cod = $1 AND tipo = 'Devolución'), '-infinity') ORDER BY id DESC LIMIT 10`, [cod]);
    res.json({
      cod, estado: rows[0].est, saldo: aUnidades(rows[0].saldo), moneda: rows[0].moneda,
      movs: mv.rows.filter((m) => m.tipo !== 'Devolución').map((m) => ({ t: new Date(m.t).getTime(), tipo: m.tipo, monto: aUnidades(m.monto), punto: m.tipo === 'Recarga' ? null : m.punto,
        detalle: (m.detalle || []).map((d) => `${d.cant} × ${d.nombre}`).join(', ') || null })),
    });
  }));

  // ---------- cierre de jornada ----------
  // Resumen de un día (en la zona horaria del negocio) para imprimir o guardar en PDF.
  app.get('/api/jornada', puede('reportes'), h(async (req, res) => {
    const cfg = (await pool.query('SELECT * FROM config WHERE id = 1')).rows[0];
    let fecha = String(req.query.fecha || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      fecha = (await pool.query("SELECT to_char(now() AT TIME ZONE $1, 'YYYY-MM-DD') AS f", [cfg.zona])).rows[0].f;
    }
    const dia = (col) => `${col} >= ($1::date::timestamp AT TIME ZONE $2) AND ${col} < (($1::date + 1)::timestamp AT TIME ZONE $2)`;
    const mv = (await pool.query(`SELECT id, t, tipo, cod, monto, punto, op, met, anula, motivo, detalle FROM movimientos WHERE ${dia('t')} ORDER BY id`, [fecha, cfg.zona])).rows
      .map((m) => ({ ...m, id: Number(m.id), anula: m.anula ? Number(m.anula) : null, monto: Number(m.monto) }));
    const tu = (await pool.query(`SELECT * FROM turnos WHERE ${dia('abierto')} ORDER BY id`, [fecha, cfg.zona])).rows;
    const pend = (await pool.query("SELECT COALESCE(SUM(saldo),0) AS s, COUNT(*) FILTER (WHERE est='Activa') AS a FROM manillas")).rows[0];
    const anulados = new Set(mv.filter((m) => m.anula).map((m) => m.anula));
    const suma = (L) => L.reduce((a, m) => a + Math.abs(m.monto), 0);
    const agrupar = (L, k) => {
      const o = {};
      for (const m of L) { const x = (o[m[k] || '—'] ||= { n: 0, total: 0 }); x.n++; x.total += Math.abs(m.monto); }
      return Object.entries(o).map(([nombre, x]) => ({ nombre, n: x.n, total: aUnidades(x.total) })).sort((a, b) => b.total - a.total);
    };
    const de = (t) => mv.filter((m) => m.tipo === t);
    const cobros = de('Cobro').filter((m) => !anulados.has(m.id));
    const prod = {};
    for (const m of cobros) for (const d of m.detalle || []) { const x = (prod[d.nombre] ||= { n: 0, total: 0 }); x.n += d.cant; x.total += Math.round(d.precio * 100) * d.cant; }
    res.json({
      fecha, zona: cfg.zona, generado: Date.now(), marca: marcaDe(cfg), moneda: cfg.moneda,
      totales: {
        recargas: aUnidades(suma(de('Recarga'))), nRecargas: de('Recarga').length,
        cobros: aUnidades(suma(cobros)), nCobros: cobros.length,
        anulaciones: aUnidades(suma(de('Anulación'))), nAnulaciones: de('Anulación').length,
        devoluciones: aUnidades(suma(de('Devolución'))), nDevoluciones: de('Devolución').length,
        ticket: cobros.length ? aUnidades(Math.round(suma(cobros) / cobros.length)) : 0,
        manillasUsadas: new Set(mv.map((m) => m.cod)).size,
        saldoPendiente: aUnidades(pend.s), manillasActivas: Number(pend.a),
      },
      porPunto: agrupar(cobros, 'punto'),
      porMetodo: agrupar(de('Recarga'), 'met'),
      porCajero: agrupar(de('Recarga'), 'op'),
      porVendedor: agrupar(cobros, 'op'),
      productos: Object.entries(prod).map(([nombre, x]) => ({ nombre, n: x.n, total: aUnidades(x.total) })).sort((a, b) => b.total - a.total).slice(0, 15),
      anulaciones: de('Anulación').map((m) => ({ id: m.id, t: new Date(m.t).getTime(), cod: m.cod, punto: m.punto, op: m.op, monto: aUnidades(m.monto), motivo: m.motivo, anula: m.anula })),
      turnos: tu.map(fmtTurno),
    });
  }));

  // ---------- respaldo ----------
  // Descarga de todos los datos en un archivo JSON (sin claves ni sesiones).
  app.get('/api/respaldo', puede('configurar'), h(async (req, res) => {
    const q = async (sql) => (await pool.query(sql)).rows;
    const datos = {
      sistema: 'sistema-cashless', version: 1, generado: new Date().toISOString(), nota: 'Montos en centavos.',
      config: await q('SELECT * FROM config'),
      usuarios: await q('SELECT id, nombre, rol, creado FROM usuarios ORDER BY creado'),
      puntos: await q('SELECT * FROM puntos ORDER BY creado'),
      tipos: await q('SELECT * FROM tipos ORDER BY creado'),
      metodos: await q('SELECT * FROM metodos ORDER BY creado'),
      productos: await q('SELECT * FROM productos ORDER BY id'),
      manillas: await q('SELECT * FROM manillas ORDER BY cod'),
      movimientos: await q('SELECT * FROM movimientos ORDER BY id'),
      turnos: await q('SELECT * FROM turnos ORDER BY id'),
      eventos: await q('SELECT * FROM eventos ORDER BY id'),
      auditoria: await q('SELECT * FROM auditoria ORDER BY id'),
    };
    await auditar(req.u.nombre, 'Descargó un respaldo', `${datos.manillas.length} manillas, ${datos.movimientos.length} movimientos`);
    const f = new Date().toISOString().slice(0, 10);
    res.set('Content-Disposition', `attachment; filename="respaldo-cashless-${f}.json"`);
    res.type('application/json').send(JSON.stringify(datos, null, 1));
  }));

  // ---------- datos de demostración ----------
  // Cada rubro trae sus puntos, productos, tipos de cliente y métodos para presentar el sistema.
  // Productos: [nombre, precio, restringido]; tipos: [nombre, tope diario, con restricción].
  const RUBROS = {
    evento: {
      nombre: 'Festival / evento', marca: ['Festival Cashless', 'Paga con tu manilla en todo el evento', '#7c3aed'],
      puntos: { 'Barra principal': [['Cerveza', 25, 1], ['Gaseosa', 12], ['Agua', 8], ['Trago de la casa', 35, 1]],
        'Patio de comidas': [['Hamburguesa', 45], ['Salchipapa', 30], ['Empanada', 10], ['Porción de pizza', 22]],
        'Merchandising': [['Gorra', 60], ['Polera oficial', 90], ['Llavero', 15]] },
      tipos: [['General', 0, false], ['VIP', 0, false], ['Menor de edad', 150, true]],
      metodos: ['Efectivo', 'QR', 'Tarjeta'], recargas: [100, 150, 200, 300],
    },
    hotel: {
      nombre: 'Hotel / club / resort', marca: ['Resort Cashless', 'Todo tu consumo en una sola manilla', '#0e7490'],
      puntos: { 'Restaurante': [['Desayuno buffet', 70], ['Almuerzo ejecutivo', 85], ['Cena a la carta', 120]],
        'Bar de la piscina': [['Cóctel', 45, 1], ['Jugo natural', 20], ['Cerveza', 25, 1], ['Agua', 10]],
        'Spa': [['Masaje relajante', 250], ['Sauna', 80]], 'Tienda': [['Bloqueador solar', 65], ['Toalla', 90]] },
      tipos: [['Huésped', 0, false], ['Socio', 0, false], ['Niño', 100, true]],
      metodos: ['Efectivo', 'Tarjeta', 'Cargo a la habitación'], recargas: [300, 500, 800],
    },
    colegio: {
      nombre: 'Colegio / universidad', marca: ['Colegio Cashless', 'Recreo sin efectivo', '#16a34a'],
      puntos: { 'Cafetería': [['Sándwich', 12], ['Salteña', 8], ['Jugo', 6], ['Fruta', 4]],
        'Kiosco': [['Galletas', 5], ['Chocolate', 7, 1], ['Agua', 4]], 'Librería': [['Cuaderno', 15], ['Bolígrafo', 3], ['Fotocopia', 1]] },
      tipos: [['Estudiante', 0, false], ['Docente', 0, false], ['Estudiante primaria', 40, true]],
      metodos: ['Efectivo', 'QR', 'Transferencia'], recargas: [50, 100, 150],
    },
    parque: {
      nombre: 'Parque / centro recreativo', marca: ['Parque Cashless', 'Diversión sin billetera', '#ea580c'],
      puntos: { 'Juegos': [['Montaña rusa', 30], ['Carros chocones', 20], ['Rueda de la fortuna', 15]],
        'Comidas': [['Pipocas', 12], ['Hot dog', 18], ['Gaseosa', 10], ['Helado', 10]],
        'Souvenirs': [['Peluche', 55], ['Foto recuerdo', 25]] },
      tipos: [['Adulto', 0, false], ['Grupo escolar', 80, false], ['Niño', 120, false]],
      metodos: ['Efectivo', 'QR', 'Tarjeta'], recargas: [80, 120, 200],
    },
  };
  app.get('/api/demo/rubros', h(async (_req, res) => res.json(Object.entries(RUBROS).map(([id, r]) => ({ id, nombre: r.nombre })))));

  app.post('/api/demo', puede('configurar'), h(async (req, res) => {
    const id = Object.hasOwn(RUBROS, String(req.body?.rubro)) ? req.body.rubro : 'evento';
    const R = RUBROS[id];
    const r = await tx(async (c) => {
      const usado = await c.query('SELECT (SELECT COUNT(*) FROM manillas) + (SELECT COUNT(*) FROM movimientos) + (SELECT COUNT(*) FROM puntos) + (SELECT COUNT(*) FROM eventos) AS n');
      if (Number(usado.rows[0].n) > 0) throw new Fallo(409, 'Los datos de demostración solo se cargan en un sistema vacío. Usa "Borrar todos los datos" primero.');
      const prod = {};
      for (const [p, lista] of Object.entries(R.puntos)) {
        await c.query('INSERT INTO puntos (nombre) VALUES ($1)', [p]);
        prod[p] = [];
        for (const [n, pr, rest] of lista) {
          const x = await c.query('INSERT INTO productos (punto, nombre, precio, restringido) VALUES ($1,$2,$3,$4) RETURNING id', [p, n, pr * 100, !!rest]);
          prod[p].push({ id: Number(x.rows[0].id), nombre: n, precio: pr * 100, rest: !!rest });
        }
      }
      for (const m of R.metodos) await c.query('INSERT INTO metodos (nombre) VALUES ($1)', [m]);
      for (const [t, tope, rest] of R.tipos) await c.query('INSERT INTO tipos (nombre, tope_diario, restringido) VALUES ($1,$2,$3)', [t, tope * 100, rest]);
      // La marca de ejemplo solo se aplica si todavía no se personalizó.
      await c.query("UPDATE config SET marca_nombre=$1, marca_lema=$2, marca_color=$3 WHERE id=1 AND marca_nombre='Sistema Cashless' AND marca_logo IS NULL", R.marca);
      const cods = Array.from({ length: 60 }, (_, i) => pad(i + 1));
      await c.query('INSERT INTO manillas (cod) SELECT unnest($1::text[])', [cods]);
      const nombres = ['Ana Rojas', 'Luis Vargas', 'María Quispe', 'Jorge Flores', 'Sofía Mamani', 'Diego Choque', 'Valeria Rivero', 'Carlos Gutiérrez', 'Lucía Paz', 'Andrés Soliz',
        'Camila Torrez', 'Mateo Arce', 'Daniela Vaca', 'Sebastián Ríos', 'Paola Méndez', 'Rodrigo Salas'];
      // generador determinista para que la demo sea igual cada vez
      let seed = 7; const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
      const pick = (a) => a[Math.floor(rnd() * a.length)];
      const zona = (await c.query('SELECT zona FROM config WHERE id = 1')).rows[0].zona;
      const H = 3600000, ahora = Date.now();
      // Tres jornadas: anteayer y ayer (cerradas) y hoy (abierta). Nada queda en el futuro.
      const noches = [
        { ini: ahora - 50 * H, dur: 8 * H, cerrada: true, falta: 0 },
        { ini: ahora - 26 * H, dur: 8 * H, cerrada: true, falta: 2000 },
        { ini: ahora - 5 * H, dur: 5 * H - 10 * 60000, cerrada: false, falta: 0 },
      ];
      const ins = (cols, vals) => c.query(`INSERT INTO movimientos (${cols}) VALUES (${vals.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING id`, vals);
      const vendidos = {};
      let movs = 0, activas = 0, eventos = 0;
      for (const [k, N] of noches.entries()) {
        const dia = new Date(N.ini).toLocaleDateString('es-BO', { weekday: 'long', day: 'numeric', month: 'long', timeZone: zona });
        const fin = N.cerrada ? new Date(N.ini + N.dur) : null;
        const ev = (await c.query('INSERT INTO eventos (nombre, inicio, fin, abrio, cerro) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [`${R.nombre.split(' /')[0]} · ${dia.charAt(0).toUpperCase() + dia.slice(1)}`, new Date(N.ini), fin, 'Supervisor', fin ? 'Supervisor' : null])).rows[0].id;
        eventos++;
        const turno = (await c.query('INSERT INTO turnos (usuario_id, usuario, abierto, inicial) VALUES ($1,$2,$3,$4) RETURNING id', ['u3', 'Caja 1', new Date(N.ini - 15 * 60000), 50000])).rows[0].id;
        let efectivo = 0, devuelto = 0;
        const cobros = [];
        for (let j = 0; j < 12; j++) {
          const i = k * 12 + j, cod = cods[i];
          const [tipo, , rest] = i % 7 === 0 ? R.tipos[2] : i % 5 === 0 ? R.tipos[1] : R.tipos[0];
          await c.query("UPDATE manillas SET est='Activa', cli=$2, tipo=$3 WHERE cod=$1", [cod, i < nombres.length ? nombres[i] : '', tipo]);
          let t = N.ini + Math.floor(rnd() * N.dur * 0.6);
          let saldo = 0;
          const recargar = async () => {
            const carga = pick(R.recargas) * 100, met = pick([R.metodos[0], ...R.metodos]);
            saldo += carga; if (/efectivo/i.test(met)) efectivo += carga;
            await ins('t,tipo,cod,monto,punto,op,met,turno_id,evento_id', [new Date(t), 'Recarga', cod, carga, 'Caja', 'Caja 1', met, turno, ev]); movs++;
          };
          await recargar();
          const nCobros = 2 + Math.floor(rnd() * 4);
          for (let q = 0; q < nCobros; q++) {
            const p = pick(Object.keys(prod));
            const opciones = prod[p].filter((x) => !(rest && x.rest));
            const it = pick(opciones), cant = 1 + Math.floor(rnd() * 2), monto = it.precio * cant;
            const t2 = t + (8 + Math.floor(rnd() * 50)) * 60000;
            if (t2 > N.ini + N.dur) break;
            t = t2;
            if (monto > saldo) { if (q === 2) await recargar(); else continue; } // a veces vuelve a caja a recargar
            if (monto > saldo) continue;
            saldo -= monto;
            const id = (await ins('t,tipo,cod,monto,punto,op,detalle,evento_id', [new Date(t), 'Cobro', cod, -monto, p, 'Punto 1', JSON.stringify([{ id: it.id, nombre: it.nombre, cant, precio: it.precio / 100 }]), ev])).rows[0].id;
            cobros.push({ id, cod, monto, p, t, it, cant });
            vendidos[it.id] = (vendidos[it.id] || 0) + cant;
            movs++;
          }
          // En las noches cerradas, uno de cada cuatro devuelve su saldo y la manilla queda libre.
          if (N.cerrada && j % 4 === 3) {
            t += 20 * 60000;
            if (saldo > 0) { await ins('t,tipo,cod,monto,punto,op,turno_id,evento_id', [new Date(t), 'Devolución', cod, -saldo, 'Caja', 'Caja 1', turno, ev]); movs++; devuelto += saldo; }
            await c.query("UPDATE manillas SET est='Disponible', cli='', tipo='', saldo=0 WHERE cod=$1", [cod]);
            continue;
          }
          await c.query('UPDATE manillas SET saldo=$2 WHERE cod=$1', [cod, saldo]);
          activas++;
        }
        // Una anulación por noche (monto mal cobrado), con su saldo de vuelta.
        const a = cobros.find((x) => !(N.cerrada && cods.indexOf(x.cod) % 12 % 4 === 3));
        if (a) {
          await ins('t,tipo,cod,monto,punto,op,anula,motivo,evento_id', [new Date(a.t + 3 * 60000), 'Anulación', a.cod, a.monto, a.p, 'Supervisor', a.id, 'Producto cobrado dos veces', ev]); movs++;
          await c.query('UPDATE manillas SET saldo = saldo + $2 WHERE cod=$1', [a.cod, a.monto]);
          vendidos[a.it.id] -= a.cant;
        }
        // Cierre de turno: la segunda noche faltó efectivo para que se vea la diferencia.
        if (N.cerrada) {
          const esperado = 50000 + efectivo - devuelto;
          await c.query('UPDATE turnos SET cerrado=$2, esperado=$3, declarado=$4 WHERE id=$1', [turno, new Date(N.ini + N.dur + 20 * 60000), esperado, esperado - N.falta]);
        }
      }
      // Stock: casi todo con control; uno bajo, uno agotado y algunos sin control.
      const todos = Object.values(prod).flat();
      for (const [n, x] of todos.entries()) {
        const stock = n === 0 ? 3 : n === todos.length - 1 ? 0 : n % 4 === 2 ? null : 24 + Math.floor(rnd() * 60);
        await c.query('UPDATE productos SET stock=$2 WHERE id=$1', [x.id, stock]);
      }
      void vendidos;
      await auditar(req.u.nombre, 'Cargó datos de demostración', `${R.nombre}: ${cods.length} manillas, ${eventos} eventos, ${movs} movimientos`, c);
      return { rubro: R.nombre, manillas: cods.length, activas, movimientos: movs, puntos: Object.keys(R.puntos).length, eventos };
    });
    res.status(201).json(r);
  }));

  // ---------- pantalla ----------
  // La app (React) se compila en dist/; public/ guarda las páginas sueltas (saldo, etiquetas, jornada) y la PWA.
  const DIST = path.join(__dirname, 'dist');
  const hayApp = fs.existsSync(path.join(DIST, 'index.html'));
  if (hayApp) app.use(express.static(DIST, { index: false, setHeaders: (res, f) => { if (f.includes(path.sep + 'assets' + path.sep)) res.set('Cache-Control', 'public, max-age=31536000, immutable'); } }));
  app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], index: false }));
  // Cualquier otra dirección (p. ej. /cobro o /reportes) abre la app.
  app.get(/^\/(?!api\/).*/, (req, res, next) => {
    if (!hayApp) return next();
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(DIST, 'index.html'));
  });

  // ---------- errores ----------
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Ruta no encontrada.' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof Fallo) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Datos mal formados.' });
    if (err.code === '23514') return res.status(409).json({ error: 'Operación no válida para el saldo.' });
    console.error(err);
    res.status(500).json({ error: 'Error interno del servidor.' });
  });

  return app;
}

module.exports = { crearApp, PERMISOS };
