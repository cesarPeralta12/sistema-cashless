// API del sistema cashless.
// El servidor es la única fuente de verdad del saldo: cada operación de dinero
// corre en una transacción y valida estado y saldo en la base de datos.
// Todo trabaja por evento: cada evento tiene sus propias manillas, puntos, productos,
// tipos de cliente, métodos de recarga, turnos y movimientos.
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const A = require('./auth');
const XLSX = require('./xlsx');
const { claveChip, leerBloque, eventoDeBloque, masViejo } = require('./chip');

// Qué perfil puede hacer cada acción (la misma tabla que se ve en Configuración).
const PERMISOS = {
  ver_resumen:  ['admin', 'supervisor', 'contador'],
  manillas:     ['admin', 'caja', 'supervisor'],
  recargar:     ['admin', 'caja'],
  cobrar:       ['admin', 'punto'],
  cerrar:       ['admin', 'caja', 'supervisor'],
  reportes:     ['admin', 'supervisor', 'contador'],
  mis_ventas:   ['admin', 'supervisor', 'punto'],
  configurar:   ['admin'],
  anular:       ['admin', 'supervisor'],
  ajustar:      ['admin', 'supervisor'],
  turno:        ['admin', 'caja'],
  eventos:      ['admin', 'supervisor'],
};
// Una recarga cuenta como efectivo en el turno si su método contiene "efectivo".
const ES_EFECTIVO = "met ILIKE '%efectivo%'";
const ROLES = ['admin', 'supervisor', 'caja', 'punto', 'contador'];
// Perfiles que leen o graban manillas con la app.
const OPERA_CHIP = ['admin', 'caja', 'supervisor', 'punto'];
const VENCE = ['no', 'cortesia', 'todo'];
// Tipos de punto: qué se hace en cada uno (pedido de la reunión del 2/12).
const TIPOS_PUNTO = ['venta', 'recarga', 'devolucion', 'canje', 'control'];

class Fallo extends Error {
  constructor(status, mensaje, extra) { super(mensaje); this.status = status; this.extra = extra; }
}

const pad = (n) => String(n).padStart(6, '0');
function normCod(c) {
  c = String(c ?? '').trim().replace(/^#/, '');
  if (!c) throw new Fallo(400, 'Falta el código de la manilla.');
  if (c.length > 20) throw new Fallo(400, 'Código de manilla no válido.');
  return /^\d+$/.test(c) ? pad(Number(c)) : c;
}
function aCentavos(x) {
  const n = Number(x);
  if (!Number.isFinite(n) || n <= 0) throw new Fallo(400, 'Ingresa un monto mayor a 0.');
  const c = Math.round(n * 100);
  if (c > 100000000) throw new Fallo(400, 'El monto es demasiado alto.');
  return c;
}
// Monto opcional: vacío o 0 = sin valor.
const aCentavosOpc = (x) => (x === '' || x == null || Number(x) === 0 ? 0 : aCentavos(x));
const aUnidades = (c) => Number(c) / 100;
function texto(x, campo, max = 80) {
  const v = String(x ?? '').trim();
  if (!v) throw new Fallo(400, `Falta ${campo.charAt(0).toLowerCase() + campo.slice(1)}.`);
  if (v.length > max) throw new Fallo(400, `${campo} es demasiado largo.`);
  return v;
}
const opcional = (x, max) => String(x ?? '').trim().slice(0, max);

function crearApp(pool, opciones = {}) {
  const app = express();
  app.set('trust proxy', 1); // detrás del proxy de Coolify: detectar HTTPS para la cookie segura
  const jsonChico = express.json({ limit: '400kb', verify: (req, _res, buf) => { req.raw = buf; } });
  // Solo para subir un Excel: la web acepta archivos de hasta 10 MB (en base64 ocupan ~1,37 veces más).
  const jsonGrande = express.json({ limit: '15mb' });
  const CON_EXCEL = new Set(['/api/usuarios/importar', '/api/manillas/importar', '/api/entradas/importar', '/api/productos/importar']);
  app.use((req, res, next) => (CON_EXCEL.has(req.path) ? jsonGrande : jsonChico)(req, res, next));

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
    if (req.u) return req.u;
    const t = A.leerCookie(req, A.COOKIE);
    if (!t) throw new Fallo(401, 'Inicia sesión para continuar.');
    const { rows } = await pool.query(
      'SELECT u.id, u.nombre, u.rol, s.evento_id AS sel, s.token_hash FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id WHERE s.token_hash = $1 AND s.expira > now()',
      [A.hashToken(t)]);
    if (!rows[0]) throw new Fallo(401, 'Tu sesión expiró. Vuelve a iniciar sesión.');
    const { sel, token_hash, ...u } = rows[0];
    Object.defineProperty(u, 'sel', { value: sel ? Number(sel) : null, enumerable: false });
    Object.defineProperty(u, 'token', { value: token_hash, enumerable: false });
    req.u = u;
    return u;
  }

  // ---------- eventos: a cuáles entra cada usuario ----------
  // El administrador ve todos los eventos; los demás, solo los que tienen asignados.
  async function eventosDe(u, c = pool) {
    const q = u.rol === 'admin'
      ? await c.query('SELECT * FROM eventos ORDER BY (fin IS NULL) DESC, id DESC')
      : await c.query('SELECT e.* FROM eventos e JOIN usuarios_eventos ue ON ue.evento_id = e.id WHERE ue.usuario_id = $1 ORDER BY (e.fin IS NULL) DESC, e.id DESC', [u.id]);
    return q.rows;
  }
  // Evento con el que trabaja la sesión. Si no eligió y solo tiene un evento abierto, se usa ese.
  async function eventoOpcional(req) {
    const u = await usuario(req);
    if (req.ev !== undefined) return req.ev;
    const mios = await eventosDe(u);
    let ev = u.sel ? mios.find((e) => Number(e.id) === u.sel) : null;
    if (!ev) {
      const abiertos = mios.filter((e) => !e.fin);
      ev = abiertos.length === 1 ? abiertos[0] : null;
      const nuevo = ev ? Number(ev.id) : null;
      if (nuevo !== u.sel) await pool.query('UPDATE sesiones SET evento_id = $2 WHERE token_hash = $1', [u.token, nuevo]);
    }
    req.ev = ev || null;
    return req.ev;
  }
  async function eventoRequerido(req) {
    const ev = await eventoOpcional(req);
    if (!ev) throw new Fallo(409, 'Elige un evento para continuar.', { elegirEvento: true });
    return ev;
  }
  const evId = (req) => Number(req.ev.id);
  // Las operaciones de dinero solo se hacen en un evento abierto.
  function abierto(req) {
    if (req.ev.fin) throw new Fallo(409, `El evento «${req.ev.nombre}» está cerrado. No se pueden registrar operaciones.`);
  }

  // conEvento = false para acciones generales (usuarios, marca, lista de eventos).
  const puede = (accion, conEvento = true) => async (req, _res, next) => {
    try {
      const u = await usuario(req);
      if (!PERMISOS[accion].includes(u.rol)) throw new Fallo(403, 'Tu perfil no tiene permiso para esta acción.');
      if (conEvento) await eventoRequerido(req);
      next();
    } catch (e) { next(e); }
  };
  const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
  // Deja constancia de un cambio de configuración o de una acción sensible.
  async function auditar(quien, accion, detalle, c = pool, ev = null) {
    await c.query('INSERT INTO auditoria (usuario, accion, detalle, evento_id) VALUES ($1, $2, $3, $4)',
      [quien, accion, detalle == null ? null : String(detalle).slice(0, 300), ev == null ? null : Number(ev)]);
  }
  const aud = (req, accion, detalle, c = pool) => auditar(req.u.nombre, accion, detalle, c, req.ev ? req.ev.id : null);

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
    // El intento se cuenta ANTES de comprobar la clave: muchas peticiones a la vez no pueden probar más claves que el máximo.
    const n = (await pool.query('UPDATE usuarios SET intentos = intentos + 1 WHERE id = $1 AND (bloqueado_hasta IS NULL OR bloqueado_hasta <= now()) RETURNING intentos', [id])).rows[0];
    if (!n || n.intentos > A.MAX_INTENTOS) throw new Fallo(429, 'Demasiados intentos fallidos. Prueba de nuevo más tarde.');
    if (!A.verificarClave(clave, u.clave_hash)) {
      vi.push(ahoraL); intentosIp.set(ip, vi);
      if (intentosIp.size > 5000) intentosIp.clear();
      if (n.intentos >= A.MAX_INTENTOS) {
        await pool.query(`UPDATE usuarios SET intentos = 0, bloqueado_hasta = now() + interval '${A.MINUTOS_BLOQUEO} minutes' WHERE id = $1`, [id]);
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

  // Sesión: usuario, evento elegido y eventos a los que puede entrar (para el selector de la web y de la app).
  app.get('/api/sesion', h(async (req, res) => {
    const u = await usuario(req);
    const ev = await eventoOpcional(req);
    res.json({ usuario: u, evento: ev ? fmtEvento(ev) : null, eventos: (await eventosDe(u)).map(fmtEvento) });
  }));
  app.post('/api/sesion/evento', h(async (req, res) => {
    const u = await usuario(req);
    const id = Number(req.body.id);
    const ev = (await eventosDe(u)).find((e) => Number(e.id) === id);
    if (!ev) throw new Fallo(403, 'No tienes acceso a ese evento.');
    await pool.query('UPDATE sesiones SET evento_id = $2 WHERE token_hash = $1', [u.token, id]);
    res.json({ evento: fmtEvento(ev) });
  }));

  app.get('/api/estado', h(async (req, res) => {
    const yo = await usuario(req);
    // El perfil Punto de consumo solo recibe lo necesario para cobrar: sin clientes, saldos ni movimientos ajenos.
    const solo = yo.rol === 'punto';
    const c = (await pool.query('SELECT * FROM config WHERE id = 1')).rows[0];
    const ev = await eventoOpcional(req);
    const mios = (await eventosDe(yo)).map(fmtEvento);
    const us = await pool.query(`SELECT u.id, u.nombre, u.rol, u.doc, u.tel, u.equipo, (u.clave_hash IS NOT NULL) AS activo, (u.bloqueado_hasta > now()) AS bloqueado,
        COALESCE(array_agg(ue.evento_id) FILTER (WHERE ue.evento_id IS NOT NULL), '{}') AS eventos
      FROM usuarios u LEFT JOIN usuarios_eventos ue ON ue.usuario_id = u.id GROUP BY u.id ORDER BY u.creado, u.id`);
    const usuarios = (solo ? us.rows.filter((u) => u.id === yo.id) : us.rows).map((u) => ({ ...u, eventos: u.eventos.map(Number) }));
    const base = { marca: marcaDe(c), eventos: mios, usuarios };
    if (!ev) return res.json({ ...base, evento: null, moneda: c.moneda });
    const E = Number(ev.id);
    const [pt, tp, mt, ma, mv, pr, tu, mio] = await Promise.all([
      pool.query(`SELECT p.nombre, p.tipo, p.ubicacion, p.abierto,
          COALESCE(array_agg(pu.usuario_id) FILTER (WHERE pu.usuario_id IS NOT NULL), '{}') AS operadores
        FROM puntos p LEFT JOIN puntos_usuarios pu ON pu.evento_id = p.evento_id AND pu.punto = p.nombre
        WHERE p.evento_id = $1 GROUP BY p.evento_id, p.nombre ORDER BY p.creado`, [E]),
      pool.query('SELECT nombre, tope_diario, restringido, credito, ipass_id, ipass_activo, puertas, ingresos, dias FROM tipos WHERE evento_id = $1 ORDER BY creado', [E]),
      pool.query('SELECT nombre FROM metodos WHERE evento_id = $1 ORDER BY creado', [E]),
      solo ? { rows: [] } : pool.query('SELECT cod, est, cli, doc, tel, tipo, saldo, cortesia, chip, entrada, lote FROM manillas WHERE evento_id = $1 ORDER BY cod', [E]),
      pool.query(`SELECT id, t, tipo, cod, monto, cort, punto, op, met, anula, motivo, turno_id, detalle FROM movimientos
        WHERE evento_id = $1 ${solo ? 'AND op = $2' : ''} ORDER BY id DESC LIMIT ${solo ? 50 : 2000}`, solo ? [E, yo.nombre] : [E]),
      pool.query('SELECT id, punto, nombre, precio, restringido, stock, stock_min FROM productos WHERE evento_id = $1 ORDER BY punto, creado, id', [E]),
      solo ? { rows: [] } : pool.query('SELECT * FROM turnos WHERE evento_id = $1 ORDER BY id DESC LIMIT 100', [E]),
      pool.query('SELECT * FROM turnos WHERE usuario_id = $1 AND cerrado IS NULL', [yo.id]),
    ]);
    const manillas = {};
    for (const m of ma.rows) manillas[m.cod] = { ...m, saldo: aUnidades(m.saldo), cortesia: aUnidades(m.cortesia) };
    res.json({
      ...base,
      evento: fmtEvento(ev),
      moneda: ev.moneda,
      // Clave para firmar el saldo que se graba en el chip (modo sin internet de la app). Derivada del secreto del evento.
      // Solo la reciben los perfiles que usan manillas.
      chipClave: OPERA_CHIP.includes(yo.rol) ? claveChip(ev.secreto).toString('hex') : undefined,
      // Hora del servidor y diferencia de la zona del negocio (minutos): la app no depende del reloj de cada celular.
      ahora: Math.floor(Date.now() / 1000),
      zonaMin: Number((await pool.query("SELECT extract(epoch from ((now() AT TIME ZONE $1) - (now() AT TIME ZONE 'UTC'))) / 60 AS m", [c.zona])).rows[0].m),
      sinRed: { cobro: aUnidades(ev.off_cobro), total: aUnidades(ev.off_total), horas: ev.off_horas },
      soloManilla: ev.solo_manilla,
      incidencias: PERMISOS.reportes.includes(yo.rol) ? (await pool.query('SELECT count(*)::int AS n FROM incidencias WHERE evento_id = $1 AND revisado_t IS NULL', [E])).rows[0].n : 0,
      limCobro: aUnidades(ev.lim_cobro),
      puertas: (await pool.query('SELECT nombre FROM puertas WHERE evento_id = $1 ORDER BY creado', [E])).rows.map((r) => r.nombre),
      entradas: solo ? null : (await pool.query(`SELECT count(*)::int AS total, count(m.cod)::int AS canjeadas FROM entradas e
        LEFT JOIN manillas m ON m.evento_id = e.evento_id AND m.entrada = e.codigo WHERE e.evento_id = $1`, [E])).rows[0],
      tiposInfo: tp.rows.map((r) => ({ nombre: r.nombre, tope: aUnidades(r.tope_diario), restringido: r.restringido, credito: aUnidades(r.credito), puertas: r.puertas, ingresos: r.ingresos, dias: r.dias,
        ipass: r.ipass_id ? { activo: r.ipass_activo !== false } : null })),
      pol: { devolver: ev.pol_devolver, mantener: ev.pol_mantener, cerrar: ev.pol_cerrar },
      puntos: pt.rows.map((r) => r.nombre),
      puntosInfo: pt.rows,
      tipos: tp.rows.map((r) => r.nombre),
      metodos: mt.rows.map((r) => r.nombre),
      manillas,
      // Manillas dadas de baja en el panel (hora en segundos): sin internet, la app rechaza chips grabados antes de esa hora.
      bajas: Object.fromEntries((await pool.query('SELECT cod, extract(epoch from baja_t)::bigint AS t FROM manillas WHERE evento_id = $1 AND baja_t IS NOT NULL', [E])).rows.map((r) => [r.cod, Number(r.t)])),
      // Contador más alto visto en cada chip: un chip con un contador menor es una copia vieja.
      conts: Object.fromEntries((await pool.query('SELECT cod, chip_cont FROM manillas WHERE evento_id = $1 AND chip_cont > 0', [E])).rows.map((r) => [r.cod, r.chip_cont])),
      movs: mv.rows.reverse().map(fmtMov),
      productos: pr.rows.map((p) => ({ id: Number(p.id), punto: p.punto, nombre: p.nombre, precio: aUnidades(p.precio), restringido: p.restringido, stock: p.stock, stockMin: p.stock_min })),
      // Alertas de stock: agotado, o en o por debajo del mínimo definido.
      alertasStock: pr.rows.filter((p) => p.stock != null && (p.stock === 0 || (p.stock_min != null && p.stock <= p.stock_min)))
        .map((p) => ({ id: Number(p.id), punto: p.punto, nombre: p.nombre, stock: p.stock, stockMin: p.stock_min })),
      resumen: solo ? null : await resumenGeneral(c.zona, E),
      turnos: tu.rows.map(fmtTurno),
      miTurno: mio.rows[0] ? await resumenTurno(pool, mio.rows[0]) : null,
    });
  }));
  const fmtMov = (m) => ({ ...m, id: Number(m.id), anula: m.anula ? Number(m.anula) : null, turno_id: m.turno_id ? Number(m.turno_id) : null,
    t: new Date(m.t).getTime(), monto: aUnidades(m.monto), cort: aUnidades(m.cort || 0) });

  // Totales sobre TODOS los movimientos del evento (la pantalla solo recibe los últimos 2.000).
  // Ventas netas = cobros − anulaciones. Las estadísticas excluyen los cobros anulados.
  async function resumenGeneral(zona, E) {
    const tot = (await pool.query(`SELECT
        COALESCE(SUM(monto) FILTER (WHERE tipo='Recarga'),0) AS rec,
        COALESCE(-SUM(monto) FILTER (WHERE tipo IN ('Cobro','Anulación')),0) AS cob,
        COALESCE(-SUM(monto) FILTER (WHERE tipo='Devolución'),0) AS dev,
        COALESCE(SUM(monto) FILTER (WHERE tipo='Ajuste'),0) AS aju,
        COALESCE(SUM(monto) FILTER (WHERE tipo='Crédito'),0) AS cre,
        COALESCE(-SUM(monto) FILTER (WHERE tipo='Vencimiento'),0) AS ven,
        COUNT(*) AS n,
        (SELECT COALESCE(SUM(saldo),0) FROM manillas WHERE evento_id = $1) AS saldo,
        (SELECT COALESCE(SUM(cortesia),0) FROM manillas WHERE evento_id = $1) AS cortesia
      FROM movimientos WHERE evento_id = $1`, [E])).rows[0];
    const pp = (await pool.query(`SELECT punto, -SUM(monto) AS total FROM movimientos WHERE evento_id = $1 AND tipo IN ('Cobro','Anulación') GROUP BY punto HAVING SUM(monto) <> 0 ORDER BY 2 DESC`, [E])).rows;
    const validos = `m.evento_id = $1 AND m.tipo='Cobro' AND NOT EXISTS (SELECT 1 FROM movimientos a WHERE a.anula = m.id)`;
    const hr = (await pool.query(`SELECT EXTRACT(HOUR FROM t AT TIME ZONE $2)::int AS h, -SUM(monto) AS total, COUNT(*) AS n
      FROM movimientos m WHERE ${validos} AND t >= now() - interval '24 hours' GROUP BY 1`, [E, zona])).rows;
    const top = (await pool.query(`SELECT d->>'nombre' AS nombre, SUM((d->>'cant')::int) AS n, SUM((d->>'cant')::int * (d->>'precio')::numeric) AS total
      FROM movimientos m, jsonb_array_elements(m.detalle) d WHERE ${validos} AND m.detalle IS NOT NULL GROUP BY 1 ORDER BY 3 DESC LIMIT 5`, [E])).rows;
    const dist = async (col) => (await pool.query(`SELECT DISTINCT ${col} AS v FROM movimientos WHERE evento_id = $1 ORDER BY 1`, [E])).rows.map((x) => x.v);
    const horas = Array(24).fill(0);
    for (const x of hr) horas[x.h] = aUnidades(x.total);
    return {
      rec: aUnidades(tot.rec), cob: aUnidades(tot.cob), dev: aUnidades(tot.dev), aju: aUnidades(tot.aju), cre: aUnidades(tot.cre), ven: aUnidades(tot.ven),
      saldo: aUnidades(tot.saldo), cortesia: aUnidades(tot.cortesia), n: Number(tot.n),
      porPunto: pp.map((x) => ({ punto: x.punto, total: aUnidades(x.total) })),
      horas, nCobros24: hr.reduce((a, x) => a + Number(x.n), 0), total24: aUnidades(hr.reduce((a, x) => a + Number(x.total), 0)),
      top: top.map((x) => ({ nombre: x.nombre, n: Number(x.n), total: Number(x.total) })),
      ops: await dist('op'), puntosMov: await dist('punto'),
    };
  }

  // Reportes: el filtrado y las sumas se hacen en el servidor sobre todos los movimientos del evento.
  app.get('/api/movimientos', puede('reportes'), h(async (req, res) => {
    const zona = (await pool.query('SELECT zona FROM config WHERE id = 1')).rows[0].zona;
    const p = [evId(req)], cond = ['m.evento_id = $1'];
    const f = String(req.query.fecha || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(f)) { p.push(f, zona); cond.push(`m.t >= ($2::date::timestamp AT TIME ZONE $3) AND m.t < (($2::date + 1)::timestamp AT TIME ZONE $3)`); }
    for (const k of ['punto', 'op', 'tipo']) if (req.query[k]) { p.push(String(req.query[k])); cond.push(`m.${k} = $${p.length}`); }
    if (req.query.cod) { p.push(normCod(req.query.cod)); cond.push(`m.cod = $${p.length}`); }
    const where = 'WHERE ' + cond.join(' AND ');
    const sum = (await pool.query(`SELECT tipo, COUNT(*) AS n, SUM(ABS(monto)) AS total FROM movimientos m ${where} GROUP BY tipo`, p)).rows;
    const L = (await pool.query(`SELECT m.id, m.t, m.tipo, m.cod, m.monto, m.cort, m.punto, m.op, m.met, m.motivo, m.anula,
        EXISTS (SELECT 1 FROM movimientos a WHERE a.anula = m.id) AS anulado
      FROM movimientos m ${where} ORDER BY m.id DESC LIMIT 3000`, p)).rows;
    const sumas = {};
    for (const x of sum) sumas[x.tipo] = { n: Number(x.n), total: aUnidades(x.total) };
    res.json({ total: sum.reduce((a, x) => a + Number(x.n), 0), sumas, movs: L.map(fmtMov) });
  }));

  // Registro de ventas en vivo para el Punto de consumo: solo sus cobros, filtrados a los puntos que tiene asignados.
  app.get('/api/mis-ventas', puede('mis_ventas'), h(async (req, res) => {
    const E = evId(req);
    const p = [E], cond = ['m.evento_id = $1', "m.tipo = 'Cobro'"];
    if (req.u.rol === 'punto') {
      const mios = (await pool.query('SELECT punto FROM puntos_usuarios WHERE evento_id = $1 AND usuario_id = $2', [E, req.u.id])).rows.map((x) => x.punto);
      if (!mios.length) { res.json({ movs: [], n: 0, totalVendido: 0, puntos: [] }); return; }
      p.push(mios); cond.push(`m.punto = ANY($${p.length})`);
    } else if (req.query.punto) {
      p.push(String(req.query.punto)); cond.push(`m.punto = $${p.length}`);
    }
    const where = 'WHERE ' + cond.join(' AND ');
    const sinAnular = `${where} AND NOT EXISTS (SELECT 1 FROM movimientos a WHERE a.anula = m.id)`;
    const [L, tot, pts] = await Promise.all([
      pool.query(`SELECT m.id, m.t, m.tipo, m.cod, m.monto, m.cort, m.punto, m.op, m.met, m.anula, m.motivo, m.turno_id, m.detalle,
          EXISTS (SELECT 1 FROM movimientos a WHERE a.anula = m.id) AS anulado
        FROM movimientos m ${where} ORDER BY m.id DESC LIMIT 200`, p),
      pool.query(`SELECT COALESCE(-SUM(monto),0) AS vendido, COUNT(*) AS n FROM movimientos m ${sinAnular}`, p),
      pool.query(`SELECT m.punto, COALESCE(-SUM(monto),0) AS vendido, COUNT(*) AS n FROM movimientos m ${sinAnular} GROUP BY m.punto ORDER BY 2 DESC`, p),
    ]);
    res.json({
      ahora: Date.now(),
      movs: L.rows.map((m) => ({ ...fmtMov(m), anulado: m.anulado })),
      n: Number(tot.rows[0].n), totalVendido: aUnidades(tot.rows[0].vendido),
      puntos: pts.rows.map((x) => ({ punto: x.punto, vendido: aUnidades(x.vendido), n: Number(x.n) })),
    });
  }));

  // ---------- monitor en vivo ----------
  // Totales del evento, actividad por punto, operador y hora, y los últimos movimientos.
  app.get('/api/monitor', puede('reportes'), h(async (req, res) => {
    const E = evId(req);
    const zona = (await pool.query('SELECT zona FROM config WHERE id = 1')).rows[0].zona;
    const [tot, pts, ops, hrs, ult, ritmo] = await Promise.all([
      pool.query(`SELECT
          COALESCE(SUM(monto) FILTER (WHERE tipo='Recarga'),0) AS rec, COUNT(*) FILTER (WHERE tipo='Recarga') AS n_rec,
          COALESCE(-SUM(monto) FILTER (WHERE tipo IN ('Cobro','Anulación')),0) AS ventas, COUNT(*) FILTER (WHERE tipo='Cobro') AS n_cob,
          COALESCE(-SUM(monto) FILTER (WHERE tipo='Devolución'),0) AS dev,
          (SELECT COALESCE(SUM(saldo),0) FROM manillas WHERE evento_id = $1) AS saldo,
          (SELECT COUNT(*) FROM manillas WHERE evento_id = $1 AND est = 'Activa') AS activas
        FROM movimientos WHERE evento_id = $1`, [E]),
      pool.query(`SELECT punto, COALESCE(-SUM(monto) FILTER (WHERE tipo IN ('Cobro','Anulación')),0) AS ventas, COUNT(*) FILTER (WHERE tipo='Cobro') AS n,
          COALESCE(SUM(monto) FILTER (WHERE tipo='Recarga'),0) AS rec, MAX(t) AS ultimo
        FROM movimientos WHERE evento_id = $1 GROUP BY punto ORDER BY 2 DESC, 4 DESC`, [E]),
      pool.query(`SELECT op, COALESCE(-SUM(monto) FILTER (WHERE tipo IN ('Cobro','Anulación')),0) AS ventas, COALESCE(SUM(monto) FILTER (WHERE tipo='Recarga'),0) AS rec,
          COUNT(*) AS n, MAX(t) AS ultimo FROM movimientos WHERE evento_id = $1 GROUP BY op ORDER BY MAX(t) DESC LIMIT 50`, [E]),
      pool.query(`SELECT to_char(date_trunc('hour', t AT TIME ZONE $2), 'YYYY-MM-DD"T"HH24') AS h,
          COALESCE(SUM(monto) FILTER (WHERE tipo='Recarga'),0) AS rec, COALESCE(-SUM(monto) FILTER (WHERE tipo IN ('Cobro','Anulación')),0) AS ventas
        FROM movimientos WHERE evento_id = $1 AND t > now() - interval '24 hours' GROUP BY 1 ORDER BY 1`, [E, zona]),
      pool.query('SELECT id, t, tipo, cod, monto, cort, punto, op, met, anula, motivo, turno_id, detalle FROM movimientos WHERE evento_id = $1 ORDER BY id DESC LIMIT 25', [E]),
      pool.query(`SELECT COALESCE(-SUM(monto) FILTER (WHERE tipo IN ('Cobro','Anulación')),0) AS ventas, COUNT(*) FILTER (WHERE tipo='Cobro') AS n
        FROM movimientos WHERE evento_id = $1 AND t > now() - interval '15 minutes'`, [E]),
    ]);
    const t = tot.rows[0], ms = (d) => (d ? new Date(d).getTime() : null);
    res.json({
      ahora: Date.now(),
      total: { rec: aUnidades(t.rec), nRec: Number(t.n_rec), ventas: aUnidades(t.ventas), nCob: Number(t.n_cob), dev: aUnidades(t.dev), saldo: aUnidades(t.saldo), activas: Number(t.activas) },
      ritmo: { ventas: aUnidades(ritmo.rows[0].ventas), n: Number(ritmo.rows[0].n) },
      puntos: pts.rows.map((x) => ({ punto: x.punto, ventas: aUnidades(x.ventas), n: Number(x.n), rec: aUnidades(x.rec), ultimo: ms(x.ultimo) })),
      operadores: ops.rows.map((x) => ({ op: x.op, ventas: aUnidades(x.ventas), rec: aUnidades(x.rec), n: Number(x.n), ultimo: ms(x.ultimo) })),
      horas: hrs.rows.map((x) => ({ h: x.h, rec: aUnidades(x.rec), ventas: aUnidades(x.ventas) })),
      ultimos: ult.rows.map(fmtMov),
    });
  }));

  // ---------- conciliación ----------
  // Manilla por manilla: la suma de sus movimientos debe dar su saldo (y la del crédito incluido, su cortesía).
  async function conciliar(E) {
    const { rows } = await pool.query(`SELECT m.cod, m.est, m.cli, m.saldo, m.cortesia,
        COALESCE(x.suma, 0) AS suma, COALESCE(x.cort, 0) AS cort, COALESCE(x.n, 0) AS n
      FROM manillas m LEFT JOIN (SELECT cod, SUM(monto) AS suma, SUM(cort) AS cort, COUNT(*) AS n FROM movimientos WHERE evento_id = $1 GROUP BY cod) x ON x.cod = m.cod
      WHERE m.evento_id = $1 ORDER BY m.cod`, [E]);
    const mal = rows.filter((r) => Number(r.suma) !== Number(r.saldo) || Number(r.cort) !== Number(r.cortesia));
    const huerf = (await pool.query('SELECT DISTINCT cod FROM movimientos v WHERE evento_id = $1 AND NOT EXISTS (SELECT 1 FROM manillas m WHERE m.evento_id = v.evento_id AND m.cod = v.cod)', [E])).rows.map((r) => r.cod);
    const tot = rows.reduce((a, r) => ({ saldo: a.saldo + Number(r.saldo), suma: a.suma + Number(r.suma) }), { saldo: 0, suma: 0 });
    return {
      revisadas: rows.length, conMovimientos: rows.filter((r) => Number(r.n) > 0).length, ok: !mal.length && !huerf.length,
      saldoTotal: aUnidades(tot.saldo), sumaMovimientos: aUnidades(tot.suma),
      diferencias: mal.map((r) => ({ cod: r.cod, est: r.est, cli: r.cli, saldo: aUnidades(r.saldo), suma: aUnidades(r.suma), dif: aUnidades(Number(r.saldo) - Number(r.suma)),
        cortesia: aUnidades(r.cortesia), sumaCort: aUnidades(r.cort), n: Number(r.n) })),
      sinManilla: huerf,
    };
  }
  app.get('/api/conciliacion', puede('reportes'), h(async (req, res) => res.json(await conciliar(evId(req)))));

  // ---------- reporte en Excel (.xlsx) ----------
  app.get('/api/reporte.xlsx', puede('reportes'), h(async (req, res) => {
    const E = evId(req), ev = req.ev;
    const zona = (await pool.query('SELECT zona FROM config WHERE id = 1')).rows[0].zona;
    const p = [E, zona], cond = ['evento_id = $1', '$2::text IS NOT NULL'];
    const f = String(req.query.fecha || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(f)) { p.push(f); cond.push(`t >= ($3::date::timestamp AT TIME ZONE $2) AND t < (($3::date + 1)::timestamp AT TIME ZONE $2)`); }
    const W = 'WHERE ' + cond.join(' AND ');
    const q = async (sql) => (await pool.query(sql, p)).rows;
    const u = (c) => aUnidades(c);
    const movs = await q(`SELECT id, to_char(t AT TIME ZONE $2, 'YYYY-MM-DD') AS fecha, to_char(t AT TIME ZONE $2, 'HH24:MI:SS') AS hora, tipo, cod, monto, cort, punto, op, met, motivo, anula, detalle
      FROM movimientos ${W} ORDER BY id LIMIT 200000`);
    const tipos = await q(`SELECT tipo, COUNT(*) AS n, SUM(monto) AS total FROM movimientos ${W} GROUP BY tipo ORDER BY tipo`);
    const metodos = await q(`SELECT COALESCE(met, '—') AS met, COUNT(*) AS n, SUM(monto) AS total FROM movimientos ${W} AND tipo = 'Recarga' GROUP BY 1 ORDER BY 3 DESC`);
    const puntosR = await q(`SELECT punto, COUNT(*) FILTER (WHERE tipo='Cobro') AS n, COALESCE(-SUM(monto) FILTER (WHERE tipo IN ('Cobro','Anulación')),0) AS ventas,
      COALESCE(SUM(monto) FILTER (WHERE tipo='Recarga'),0) AS rec FROM movimientos ${W} GROUP BY punto ORDER BY 3 DESC`);
    const opsR = await q(`SELECT op, COUNT(*) AS n, COALESCE(SUM(monto) FILTER (WHERE tipo='Recarga'),0) AS rec, COALESCE(-SUM(monto) FILTER (WHERE tipo IN ('Cobro','Anulación')),0) AS ventas,
      COALESCE(-SUM(monto) FILTER (WHERE tipo='Devolución'),0) AS dev FROM movimientos ${W} GROUP BY op ORDER BY op`);
    // Productos: desde el detalle de los cobros no anulados.
    const anulados = new Set(movs.filter((m) => m.anula).map((m) => Number(m.anula)));
    const prod = new Map();
    for (const m of movs) {
      if (m.tipo !== 'Cobro' || !Array.isArray(m.detalle) || anulados.has(Number(m.id))) continue;
      for (const d of m.detalle) {
        const k = m.punto + '\u0000' + d.nombre, x = prod.get(k) || { punto: m.punto, nombre: d.nombre, cant: 0, total: 0 };
        x.cant += d.cant; x.total += d.cant * d.precio; prod.set(k, x);
      }
    }
    const conc = await conciliar(E);
    const est = await pool.query('SELECT COUNT(*) FILTER (WHERE est=$2) AS activas, COUNT(*) AS todas, COALESCE(SUM(saldo),0) AS saldo, COALESCE(SUM(cortesia),0) AS cort FROM manillas WHERE evento_id = $1', [E, 'Activa']);
    const T = (t) => Number((tipos.find((x) => x.tipo === t) || { total: 0 }).total);
    const ventas = -(T('Cobro') + T('Anulación'));
    const hojas = [
      { nombre: 'Resumen', filas: [['Concepto', 'Valor'],
        ['Evento', ev.nombre], ['Lugar', ev.lugar || '—'], ['Moneda', ev.moneda], ['Período', f || 'Todo el evento'], ['Generado', new Date().toLocaleString('es-BO', { timeZone: zona })],
        ['Recargas', u(T('Recarga'))], ['Ventas netas (cobros − anulaciones)', u(ventas)], ['Devoluciones', u(-T('Devolución'))],
        ['Ajustes', u(T('Ajuste'))], ['Crédito incluido otorgado', u(T('Crédito'))], ['Saldo vencido', u(-T('Vencimiento'))],
        ['Saldo actual en manillas', u(est.rows[0].saldo)], ['  de eso, crédito incluido', u(est.rows[0].cort)],
        ['Manillas activas / registradas', `${est.rows[0].activas} / ${est.rows[0].todas}`],
        ['Conciliación', conc.ok ? 'OK: todas las manillas cuadran' : `${conc.diferencias.length} manilla(s) con diferencia`]] },
      { nombre: 'Movimientos', filas: [['N°', 'Fecha', 'Hora', 'Tipo', 'Manilla', 'Monto', 'De eso, crédito incluido', 'Punto', 'Operador', 'Método', 'Motivo', 'Anula al N°', 'Productos']]
        .concat(movs.map((m) => [Number(m.id), m.fecha, m.hora, m.tipo, m.cod, u(m.monto), u(m.cort || 0), m.punto, m.op, m.met || '', m.motivo || '', m.anula ? Number(m.anula) : '',
          Array.isArray(m.detalle) ? m.detalle.map((d) => `${d.cant}× ${d.nombre}`).join(', ') : ''])) },
      { nombre: 'Medios de pago', filas: [['Método', 'Recargas', 'Total']].concat(metodos.map((x) => [x.met, Number(x.n), u(x.total)])) },
      { nombre: 'Productos', filas: [['Punto', 'Producto', 'Cantidad', 'Total']].concat([...prod.values()].sort((a, b) => b.total - a.total).map((x) => [x.punto, x.nombre, x.cant, x.total])) },
      { nombre: 'Por punto', filas: [['Punto', 'Cobros', 'Ventas netas', 'Recargas']].concat(puntosR.map((x) => [x.punto, Number(x.n), u(x.ventas), u(x.rec)])) },
      { nombre: 'Por operador', filas: [['Operador', 'Operaciones', 'Recargas', 'Ventas netas', 'Devoluciones']].concat(opsR.map((x) => [x.op, Number(x.n), u(x.rec), u(x.ventas), u(x.dev)])) },
      { nombre: 'Devoluciones', filas: [['N°', 'Fecha', 'Hora', 'Manilla', 'Monto', 'Operador', 'Motivo']]
        .concat(movs.filter((m) => m.tipo === 'Devolución').map((m) => [Number(m.id), m.fecha, m.hora, m.cod, u(-m.monto), m.op, m.motivo || ''])) },
      { nombre: 'Conciliación', filas: [['Manilla', 'Estado', 'Titular', 'Saldo', 'Suma de movimientos', 'Diferencia', 'Movimientos']]
        .concat(conc.diferencias.length ? conc.diferencias.map((d) => [d.cod, d.est, d.cli || '', d.saldo, d.suma, d.dif, d.n])
          : [[`Todo cuadra: ${conc.revisadas} manillas revisadas. Saldo total ${conc.saldoTotal} = suma de movimientos ${conc.sumaMovimientos}.`]]) },
    ];
    await aud(req, 'Descargó reporte Excel', `${f || 'todo el evento'} · ${movs.length} movimientos`);
    const nombre = `reporte-${ev.nombre.replace(/[^\w-]+/g, '_')}-${f || new Date().toISOString().slice(0, 10)}.xlsx`;
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename="${nombre}"`);
    res.send(XLSX.escribir(hojas));
  }));

  // ---------- eventos ----------
  function fmtEvento(e) {
    return {
      id: Number(e.id), nombre: e.nombre, lugar: e.lugar || '', moneda: e.moneda,
      inicio: new Date(e.inicio).getTime(), fin: e.fin ? new Date(e.fin).getTime() : null, abrio: e.abrio, cerro: e.cerro,
      limCobro: aUnidades(e.lim_cobro || 0), pol: { devolver: e.pol_devolver, mantener: e.pol_mantener, cerrar: e.pol_cerrar },
      sinRed: { cobro: aUnidades(e.off_cobro || 0), total: aUnidades(e.off_total || 0), horas: e.off_horas || 0 }, soloManilla: !!e.solo_manilla, prueba: !!e.prueba,
      vence: e.vence, venceEn: e.vence_en ? new Date(e.vence_en).getTime() : null, vencido: e.vencido ? new Date(e.vencido).getTime() : null,
      ipass: e.ipass_id ? { id: e.ipass_id, org: e.ipass_org || '', estado: e.ipass_estado || '', activo: !!e.ipass_activo,
        sync: e.ipass_sync ? new Date(e.ipass_sync).getTime() : null, funciones: e.funciones || [] } : null,
    };
  }
  async function eventoPermitido(req, id) {
    const ev = (await eventosDe(req.u)).find((e) => Number(e.id) === Number(id));
    if (!ev) throw new Fallo(404, 'Evento no encontrado.');
    return ev;
  }
  // Lista de eventos (los del usuario) con sus totales (ventas netas = cobros − anulaciones).
  app.get('/api/eventos', puede('reportes', false), h(async (req, res) => {
    const ids = (await eventosDe(req.u)).map((e) => Number(e.id));
    const { rows } = await pool.query(`SELECT e.*,
        COALESCE(SUM(m.monto) FILTER (WHERE m.tipo='Recarga'),0) AS rec,
        COALESCE(-SUM(m.monto) FILTER (WHERE m.tipo IN ('Cobro','Anulación')),0) AS ventas,
        COALESCE(-SUM(m.monto) FILTER (WHERE m.tipo='Devolución'),0) AS dev,
        COUNT(m.id) FILTER (WHERE m.tipo='Cobro') AS n_cobros,
        COUNT(DISTINCT m.cod) AS manillas,
        (SELECT COALESCE(SUM(saldo),0) FROM manillas x WHERE x.evento_id = e.id) AS saldo
      FROM eventos e LEFT JOIN movimientos m ON m.evento_id = e.id
      WHERE e.id = ANY($1::bigint[])
      GROUP BY e.id ORDER BY (e.fin IS NULL) DESC, e.id DESC LIMIT 200`, [ids]);
    res.json(rows.map((e) => ({ ...fmtEvento(e), rec: aUnidades(e.rec), ventas: aUnidades(e.ventas), dev: aUnidades(e.dev), saldo: aUnidades(e.saldo), nCobros: Number(e.n_cobros), manillas: Number(e.manillas) })));
  }));

  // Crear un evento. Opcionalmente copia puntos, productos, tipos de cliente y métodos de otro evento.
  app.post('/api/eventos', puede('eventos', false), h(async (req, res) => {
    const nombre = texto(req.body.nombre, 'El nombre del evento', 60);
    const lugar = opcional(req.body.lugar, 80);
    const moneda = req.body.moneda ? texto(req.body.moneda, 'La moneda', 5) : 'Bs';
    const copiar = req.body.copiarDe ? await eventoPermitido(req, req.body.copiarDe) : null;
    const ev = await tx(async (c) => {
      const e = (await c.query(`INSERT INTO eventos (nombre, lugar, moneda, abrio, secreto) VALUES ($1, $2, $3, $4,
          md5(random()::text || clock_timestamp()::text) || md5(clock_timestamp()::text || random()::text)) RETURNING *`, [nombre, lugar, moneda, req.u.nombre])).rows[0];
      const id = Number(e.id);
      // Quien lo crea queda asignado, y también los administradores.
      await c.query("INSERT INTO usuarios_eventos (usuario_id, evento_id) SELECT id, $2 FROM usuarios WHERE id = $1 OR rol = 'admin' ON CONFLICT DO NOTHING", [req.u.id, id]);
      if (copiar) {
        const o = Number(copiar.id);
        await c.query('INSERT INTO puntos (evento_id, nombre, creado, tipo, ubicacion, abierto) SELECT $1, nombre, creado, tipo, ubicacion, abierto FROM puntos WHERE evento_id = $2', [id, o]);
        await c.query('INSERT INTO puntos_usuarios (evento_id, punto, usuario_id) SELECT $1, punto, usuario_id FROM puntos_usuarios WHERE evento_id = $2', [id, o]);
        await c.query('INSERT INTO productos (evento_id, punto, nombre, precio, restringido, stock, stock_min, creado) SELECT $1, punto, nombre, precio, restringido, stock, stock_min, creado FROM productos WHERE evento_id = $2', [id, o]);
        await c.query('INSERT INTO tipos (evento_id, nombre, tope_diario, restringido, credito, creado) SELECT $1, nombre, tope_diario, restringido, credito, creado FROM tipos WHERE evento_id = $2', [id, o]);
        await c.query('INSERT INTO metodos (evento_id, nombre, creado) SELECT $1, nombre, creado FROM metodos WHERE evento_id = $2', [id, o]);
        await c.query('UPDATE eventos SET lim_cobro = $2, pol_devolver = $3, pol_mantener = $4, pol_cerrar = $5, vence = $6, off_cobro = $7, off_total = $8, off_horas = $9, solo_manilla = $10 WHERE id = $1',
          [id, copiar.lim_cobro, copiar.pol_devolver, copiar.pol_mantener, copiar.pol_cerrar, copiar.vence, copiar.off_cobro, copiar.off_total, copiar.off_horas, copiar.solo_manilla]);
        await c.query('INSERT INTO usuarios_eventos (usuario_id, evento_id) SELECT usuario_id, $1 FROM usuarios_eventos WHERE evento_id = $2 ON CONFLICT DO NOTHING', [id, o]);
      }
      await auditar(req.u.nombre, 'Creó evento', nombre + (copiar ? ` (configuración copiada de ${copiar.nombre})` : ''), c, id);
      return (await c.query('SELECT * FROM eventos WHERE id = $1', [id])).rows[0];
    });
    // Quien lo crea pasa a trabajar en el evento nuevo.
    await pool.query('UPDATE sesiones SET evento_id = $2 WHERE token_hash = $1', [req.u.token, ev.id]);
    res.status(201).json(fmtEvento(ev));
  }));

  // Datos y configuración del evento: nombre, lugar, moneda, límites, políticas de cierre y vencimiento.
  app.put('/api/eventos/:id', puede('configurar', false), h(async (req, res) => {
    const ev = await eventoPermitido(req, req.params.id);
    const b = req.body || {}, cambios = [], set = [], p = [Number(ev.id)];
    const poner = (col, v, etiqueta) => { p.push(v); set.push(`${col} = $${p.length}`); cambios.push(`${etiqueta}: ${v === null ? '—' : v}`); };
    if (ev.ipass_id && ((b.nombre !== undefined && String(b.nombre).trim() !== ev.nombre) || (b.lugar !== undefined && String(b.lugar).trim() !== ev.lugar))) {
      throw new Fallo(409, 'Este evento viene de iPass: su nombre y lugar se cambian en iPass.');
    }
    if (b.nombre !== undefined) poner('nombre', texto(b.nombre, 'El nombre del evento', 60), 'nombre');
    if (b.lugar !== undefined) poner('lugar', opcional(b.lugar, 80), 'lugar');
    if (b.moneda !== undefined) poner('moneda', texto(b.moneda, 'La moneda', 5), 'moneda');
    if (b.limCobro !== undefined) poner('lim_cobro', aCentavosOpc(b.limCobro), 'monto máximo por cobro (centavos)');
    if (b.sinRed) {
      if (b.sinRed.cobro !== undefined) poner('off_cobro', aCentavosOpc(b.sinRed.cobro), 'máximo por cobro sin internet (centavos)');
      if (b.sinRed.total !== undefined) poner('off_total', aCentavosOpc(b.sinRed.total), 'máximo por manilla sin internet (centavos)');
      if (b.sinRed.horas !== undefined) {
        const x = Number(b.sinRed.horas || 0);
        if (!Number.isInteger(x) || x < 0 || x > 72) throw new Fallo(400, 'Las horas sin internet deben ser un número entero de 0 a 72.');
        poner('off_horas', x, 'horas sin internet');
      }
    }
    if (typeof b.soloManilla === 'boolean') poner('solo_manilla', b.soloManilla, 'cobrar solo con la manilla');
    if (typeof b.prueba === 'boolean' && b.prueba !== ev.prueba) {
      // Volver a «prueba» permitiría borrar ventas reales: solo si todavía no hay movimientos.
      if (b.prueba && (await pool.query('SELECT 1 FROM movimientos WHERE evento_id = $1 LIMIT 1', [ev.id])).rowCount) throw new Fallo(409, 'Este evento ya tiene movimientos: no puede volver a ser de prueba.');
      poner('prueba', b.prueba, 'evento de prueba');
    }
    if (b.pol) for (const k of ['devolver', 'mantener', 'cerrar']) if (typeof b.pol[k] === 'boolean') poner('pol_' + k, b.pol[k], 'permite ' + k);
    if (b.vence !== undefined) {
      if (!VENCE.includes(b.vence)) throw new Fallo(400, 'Política de vencimiento no válida.');
      poner('vence', b.vence, 'vencimiento');
    }
    if (b.venceEn !== undefined) {
      const f = b.venceEn === null || b.venceEn === '' ? null : new Date(b.venceEn);
      if (f && Number.isNaN(f.getTime())) throw new Fallo(400, 'La fecha de vencimiento no es válida.');
      poner('vence_en', f, 'vence el');
    }
    if (!set.length) return res.json(fmtEvento(ev));
    const r = await pool.query(`UPDATE eventos SET ${set.join(', ')} WHERE id = $1 RETURNING *`, p);
    await auditar(req.u.nombre, 'Cambió configuración del evento', `${ev.nombre} · ${cambios.join(' · ')}`, pool, ev.id);
    res.json(fmtEvento(r.rows[0]));
  }));

  // Cerrar un evento: ya no acepta operaciones. Si su política lo indica, vence el saldo.
  app.post('/api/eventos/:id/cerrar', puede('eventos', false), h(async (req, res) => {
    const ev = await eventoPermitido(req, req.params.id);
    const r = await tx(async (c) => {
      const e = (await c.query('SELECT * FROM eventos WHERE id = $1 FOR UPDATE', [ev.id])).rows[0];
      if (e.fin) throw new Fallo(409, 'Ese evento ya está cerrado.');
      const v = e.vence !== 'no' && !e.vencido ? await vencerSaldos(c, e, req.u.nombre) : null;
      await c.query('UPDATE eventos SET fin = now(), cerro = $2 WHERE id = $1', [e.id, req.u.nombre]);
      await auditar(req.u.nombre, 'Cerró evento', e.nombre + (v ? ` · venció ${aUnidades(v.total)} en ${v.n} manillas` : ''), c, e.id);
      return v;
    });
    res.json({ ok: true, vencido: r ? { n: r.n, total: aUnidades(r.total) } : null });
  }));
  app.post('/api/eventos/:id/reabrir', puede('configurar', false), h(async (req, res) => {
    const ev = await eventoPermitido(req, req.params.id);
    if (!ev.fin) throw new Fallo(409, 'Ese evento ya está abierto.');
    await pool.query('UPDATE eventos SET fin = NULL, cerro = NULL WHERE id = $1', [ev.id]);
    await auditar(req.u.nombre, 'Reabrió evento', ev.nombre, pool, ev.id);
    res.json({ ok: true });
  }));

  // ---------- integración con iPass (docs/integracion-ipass.md) ----------
  const IP = opciones.ipass || {};
  const ipassOk = () => Boolean(IP.url && IP.secreto);
  const MONEDAS = { BOB: 'Bs', USD: '$us' };
  async function pedirIpass(ruta) {
    if (!ipassOk()) throw new Fallo(503, 'La conexión con iPass no está configurada (IPASS_URL e IPASS_SECRET).');
    let r;
    try {
      r = await fetch(IP.url.replace(/\/+$/, '') + ruta, { headers: { Authorization: 'Bearer ' + IP.secreto, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    } catch { throw new Fallo(502, 'No se pudo conectar con iPass. Revisa la conexión e intenta de nuevo.'); }
    if (r.status === 401) throw new Fallo(502, 'iPass rechazó la clave de conexión (IPASS_SECRET).');
    let body = null;
    try { body = await r.json(); } catch { /* sin cuerpo */ }
    return { status: r.status, body };
  }
  function leerEventoIpass(b) {
    if (!b || typeof b !== 'object') throw new Fallo(400, 'Evento inválido.');
    const id = String(b.id ?? '').trim();
    if (!id || id.length > 64) throw new Fallo(400, 'Falta el id del evento de iPass.');
    const titulo = String(b.titulo ?? '').trim().slice(0, 60);
    if (!titulo) throw new Fallo(400, 'Falta el título del evento.');
    const fecha = (x) => { const d = x ? new Date(x) : null; return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };
    const funciones = (Array.isArray(b.funciones) ? b.funciones : []).slice(0, 300).map((f) => ({
      id: String(f?.id ?? '').slice(0, 64), inicio: fecha(f?.inicio), fin: fecha(f?.fin),
      recinto: String(f?.recinto ?? '').trim().slice(0, 80), ciudad: String(f?.ciudad ?? '').trim().slice(0, 60), cancelada: Boolean(f?.cancelada),
    })).sort((x, y) => String(x.inicio).localeCompare(String(y.inicio)));
    const f0 = funciones.find((f) => !f.cancelada) || funciones[0];
    const estado = String(b.estado ?? '').slice(0, 20);
    // Tipos de entrada: si iPass no manda el campo (null), no se tocan los tipos de cliente.
    // Cada fecha de iPass tiene sus propios tipos: «General» de tres noches llega tres veces con id distinto.
    // Se juntan por nombre (sin distinguir mayúsculas) en un solo tipo de cliente con todos sus ids.
    let tiposEntrada = null;
    if (Array.isArray(b.tiposEntrada)) {
      const porNombre = new Map();
      for (const t of b.tiposEntrada.slice(0, 1000)) {
        const tid = String(t?.id ?? '').trim().slice(0, 64), nombre = String(t?.nombre ?? '').trim().slice(0, 40);
        if (!tid || !nombre) continue;
        const k = nombre.toLowerCase();
        if (!porNombre.has(k)) porNombre.set(k, { nombre, ids: [] });
        if (!porNombre.get(k).ids.includes(tid)) porNombre.get(k).ids.push(tid);
      }
      tiposEntrada = [...porNombre.values()].slice(0, 100);
    }
    return {
      id, titulo, estado, funciones, tiposEntrada,
      activo: b.cashless === true && estado !== 'CANCELLED',
      moneda: MONEDAS[b.moneda] || String(b.moneda || 'Bs').slice(0, 5),
      org: String(b.organizador?.nombre ?? '').trim().slice(0, 80),
      lugar: f0 ? [f0.recinto, f0.ciudad].filter(Boolean).join(' · ').slice(0, 80) : '',
    };
  }
  const ESTADO_IPASS = { DRAFT: 'borrador', PENDING_REVIEW: 'en revisión', PUBLISHED: 'publicado', CANCELLED: 'cancelado' };
  // Crea o actualiza el evento que viene de iPass. Nunca borra: un evento puede tener saldo en manillas.
  // Crea o actualiza los tipos de cliente desde los tipos de entrada de iPass. Nunca borra: puede haber manillas con ese tipo.
  // Devuelve la lista de cambios (texto) para la auditoría.
  async function sincronizarTiposIpass(c, E, lista) {
    if (!lista) return [];
    const cambios = [];
    const filas = (await c.query('SELECT nombre, ipass_id, ipass_activo FROM tipos WHERE evento_id = $1', [E])).rows;
    const usadas = new Set();
    const guardar = async (f, nombre, id) => {
      await c.query('UPDATE tipos SET nombre = $3, ipass_id = $4, ipass_activo = TRUE WHERE evento_id = $1 AND nombre = $2', [E, f.nombre, nombre, id]);
      if (nombre !== f.nombre) await c.query('UPDATE manillas SET tipo = $3 WHERE evento_id = $1 AND tipo = $2', [E, f.nombre, nombre]);
      Object.assign(f, { nombre, ipass_id: id, ipass_activo: true });
    };
    for (const t of lista) {
      const id = t.ids[0], k = t.nombre.toLowerCase();
      // 1) mismo tipo de iPass (por cualquiera de sus ids): puede haber cambiado de nombre.
      let f = filas.find((x) => !usadas.has(x) && x.ipass_id && t.ids.includes(x.ipass_id));
      if (f) {
        const libre = !filas.some((x) => x !== f && x.nombre.toLowerCase() === k);
        const nombre = libre ? t.nombre : f.nombre;
        if (nombre !== f.nombre) cambios.push(`${f.nombre} → ${nombre}`);
        else if (f.ipass_activo === false) cambios.push(`de nuevo en iPass: ${f.nombre}`);
        if (nombre !== f.nombre || f.ipass_activo !== true || f.ipass_id !== id) await guardar(f, nombre, id);
        usadas.add(f); continue;
      }
      // 2) mismo nombre: un tipo creado a mano (conserva sus reglas) o uno de iPass cuyo id ya no viene.
      f = filas.find((x) => !usadas.has(x) && x.nombre.toLowerCase() === k);
      if (f) {
        if (!f.ipass_id) cambios.push(`vinculado ${f.nombre}`);
        else if (f.ipass_activo === false) cambios.push(`de nuevo en iPass: ${f.nombre}`);
        if (f.ipass_activo !== true || f.ipass_id !== id) await guardar(f, f.nombre, id);
        usadas.add(f); continue;
      }
      await c.query('INSERT INTO tipos (evento_id, nombre, ipass_id, ipass_activo) VALUES ($1, $2, $3, TRUE)', [E, t.nombre, id]);
      const n = { nombre: t.nombre, ipass_id: id, ipass_activo: true };
      filas.push(n); usadas.add(n); cambios.push(`nuevo ${t.nombre}`);
    }
    for (const f of filas) {
      if (f.ipass_id && f.ipass_activo !== false && !usadas.has(f)) {
        await c.query('UPDATE tipos SET ipass_activo = FALSE WHERE evento_id = $1 AND nombre = $2', [E, f.nombre]);
        cambios.push(`ya no está en iPass: ${f.nombre}`);
      }
    }
    return cambios;
  }
  async function aplicarEventoIpass(c, d, quien) {
    const e = (await c.query('SELECT * FROM eventos WHERE ipass_id = $1 FOR UPDATE', [d.id])).rows[0];
    if (!e) {
      if (!d.activo) return { accion: 'ignorado', eventoId: null };
      const n = (await c.query(`INSERT INTO eventos (nombre, lugar, moneda, abrio, secreto, ipass_id, ipass_org, ipass_estado, ipass_activo, ipass_sync, funciones)
          VALUES ($1, $2, $3, 'iPass', md5(random()::text || clock_timestamp()::text) || md5(clock_timestamp()::text || random()::text), $4, $5, $6, TRUE, now(), $7)
          RETURNING id`, [d.titulo, d.lugar, d.moneda, d.id, d.org, d.estado, JSON.stringify(d.funciones)])).rows[0];
      await c.query("INSERT INTO usuarios_eventos (usuario_id, evento_id) SELECT id, $1 FROM usuarios WHERE rol = 'admin' ON CONFLICT DO NOTHING", [n.id]);
      const ct = await sincronizarTiposIpass(c, n.id, d.tiposEntrada);
      await auditar(quien, 'Evento recibido de iPass', `${d.titulo}${d.org ? ' · ' + d.org : ''} · ${d.funciones.length} función(es)${d.tiposEntrada ? ` · ${ct.length} tipo(s) de entrada` : ''}`, c, n.id);
      return { accion: 'creado', eventoId: Number(n.id) };
    }
    const igual = (await c.query(`SELECT nombre = $2 AND lugar = $3 AND ipass_org IS NOT DISTINCT FROM $4 AND ipass_estado IS NOT DISTINCT FROM $5
        AND ipass_activo IS NOT DISTINCT FROM $6 AND funciones = $7::jsonb AS igual FROM eventos WHERE id = $1`,
      [e.id, d.titulo, d.lugar, d.org, d.estado, d.activo, JSON.stringify(d.funciones)])).rows[0].igual;
    await c.query(`UPDATE eventos SET nombre = $2, lugar = $3, ipass_org = $4, ipass_estado = $5, ipass_activo = $6, funciones = $7, ipass_sync = now() WHERE id = $1`,
      [e.id, d.titulo, d.lugar, d.org, d.estado, d.activo, JSON.stringify(d.funciones)]);
    const ct = await sincronizarTiposIpass(c, e.id, d.tiposEntrada);
    if (ct.length) await auditar(quien, 'Tipos de entrada desde iPass', ct.join(' · '), c, e.id);
    if (igual) return { accion: ct.length ? 'actualizado' : 'sin cambios', eventoId: Number(e.id) };
    let cerro = false;
    if (!d.activo && !e.fin) {
      const mov = await c.query('SELECT 1 FROM movimientos WHERE evento_id = $1 LIMIT 1', [e.id]);
      if (!mov.rowCount) { await c.query("UPDATE eventos SET fin = now(), cerro = 'iPass' WHERE id = $1", [e.id]); cerro = true; }
    }
    const det = [d.titulo, ESTADO_IPASS[d.estado] || d.estado, d.activo ? null : (d.estado === 'CANCELLED' ? 'cancelado en iPass' : 'ya no usa cashless'), cerro ? 'cerrado (sin movimientos)' : null];
    await auditar(quien, 'Evento actualizado desde iPass', det.filter(Boolean).join(' · '), c, e.id);
    return { accion: 'actualizado', eventoId: Number(e.id) };
  }

  // Aviso de iPass (webhook), firmado con la clave compartida.
  app.post('/api/integracion/ipass/eventos', h(async (req, res) => {
    if (!ipassOk()) throw new Fallo(503, 'La conexión con iPass no está configurada.');
    const fecha = String(req.get('x-ipass-fecha') || ''), firma = String(req.get('x-ipass-firma') || '');
    const t = Number(fecha);
    if (!fecha || !Number.isFinite(t) || Math.abs(Date.now() - t) > 5 * 60 * 1000) throw new Fallo(401, 'Fecha del aviso fuera de rango.');
    const esperada = 'sha256=' + crypto.createHmac('sha256', IP.secreto).update(fecha + '.').update(req.raw || Buffer.alloc(0)).digest('hex');
    const a = Buffer.from(firma), b = Buffer.from(esperada);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new Fallo(401, 'Firma inválida.');
    const d = leerEventoIpass(req.body);
    res.json({ ok: true, ...(await tx((c) => aplicarEventoIpass(c, d, 'iPass'))) });
  }));

  // Estado de la conexión y sincronización manual (trae todos los eventos con cashless de iPass).
  app.get('/api/integracion/ipass', puede('configurar', false), h(async (_req, res) => {
    const u = (await pool.query("SELECT max(ipass_sync) AS u, count(*) AS n FROM eventos WHERE ipass_id IS NOT NULL")).rows[0];
    let host = '';
    try { host = IP.url ? new URL(IP.url).host : ''; } catch { /* url inválida */ }
    res.json({ configurado: ipassOk(), host, eventos: Number(u.n), ultima: u.u ? new Date(u.u).getTime() : null });
  }));
  app.post('/api/integracion/ipass/sincronizar', puede('configurar', false), h(async (req, res) => {
    const r = await pedirIpass('/api/integracion/cashless/eventos');
    if (r.status !== 200 || !Array.isArray(r.body?.eventos)) throw new Fallo(502, 'iPass no devolvió la lista de eventos.');
    const cuenta = { creado: 0, actualizado: 0, 'sin cambios': 0, ignorado: 0, errores: 0 };
    for (const b of r.body.eventos.slice(0, 1000)) {
      try { cuenta[(await tx((c) => aplicarEventoIpass(c, leerEventoIpass(b), req.u.nombre))).accion]++; } catch { cuenta.errores++; }
    }
    await auditar(req.u.nombre, 'Sincronizó con iPass', `${cuenta.creado} nuevos · ${cuenta.actualizado} actualizados · ${cuenta['sin cambios']} sin cambios${cuenta.errores ? ' · ' + cuenta.errores + ' con error' : ''}`);
    res.json({ ok: true, ...cuenta });
  }));

  // Operadores asignados a un evento.
  app.get('/api/eventos/:id/usuarios', puede('configurar', false), h(async (req, res) => {
    const ev = await eventoPermitido(req, req.params.id);
    const { rows } = await pool.query('SELECT usuario_id FROM usuarios_eventos WHERE evento_id = $1', [ev.id]);
    res.json(rows.map((r) => r.usuario_id));
  }));
  app.put('/api/eventos/:id/usuarios', puede('configurar', false), h(async (req, res) => {
    const ev = await eventoPermitido(req, req.params.id);
    if (!Array.isArray(req.body.ids)) throw new Fallo(400, 'Indica los usuarios del evento.');
    const ids = [...new Set(req.body.ids.map(String))];
    const r = await tx(async (c) => {
      const val = (await c.query('SELECT id, nombre, rol FROM usuarios WHERE id = ANY($1::text[])', [ids])).rows;
      // Los administradores siempre ven todos los eventos.
      const admins = (await c.query("SELECT id FROM usuarios WHERE rol = 'admin'")).rows.map((x) => x.id);
      const final = [...new Set([...val.map((x) => x.id), ...admins])];
      await c.query('DELETE FROM usuarios_eventos WHERE evento_id = $1', [ev.id]);
      await c.query('INSERT INTO usuarios_eventos (usuario_id, evento_id) SELECT unnest($1::text[]), $2', [final, ev.id]);
      // Las sesiones abiertas en este evento de quienes ya no están asignados pierden el acceso.
      await c.query('UPDATE sesiones SET evento_id = NULL WHERE evento_id = $1 AND NOT (usuario_id = ANY($2::text[]))', [ev.id, final]);
      await auditar(req.u.nombre, 'Asignó operadores al evento', `${ev.nombre}: ${val.map((x) => x.nombre).join(', ') || 'solo administradores'}`, c, ev.id);
      return final;
    });
    res.json(r);
  }));

  // ---------- vencimiento de saldo ----------
  // Deja un movimiento «Vencimiento» por cada manilla con saldo que vence (todo o solo el crédito incluido).
  async function vencerSaldos(c, e, quien) {
    const todo = e.vence === 'todo';
    const L = (await c.query(`SELECT cod, saldo, cortesia FROM manillas WHERE evento_id = $1 AND ${todo ? 'saldo' : 'cortesia'} > 0 ORDER BY cod FOR UPDATE`, [e.id])).rows;
    let total = 0;
    for (const m of L) {
      const monto = todo ? Number(m.saldo) : Number(m.cortesia), cort = Number(m.cortesia);
      await c.query('UPDATE manillas SET saldo = saldo - $3, cortesia = 0 WHERE evento_id = $1 AND cod = $2', [e.id, m.cod, monto]);
      await c.query("INSERT INTO movimientos (evento_id,tipo,cod,monto,cort,punto,op,motivo) VALUES ($1,'Vencimiento',$2,$3,$4,'Caja',$5,$6)",
        [e.id, m.cod, -monto, -cort, quien, todo ? 'Venció el saldo del evento' : 'Venció el crédito incluido']);
      total += monto;
    }
    await c.query('UPDATE eventos SET vencido = now() WHERE id = $1', [e.id]);
    return { n: L.length, total };
  }
  // Vencimiento por fecha: se revisa cada minuto.
  async function vencerPorFecha() {
    const L = (await pool.query("SELECT id FROM eventos WHERE vence <> 'no' AND vence_en IS NOT NULL AND vence_en <= now() AND vencido IS NULL")).rows;
    for (const { id } of L) {
      await tx(async (c) => {
        const e = (await c.query('SELECT * FROM eventos WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (e.vencido) return;
        const v = await vencerSaldos(c, e, 'Sistema');
        await auditar('Sistema', 'Venció el saldo por fecha', `${e.nombre} · ${aUnidades(v.total)} en ${v.n} manillas`, c, e.id);
      });
    }
  }
  app.vencerPorFecha = vencerPorFecha;
  if (opciones.tareas) setInterval(() => vencerPorFecha().catch((e) => console.error('Vencimiento:', e.message)), 60000).unref();

  // ---------- turnos de caja ----------
  function fmtTurno(t) {
    return {
      id: Number(t.id), usuario: t.usuario, usuario_id: t.usuario_id, evento_id: Number(t.evento_id),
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
  // El perfil Caja necesita un turno abierto en este evento para mover efectivo.
  async function turnoRequerido(c, req) {
    const t = await turnoAbierto(c, req.u.id);
    if (t && Number(t.evento_id) !== evId(req)) {
      if (req.u.rol === 'caja') throw new Fallo(409, 'Tu turno de caja está abierto en otro evento. Ciérralo antes de operar aquí.');
      return null;
    }
    if (!t && req.u.rol === 'caja') throw new Fallo(409, 'Abre tu turno de caja antes de recargar o devolver saldo.');
    return t;
  }

  app.post('/api/turno/abrir', puede('turno'), h(async (req, res) => {
    abierto(req);
    const ini = req.body.inicial === '' || req.body.inicial == null ? 0 : Number(req.body.inicial);
    if (!Number.isFinite(ini) || ini < 0) throw new Fallo(400, 'El efectivo inicial no es válido.');
    try {
      await pool.query('INSERT INTO turnos (usuario_id, usuario, inicial, evento_id) VALUES ($1, $2, $3, $4)', [req.u.id, req.u.nombre, Math.round(ini * 100), evId(req)]);
    } catch (e) {
      if (e.code === '23505') throw new Fallo(409, 'Ya tienes un turno abierto.');
      throw e;
    }
    res.status(201).json({ ok: true });
  }));

  app.post('/api/turno/cerrar', puede('turno', false), h(async (req, res) => {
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

  // El Administrador abre el turno de un cajero concreto desde el panel (le entrega el capital de caja).
  // El cajero también puede abrirlo él mismo desde la app; es el mismo turno.
  app.post('/api/turno/abrir-ajeno', puede('turno'), h(async (req, res) => {
    if (req.u.rol !== 'admin') throw new Fallo(403, 'Solo el Administrador puede abrir el turno de otro cajero.');
    abierto(req);
    const uid = String(req.body.usuarioId ?? '').trim();
    if (!uid) throw new Fallo(400, 'Falta el cajero.');
    const ini = req.body.inicial === '' || req.body.inicial == null ? 0 : Number(req.body.inicial);
    if (!Number.isFinite(ini) || ini < 0) throw new Fallo(400, 'El efectivo inicial no es válido.');
    const u = (await pool.query('SELECT id, nombre, rol FROM usuarios WHERE id = $1', [uid])).rows[0];
    if (!u) throw new Fallo(404, 'Ese usuario no existe.');
    if (!PERMISOS.turno.includes(u.rol)) throw new Fallo(400, `${u.nombre} no es un perfil de caja; no puede tener turno.`);
    try {
      await pool.query('INSERT INTO turnos (usuario_id, usuario, inicial, evento_id) VALUES ($1, $2, $3, $4)', [u.id, u.nombre, Math.round(ini * 100), evId(req)]);
    } catch (e) {
      if (e.code === '23505') throw new Fallo(409, `${u.nombre} ya tiene un turno abierto.`);
      throw e;
    }
    res.status(201).json({ ok: true });
  }));

  // El Administrador cierra el turno de un cajero concreto, declarando el efectivo contado.
  app.post('/api/turno/cerrar-ajeno', puede('turno'), h(async (req, res) => {
    if (req.u.rol !== 'admin') throw new Fallo(403, 'Solo el Administrador puede cerrar el turno de otro cajero.');
    const uid = String(req.body.usuarioId ?? '').trim();
    if (!uid) throw new Fallo(400, 'Falta el cajero.');
    const dec = Number(req.body.declarado);
    if (req.body.declarado === '' || !Number.isFinite(dec) || dec < 0) throw new Fallo(400, 'Ingresa el efectivo contado.');
    const r = await tx(async (c) => {
      const t = await turnoAbierto(c, uid);
      if (!t) throw new Fallo(409, 'Ese cajero no tiene un turno abierto.');
      const s = await resumenTurno(c, t);
      const upd = await c.query('UPDATE turnos SET cerrado = now(), esperado = $2, declarado = $3 WHERE id = $1 RETURNING *',
        [t.id, s.esperadoCent, Math.round(dec * 100)]);
      return { ...s, ...fmtTurno(upd.rows[0]) };
    });
    res.json(r);
  }));

  // ---------- manillas: lectura con bloqueo ----------
  async function manillaPara(c, E, cod) {
    const { rows } = await c.query('SELECT * FROM manillas WHERE evento_id = $1 AND cod = $2 FOR UPDATE', [E, cod]);
    if (!rows[0]) throw new Fallo(404, 'Esa manilla no está registrada en este evento.');
    return rows[0];
  }
  const saldoInfo = (m) => ({ saldo: aUnidades(m.saldo), cortesia: aUnidades(m.cortesia) });

  // ---------- anulaciones ----------
  app.post('/api/movimientos/:id/anular', puede('anular'), h(async (req, res) => {
    abierto(req);
    const id = Number(req.params.id), E = evId(req);
    const motivo = texto(req.body.motivo, 'El motivo de la anulación', 120);
    const r = await tx(async (c) => {
      const { rows } = await c.query('SELECT * FROM movimientos WHERE id = $1 AND evento_id = $2 FOR UPDATE', [id, E]);
      const m = rows[0];
      if (!m) throw new Fallo(404, 'Movimiento no encontrado.');
      if (m.tipo !== 'Cobro') throw new Fallo(400, 'Solo se pueden anular cobros.');
      const ya = await c.query('SELECT 1 FROM movimientos WHERE anula = $1', [id]);
      if (ya.rowCount) throw new Fallo(409, 'Ese cobro ya fue anulado.');
      const man = await manillaPara(c, E, m.cod);
      if (man.est === 'Disponible') throw new Fallo(409, `La manilla #${m.cod} ya fue devuelta y liberada; resuelve la devolución en caja.`);
      // Si después del cobro el saldo se devolvió, se traspasó o venció, la manilla puede ser de otra persona: no se le abona.
      const despues = await c.query("SELECT tipo FROM movimientos WHERE evento_id = $1 AND cod = $2 AND id > $3 AND tipo IN ('Devolución','Traspaso','Vencimiento') LIMIT 1", [E, m.cod, id]);
      if (despues.rowCount) throw new Fallo(409, `Después de este cobro la manilla #${m.cod} tuvo un movimiento de ${despues.rows[0].tipo.toLowerCase()}; no se puede anular desde aquí. Resuélvelo en caja con un ajuste.`);
      if (man.titular_t && new Date(man.titular_t) > new Date(m.t)) throw new Fallo(409, `Después de este cobro la manilla #${m.cod} se entregó a otra persona; no se puede anular desde aquí. Resuélvelo en caja con un ajuste.`);
      const monto = -Number(m.monto), cort = -Number(m.cort || 0);
      const u = await c.query('UPDATE manillas SET saldo = saldo + $3, cortesia = cortesia + $4 WHERE evento_id = $1 AND cod = $2 RETURNING saldo, cortesia', [E, m.cod, monto, cort]);
      await c.query("INSERT INTO movimientos (evento_id,tipo,cod,monto,cort,punto,op,anula,motivo) VALUES ($1,'Anulación',$2,$3,$4,$5,$6,$7,$8)",
        [E, m.cod, monto, cort, m.punto, req.u.nombre, id, motivo]);
      // Lo vendido vuelve al stock (si el producto sigue existiendo y controla stock).
      for (const d of m.detalle || []) await c.query('UPDATE productos SET stock = stock + $2 WHERE id = $1 AND stock IS NOT NULL', [d.id, d.cant]);
      await aud(req, 'Anuló un cobro', `Cobro N.º ${id} de ${aUnidades(monto)} · manilla #${m.cod} · ${m.punto} · motivo: ${motivo}`, c);
      return { cod: m.cod, devuelto: aUnidades(monto), ...saldoInfo(u.rows[0]) };
    });
    res.json(r);
  }));

  // ---------- ajustes y créditos incluidos ----------
  // Ajuste: corrige el saldo (positivo o negativo) con permiso y motivo. Queda como movimiento y en auditoría.
  app.post('/api/manillas/:cod/ajuste', puede('ajustar'), h(async (req, res) => {
    abierto(req);
    const cod = normCod(req.params.cod), E = evId(req);
    const n = Number(req.body.monto);
    if (!Number.isFinite(n) || n === 0) throw new Fallo(400, 'Ingresa el monto del ajuste (positivo suma, negativo resta).');
    const monto = Math.sign(n) * aCentavos(Math.abs(n));
    const motivo = texto(req.body.motivo, 'El motivo del ajuste', 120);
    const r = await tx(async (c) => {
      const m = await manillaPara(c, E, cod);
      if (m.est === 'Disponible') throw new Fallo(409, `La manilla #${cod} no está en uso.`);
      const s = Number(m.saldo), cs = Number(m.cortesia);
      if (monto < 0 && s + monto < 0) throw new Fallo(409, `El ajuste deja el saldo en negativo. Saldo actual: ${aUnidades(s)}.`);
      // Un ajuste negativo descuenta primero el saldo propio y luego el crédito incluido.
      const cort = monto < 0 ? -Math.max(0, -monto - (s - cs)) : 0;
      const u = await c.query('UPDATE manillas SET saldo = saldo + $3, cortesia = cortesia + $4 WHERE evento_id = $1 AND cod = $2 RETURNING saldo, cortesia', [E, cod, monto, cort]);
      const ins = await c.query("INSERT INTO movimientos (evento_id,tipo,cod,monto,cort,punto,op,motivo) VALUES ($1,'Ajuste',$2,$3,$4,'Caja',$5,$6) RETURNING id, t", [E, cod, monto, cort, req.u.nombre, motivo]);
      await aud(req, 'Ajustó saldo', `Manilla #${cod} · ${monto > 0 ? '+' : ''}${aUnidades(monto)} · ${aUnidades(s)} → ${aUnidades(u.rows[0].saldo)} · motivo: ${motivo}`, c);
      return { id: Number(ins.rows[0].id), t: new Date(ins.rows[0].t).getTime(), monto: aUnidades(monto), antes: aUnidades(s), ...saldoInfo(u.rows[0]) };
    });
    res.status(201).json({ cod, ...r });
  }));

  // Crédito incluido (cortesía o el que viene con la entrada): suma saldo que se gasta primero y no se devuelve en dinero.
  async function darCredito(c, req, cod, monto, motivo) {
    const E = evId(req);
    const u = await c.query('UPDATE manillas SET saldo = saldo + $3, cortesia = cortesia + $3 WHERE evento_id = $1 AND cod = $2 RETURNING saldo, cortesia', [E, cod, monto]);
    await c.query("INSERT INTO movimientos (evento_id,tipo,cod,monto,cort,punto,op,motivo) VALUES ($1,'Crédito',$2,$3,$3,'Caja',$4,$5)", [E, cod, monto, req.u.nombre, motivo]);
    return u.rows[0];
  }
  app.post('/api/manillas/:cod/credito', puede('ajustar'), h(async (req, res) => {
    abierto(req);
    const cod = normCod(req.params.cod), monto = aCentavos(req.body.monto);
    const motivo = texto(req.body.motivo, 'El motivo del crédito', 120);
    const r = await tx(async (c) => {
      const m = await manillaPara(c, evId(req), cod);
      if (m.est !== 'Activa') throw new Fallo(409, `La manilla #${cod} no está activa (${m.est.toLowerCase()}).`);
      const s = await darCredito(c, req, cod, monto, motivo);
      await aud(req, 'Dio crédito incluido', `Manilla #${cod} · ${aUnidades(monto)} · motivo: ${motivo}`, c);
      return { monto: aUnidades(monto), antes: aUnidades(m.saldo), ...saldoInfo(s) };
    });
    res.status(201).json({ cod, ...r });
  }));

  // ---------- configuración del evento ----------
  // Los tipos que vienen de iPass no se renombran ni se quitan aquí: el canje los busca por el nombre de la entrada.
  async function tipoNoIpass(E, nombre) {
    const r = await pool.query('SELECT 1 FROM tipos WHERE evento_id = $1 AND nombre = $2 AND ipass_id IS NOT NULL', [E, nombre]);
    if (r.rowCount) throw new Fallo(409, 'Este tipo viene de iPass: el nombre se cambia en iPass y no se puede quitar aquí.');
  }
  const ETIQ = { puntos: 'punto de consumo', tipos: 'tipo de cliente', metodos: 'método de recarga', puertas: 'puerta' };
  for (const [ruta, tabla, campo] of [['puntos', 'puntos', 'El nombre del punto'], ['tipos', 'tipos', 'El tipo'], ['metodos', 'metodos', 'El método'], ['puertas', 'puertas', 'El nombre de la puerta']]) {
    app.post(`/api/${ruta}`, puede('configurar'), h(async (req, res) => {
      const nombre = texto(req.body.nombre, campo, 40);
      const r = await pool.query(`INSERT INTO ${tabla} (evento_id, nombre) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [evId(req), nombre]);
      if (!r.rowCount) throw new Fallo(409, 'Ya existe.');
      await aud(req, `Creó ${ETIQ[ruta]}`, nombre);
      res.status(201).json({ ok: true });
    }));
    app.put(`/api/${ruta}/:nombre`, puede('configurar'), h(async (req, res) => {
      const nuevo = texto(req.body.nombre, campo, 40);
      const viejo = req.params.nombre, E = evId(req);
      if (nuevo === viejo) return res.json({ ok: true });
      if (tabla === 'tipos') await tipoNoIpass(E, viejo);
      try {
        await tx(async (c) => {
          const r = await c.query(`UPDATE ${tabla} SET nombre = $3 WHERE evento_id = $1 AND nombre = $2`, [E, viejo, nuevo]);
          if (!r.rowCount) throw new Fallo(404, 'No encontrado.');
          // Las manillas guardan el nombre del tipo: se actualizan para que conserven sus límites.
          if (tabla === 'tipos') await c.query('UPDATE manillas SET tipo = $3 WHERE evento_id = $1 AND tipo = $2', [E, viejo, nuevo]);
          // Los tipos guardan los nombres de sus puertas.
          if (tabla === 'puertas') await c.query('UPDATE tipos SET puertas = array_replace(puertas, $2, $3) WHERE evento_id = $1', [E, viejo, nuevo]);
        });
      } catch (e) {
        if (e.code === '23505') throw new Fallo(409, 'Ya existe otro con ese nombre.');
        throw e;
      }
      await aud(req, `Renombró ${ETIQ[ruta]}`, `${viejo} → ${nuevo}`);
      res.json({ ok: true });
    }));
    app.delete(`/api/${ruta}/:nombre`, puede('configurar'), h(async (req, res) => {
      if (tabla === 'tipos') await tipoNoIpass(evId(req), req.params.nombre);
      const r = await pool.query(`DELETE FROM ${tabla} WHERE evento_id = $1 AND nombre = $2`, [evId(req), req.params.nombre]);
      if (r.rowCount && tabla === 'puertas') await pool.query('UPDATE tipos SET puertas = array_remove(puertas, $2) WHERE evento_id = $1', [evId(req), req.params.nombre]);
      if (r.rowCount) await aud(req, `Quitó ${ETIQ[ruta]}`, req.params.nombre);
      res.json({ ok: true });
    }));
  }

  // Datos del punto: tipo, ubicación y si está abierto (un punto cerrado no opera).
  app.put('/api/puntos/:nombre/datos', puede('configurar'), h(async (req, res) => {
    const b = req.body || {}, E = evId(req);
    const p = (await pool.query('SELECT * FROM puntos WHERE evento_id = $1 AND nombre = $2', [E, req.params.nombre])).rows[0];
    if (!p) throw new Fallo(404, 'Punto no encontrado.');
    const tipo = b.tipo === undefined ? p.tipo : b.tipo;
    if (!TIPOS_PUNTO.includes(tipo)) throw new Fallo(400, 'Tipo de punto no válido.');
    const ubicacion = b.ubicacion === undefined ? p.ubicacion : opcional(b.ubicacion, 80);
    const ab = typeof b.abierto === 'boolean' ? b.abierto : p.abierto;
    await pool.query('UPDATE puntos SET tipo = $3, ubicacion = $4, abierto = $5 WHERE evento_id = $1 AND nombre = $2', [E, p.nombre, tipo, ubicacion, ab]);
    const cambios = [tipo !== p.tipo && 'tipo: ' + tipo, ubicacion !== p.ubicacion && 'ubicación: ' + (ubicacion || '—'), ab !== p.abierto && (ab ? 'abierto' : 'cerrado')].filter(Boolean);
    if (cambios.length) await aud(req, 'Cambió punto', `${p.nombre} · ${cambios.join(' · ')}`);
    res.json({ ok: true });
  }));
  // Operadores del punto: si un operador tiene puntos asignados, solo opera en esos.
  app.put('/api/puntos/:nombre/operadores', puede('configurar'), h(async (req, res) => {
    const E = evId(req);
    if (!Array.isArray(req.body.ids)) throw new Fallo(400, 'Indica los operadores del punto.');
    const ids = [...new Set(req.body.ids.map(String))].slice(0, 500);
    const n = await tx(async (c) => {
      const p = await c.query('SELECT 1 FROM puntos WHERE evento_id = $1 AND nombre = $2', [E, req.params.nombre]);
      if (!p.rowCount) throw new Fallo(404, 'Punto no encontrado.');
      await c.query('DELETE FROM puntos_usuarios WHERE evento_id = $1 AND punto = $2', [E, req.params.nombre]);
      // Solo operadores del evento; quedan asignados al evento si no lo estaban.
      const val = (await c.query("SELECT id, nombre FROM usuarios WHERE id = ANY($1::text[]) AND rol <> 'admin'", [ids])).rows;
      for (const u of val) {
        await c.query('INSERT INTO puntos_usuarios (evento_id, punto, usuario_id) VALUES ($1, $2, $3)', [E, req.params.nombre, u.id]);
        await c.query('INSERT INTO usuarios_eventos (usuario_id, evento_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [u.id, E]);
      }
      await aud(req, 'Asignó operadores a punto', `${req.params.nombre} · ${val.map((u) => u.nombre).join(', ') || 'ninguno'}`, c);
      return val.length;
    });
    res.json({ ok: true, n });
  }));
  // El punto existe, está abierto, es del tipo pedido y el operador puede trabajar en él.
  async function puntoPara(c, req, nombre, tipos, que) {
    const p = (await c.query('SELECT * FROM puntos WHERE evento_id = $1 AND nombre = $2', [evId(req), nombre])).rows[0];
    if (!p) throw new Fallo(400, `Ese punto de ${que} no existe.`);
    if (!tipos.includes(p.tipo)) throw new Fallo(409, `«${p.nombre}» no es un punto de ${que}.`);
    if (!p.abierto) throw new Fallo(409, `El punto «${p.nombre}» está cerrado.`);
    if (req.u.rol !== 'admin') {
      const mios = (await c.query('SELECT punto FROM puntos_usuarios WHERE evento_id = $1 AND usuario_id = $2', [evId(req), req.u.id])).rows.map((x) => x.punto);
      if (mios.length && !mios.includes(p.nombre)) throw new Fallo(403, `No estás asignado al punto «${p.nombre}».`);
    }
    return p;
  }

  // Reglas por tipo de cliente: tope de gasto diario, restricción de productos (p. ej. menores de edad)
  // y crédito incluido que recibe al activar la manilla.
  app.put('/api/tipos/:nombre/reglas', puede('configurar'), h(async (req, res) => {
    const tope = aCentavosOpc(req.body.tope);
    const restringido = !!req.body.restringido;
    const credito = req.body.credito === undefined ? null : aCentavosOpc(req.body.credito);
    const r = await pool.query('UPDATE tipos SET tope_diario = $3, restringido = $4, credito = COALESCE($5, credito) WHERE evento_id = $1 AND nombre = $2 RETURNING credito',
      [evId(req), req.params.nombre, tope, restringido, credito]);
    if (!r.rowCount) throw new Fallo(404, 'Tipo de cliente no encontrado.');
    await aud(req, 'Cambió reglas de tipo de cliente', `${req.params.nombre} · tope diario: ${tope ? aUnidades(tope) : 'sin límite'} · ${restringido ? 'con' : 'sin'} restricción de productos · crédito incluido: ${aUnidades(r.rows[0].credito)}`);
    res.json({ ok: true });
  }));

  // Accesos por tipo de cliente: puertas por las que entra e ingresos permitidos (p. ej. 4 en un festival de 4 días; 0 = sin límite).
  app.put('/api/tipos/:nombre/accesos', puede('configurar'), h(async (req, res) => {
    const E = evId(req);
    const pedidas = Array.isArray(req.body.puertas) ? [...new Set(req.body.puertas.map(String))] : [];
    const validas = (await pool.query('SELECT nombre FROM puertas WHERE evento_id = $1', [E])).rows.map((p) => p.nombre);
    const malas = pedidas.filter((p) => !validas.includes(p));
    if (malas.length) throw new Fallo(400, `Esa puerta no existe: ${malas.join(', ')}.`);
    const ing = Math.floor(Number(req.body.ingresos || 0));
    if (!(ing >= 0) || ing > 1000) throw new Fallo(400, 'Ingresos permitidos: un número entre 0 (sin límite) y 1000.');
    const dias = Array.isArray(req.body.dias) ? [...new Set(req.body.dias.map(String))].sort() : [];
    if (dias.length > 60 || dias.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d)))) throw new Fallo(400, 'Días no válidos (usa fechas AAAA-MM-DD).');
    const r = await pool.query('UPDATE tipos SET puertas = $3, ingresos = $4, dias = $5 WHERE evento_id = $1 AND nombre = $2', [E, req.params.nombre, pedidas, ing, dias]);
    if (!r.rowCount) throw new Fallo(404, 'Tipo de cliente no encontrado.');
    await aud(req, 'Cambió accesos de tipo de cliente', `${req.params.nombre} · puertas: ${pedidas.join(', ') || 'ninguna'} · ingresos: ${ing || 'sin límite'} · días: ${dias.join(', ') || 'todos'}`);
    res.json({ ok: true });
  }));

  // ---------- usuarios (generales, no por evento) ----------
  app.post('/api/usuarios', puede('configurar', false), h(async (req, res) => {
    const nombre = texto(req.body.nombre, 'El nombre', 40);
    const rol = req.body.rol;
    if (!ROLES.includes(rol)) throw new Fallo(400, 'Perfil no válido.');
    const err = A.validarClave(rol, req.body.clave);
    if (err) throw new Fallo(400, err);
    const id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await tx(async (c) => {
      await c.query('INSERT INTO usuarios (id, nombre, rol, clave_hash, doc, tel, equipo) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [id, nombre, rol, A.hashClave(String(req.body.clave)), opcional(req.body.doc, 30), opcional(req.body.tel, 30), opcional(req.body.equipo, 60)]);
      // Queda asignado a los eventos indicados; si no se indican, al evento en el que se está trabajando.
      const evs = Array.isArray(req.body.eventos) ? req.body.eventos.map(Number).filter(Boolean) : [];
      const cur = await eventoOpcional(req);
      if (!evs.length && cur) evs.push(Number(cur.id));
      if (rol === 'admin') await c.query('INSERT INTO usuarios_eventos (usuario_id, evento_id) SELECT $1, id FROM eventos', [id]);
      else if (evs.length) await c.query('INSERT INTO usuarios_eventos (usuario_id, evento_id) SELECT $1, id FROM eventos WHERE id = ANY($2::bigint[]) ON CONFLICT DO NOTHING', [id, evs]);
      await auditar(req.u.nombre, 'Creó usuario', `${nombre} · ${rol}`, c);
    });
    res.status(201).json({ id });
  }));
  // ---------- carga masiva de operadores (Excel) ----------
  // Columnas (en cualquier orden, por el título): Nombre*, Perfil*, PIN o contraseña, Documento, Teléfono, Equipo, Punto.
  const sinTilde = (x) => String(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const COLS = { nombre: ['nombre', 'operador', 'nombre completo'], rol: ['perfil', 'rol', 'cargo'], clave: ['pin', 'clave', 'contrasena', 'pin o contrasena'],
    doc: ['documento', 'doc', 'carnet', 'ci'], tel: ['telefono', 'tel', 'celular', 'whatsapp'], equipo: ['equipo', 'dispositivo', 'telefono asignado', 'pos'], punto: ['punto', 'punto de venta', 'puesto'] };
  const ALIAS_ROL = { supervisor: 'supervisor', caja: 'caja', cajero: 'caja', 'caja / recepcion': 'caja', recepcion: 'caja', punto: 'punto', 'punto de consumo': 'punto',
    barra: 'punto', barman: 'punto', mesero: 'punto', vendedor: 'punto', contador: 'contador', auditor: 'contador' };
  const claveAzar = (rol) => A.ROLES_PIN.includes(rol) ? String(crypto.randomInt(0, 1e6)).padStart(6, '0') : crypto.randomBytes(9).toString('base64url');
  app.get('/api/usuarios/plantilla', puede('configurar', false), h(async (_req, res) => {
    const buf = XLSX.escribir([
      { nombre: 'Operadores', filas: [['Nombre', 'Perfil', 'PIN o contraseña', 'Documento', 'Teléfono', 'Equipo', 'Punto'],
        ['Pepito Condori', 'Punto de consumo', '', '1234567 LP', '70000000', 'POS-01', 'Barra 1'],
        ['Ana Rojas', 'Caja', '4821', '', '', 'POS-02', '']] },
      { nombre: 'Ayuda', filas: [['Columna', 'Qué poner'], ['Nombre', 'Obligatorio. No puede repetirse.'],
        ['Perfil', 'Obligatorio: Supervisor, Caja, Punto de consumo (o Barra / Mesero / Vendedor) o Contador.'],
        ['PIN o contraseña', 'Opcional. Caja y Punto: PIN de 4 a 6 números. Supervisor y Contador: 8 caracteres o más. Si se deja vacío, el sistema genera uno.'],
        ['Documento / Teléfono', 'Opcionales.'], ['Equipo', 'Opcional: el teléfono o POS que usa (ej. POS-01).'],
        ['Punto', 'Opcional: nombre exacto de un punto del evento. El operador queda asignado a ese punto.']] },
    ]);
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', 'attachment; filename="plantilla-operadores.xlsx"');
    res.send(buf);
  }));
  app.post('/api/usuarios/importar', puede('configurar'), h(async (req, res) => {
    const E = evId(req);
    let filas;
    try { filas = XLSX.leer(Buffer.from(String(req.body.archivo || ''), 'base64')); } catch (e) { throw new Fallo(400, 'No se pudo leer el Excel: ' + e.message); }
    const ini = filas.findIndex((f) => f.some((v) => COLS.nombre.includes(sinTilde(v))));
    if (ini < 0) throw new Fallo(400, 'No encuentro la columna «Nombre». Usa la plantilla.');
    const tit = filas[ini].map(sinTilde), col = {};
    for (const [k, alias] of Object.entries(COLS)) { const i = tit.findIndex((t) => alias.includes(t)); if (i >= 0) col[k] = i; }
    if (col.rol === undefined) throw new Fallo(400, 'No encuentro la columna «Perfil».');
    const datos = filas.slice(ini + 1).filter((f) => f.some((v) => v)).slice(0, 2000);
    if (!datos.length) throw new Fallo(400, 'El Excel no tiene operadores.');
    const existentes = new Set((await pool.query('SELECT lower(nombre) AS n FROM usuarios')).rows.map((x) => x.n));
    const puntos = new Map((await pool.query('SELECT nombre FROM puntos WHERE evento_id = $1', [E])).rows.map((p) => [sinTilde(p.nombre), p.nombre]));
    const vistos = new Set();
    const L = datos.map((f, i) => {
      const v = (k) => (col[k] === undefined ? '' : String(f[col[k]] ?? '').trim());
      const errores = [], nombre = v('nombre').slice(0, 40), rol = ALIAS_ROL[sinTilde(v('rol'))];
      if (!nombre) errores.push('Falta el nombre');
      else if (existentes.has(nombre.toLowerCase())) errores.push('Ya existe un usuario con ese nombre');
      else if (vistos.has(nombre.toLowerCase())) errores.push('Nombre repetido en el archivo');
      vistos.add(nombre.toLowerCase());
      if (!rol) errores.push(v('rol') ? `Perfil «${v('rol')}» no válido` : 'Falta el perfil');
      let clave = v('clave'), generada = false;
      if (clave && rol) { const e = A.validarClave(rol, clave); if (e) errores.push(e); }
      if (!clave && rol) { clave = claveAzar(rol); generada = true; }
      let punto = '';
      if (v('punto')) { punto = puntos.get(sinTilde(v('punto'))) || ''; if (!punto) errores.push(`El punto «${v('punto')}» no existe en este evento`); }
      return { fila: ini + i + 2, nombre, rol: rol || v('rol'), clave, generada, doc: v('doc').slice(0, 30), tel: v('tel').slice(0, 30), equipo: v('equipo').slice(0, 60), punto, errores };
    });
    const conError = L.filter((x) => x.errores.length).length;
    // Vista previa: nunca devuelve las claves escritas en el archivo.
    const vista = L.map(({ clave, ...x }) => x);
    if (!req.body.confirmar || conError) return res.json({ filas: vista, conError, creados: 0 });
    // Todo o nada.
    const cred = await tx(async (c) => {
      const out = [];
      for (const x of L) {
        const id = 'u' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
        await c.query('INSERT INTO usuarios (id, nombre, rol, clave_hash, doc, tel, equipo) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, x.nombre, x.rol, A.hashClave(x.clave), x.doc, x.tel, x.equipo]);
        await c.query('INSERT INTO usuarios_eventos (usuario_id, evento_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, E]);
        if (x.punto) await c.query('INSERT INTO puntos_usuarios (evento_id, punto, usuario_id) VALUES ($1, $2, $3)', [E, x.punto, id]);
        out.push({ nombre: x.nombre, rol: x.rol, punto: x.punto, equipo: x.equipo, clave: x.generada ? x.clave : null });
      }
      await aud(req, 'Importó operadores', `${L.length} operadores desde Excel`, c);
      return out;
    });
    res.status(201).json({ filas: vista, conError: 0, creados: cred.length, credenciales: cred });
  }));

  // Editar nombre o perfil de un usuario. Si pasa de PIN a contraseña (o al revés), debe recibir una clave nueva.
  app.put('/api/usuarios/:id', puede('configurar', false), h(async (req, res) => {
    const { rows } = await pool.query('SELECT * FROM usuarios WHERE id = $1', [req.params.id]);
    const u = rows[0];
    if (!u) throw new Fallo(404, 'Usuario no encontrado.');
    const nombre = req.body.nombre === undefined ? u.nombre : texto(req.body.nombre, 'El nombre', 40);
    const rol = req.body.rol === undefined ? u.rol : req.body.rol;
    if (!ROLES.includes(rol)) throw new Fallo(400, 'Perfil no válido.');
    if (u.id === 'u1' && rol !== 'admin') throw new Fallo(400, 'El administrador principal no puede cambiar de perfil.');
    const cambiaTipo = A.ROLES_PIN.includes(u.rol) !== A.ROLES_PIN.includes(rol);
    const extra = { doc: req.body.doc === undefined ? u.doc : opcional(req.body.doc, 30), tel: req.body.tel === undefined ? u.tel : opcional(req.body.tel, 30), equipo: req.body.equipo === undefined ? u.equipo : opcional(req.body.equipo, 60) };
    await pool.query(`UPDATE usuarios SET nombre = $2, rol = $3, doc = $4, tel = $5, equipo = $6${cambiaTipo ? ', clave_hash = NULL' : ''} WHERE id = $1`, [u.id, nombre, rol, extra.doc, extra.tel, extra.equipo]);
    if (rol !== u.rol) await pool.query('DELETE FROM sesiones WHERE usuario_id = $1', [u.id]);
    if (rol === 'admin') await pool.query('INSERT INTO usuarios_eventos (usuario_id, evento_id) SELECT $1, id FROM eventos ON CONFLICT DO NOTHING', [u.id]);
    // Eventos asignados (opcional): reemplaza la lista.
    if (Array.isArray(req.body.eventos) && rol !== 'admin') {
      const evs = req.body.eventos.map(Number).filter(Boolean);
      await tx(async (c) => {
        await c.query('DELETE FROM usuarios_eventos WHERE usuario_id = $1', [u.id]);
        await c.query('INSERT INTO usuarios_eventos (usuario_id, evento_id) SELECT $1, id FROM eventos WHERE id = ANY($2::bigint[])', [u.id, evs]);
        await c.query('UPDATE sesiones SET evento_id = NULL WHERE usuario_id = $1 AND NOT (evento_id = ANY($2::bigint[]))', [u.id, evs]);
      });
    }
    await auditar(req.u.nombre, 'Editó usuario', `${u.nombre} · ${u.rol} → ${nombre} · ${rol}${cambiaTipo ? ' (debe recibir clave nueva)' : ''}`);
    res.json({ ok: true, requiereClave: cambiaTipo });
  }));
  // Asignar o cambiar la contraseña / PIN de un usuario (también desbloquea).
  app.put('/api/usuarios/:id/clave', puede('configurar', false), h(async (req, res) => {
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
  app.delete('/api/usuarios/:id', puede('configurar', false), h(async (req, res) => {
    if (req.params.id === 'u1') throw new Fallo(400, 'El administrador principal no se puede quitar.');
    const r = await pool.query('DELETE FROM usuarios WHERE id = $1 RETURNING nombre, rol', [req.params.id]);
    if (r.rows[0]) await auditar(req.u.nombre, 'Quitó usuario', `${r.rows[0].nombre} · ${r.rows[0].rol}`);
    res.json({ ok: true });
  }));

  // Marca (general) y, del evento en uso: moneda, monto máximo por cobro y políticas de cierre.
  app.put('/api/config', puede('configurar', false), h(async (req, res) => {
    const b = req.body || {};
    const delEvento = b.moneda !== undefined || b.limCobro !== undefined || b.pol;
    if (delEvento) {
      const ev = await eventoRequerido(req);
      if (b.moneda !== undefined) {
        const m = texto(b.moneda, 'La moneda', 5);
        await pool.query('UPDATE eventos SET moneda = $2 WHERE id = $1', [ev.id, m]);
        await aud(req, 'Cambió la moneda', m);
      }
      if (b.limCobro !== undefined) {
        const v = aCentavosOpc(b.limCobro);
        await pool.query('UPDATE eventos SET lim_cobro = $2 WHERE id = $1', [ev.id, v]);
        await aud(req, 'Cambió el monto máximo por cobro', v ? String(aUnidades(v)) : 'sin límite');
      }
      if (b.pol) {
        for (const k of ['devolver', 'mantener', 'cerrar']) {
          if (typeof b.pol[k] === 'boolean') {
            await pool.query(`UPDATE eventos SET pol_${k} = $2 WHERE id = $1`, [ev.id, b.pol[k]]);
            await aud(req, 'Cambió la política de cierre', `${k}: ${b.pol[k] ? 'permitido' : 'no permitido'}`);
          }
        }
      }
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
    res.json({ ok: true });
  }));

  // Borra todos los datos de todos los eventos y deja un evento vacío.
  app.post('/api/reset', puede('configurar', false), h(async (req, res) => {
    const real = (await pool.query('SELECT nombre FROM eventos e WHERE NOT prueba AND EXISTS (SELECT 1 FROM movimientos m WHERE m.evento_id = e.id) LIMIT 1')).rows[0];
    if (real) throw new Fallo(409, `No se puede borrar todo: «${real.nombre}» es un evento real con movimientos.`);
    await tx(async (c) => {
      await c.query('TRUNCATE movimientos, manillas, puntos_usuarios, productos, puntos, tipos, metodos, turnos, usuarios_eventos RESTART IDENTITY');
      await c.query("DELETE FROM usuarios WHERE id NOT IN ('u1','u2','u3','u4','u5')");
      await c.query('UPDATE sesiones SET evento_id = NULL');
      await c.query('DELETE FROM eventos');
      await c.query('ALTER SEQUENCE eventos_id_seq RESTART');
      await c.query(`UPDATE config SET moneda='Bs', pol_devolver=TRUE, pol_mantener=TRUE, pol_cerrar=TRUE, lim_cobro=0,
        marca_nombre=DEFAULT, marca_lema=DEFAULT, marca_color=DEFAULT, marca_logo=NULL WHERE id = 1`);
      const ev = (await c.query(`INSERT INTO eventos (prueba, nombre, abrio, secreto) VALUES (TRUE, 'Evento inicial', $1,
        md5(random()::text || clock_timestamp()::text) || md5(clock_timestamp()::text || random()::text)) RETURNING id`, [req.u.nombre])).rows[0].id;
      await c.query('INSERT INTO usuarios_eventos (usuario_id, evento_id) SELECT id, $1 FROM usuarios', [ev]);
      await c.query('UPDATE sesiones SET evento_id = $1', [ev]);
      await auditar(req.u.nombre, 'Borró todos los datos', 'Eventos, manillas, movimientos, puntos, productos, tipos, métodos, turnos y marca', c);
    });
    res.json({ ok: true });
  }));

  // Registro de auditoría (más reciente primero): lo del evento en uso y lo general.
  app.get('/api/auditoria', puede('reportes'), h(async (req, res) => {
    const { rows } = await pool.query('SELECT id, t, usuario, accion, detalle FROM auditoria WHERE evento_id = $1 OR evento_id IS NULL ORDER BY id DESC LIMIT 500', [evId(req)]);
    res.json(rows.map((a) => ({ ...a, id: Number(a.id), t: new Date(a.t).getTime() })));
  }));

  // Ficha de una manilla con su historial completo.
  app.get('/api/manillas/:cod', h(async (req, res) => {
    const u = await usuario(req);
    if (![...PERMISOS.manillas, ...PERMISOS.reportes].includes(u.rol)) throw new Fallo(403, 'Tu perfil no tiene permiso para esta acción.');
    const ev = await eventoRequerido(req), E = Number(ev.id);
    const cod = normCod(req.params.cod);
    const m = await pool.query('SELECT cod, est, cli, doc, tel, tipo, saldo, cortesia, chip, entrada FROM manillas WHERE evento_id = $1 AND cod = $2', [E, cod]);
    if (!m.rows[0]) throw new Fallo(404, 'Esa manilla no está registrada en este evento.');
    const mv = await pool.query('SELECT id, t, tipo, monto, cort, punto, op, met, motivo, anula, detalle FROM movimientos WHERE evento_id = $1 AND cod = $2 ORDER BY id DESC LIMIT 500', [E, cod]);
    res.json({
      ...m.rows[0], ...saldoInfo(m.rows[0]), clave: claveDe(ev, cod), moneda: ev.moneda,
      movs: mv.rows.map(fmtMov),
    });
  }));

  // ---------- manillas ----------
  app.post('/api/manillas/registrar', puede('manillas'), h(async (req, res) => {
    const d = Math.floor(Number(req.body.desde)), n = Math.floor(Number(req.body.cantidad));
    if (!(d >= 1) || !(n >= 1) || n > 5000) throw new Fallo(400, 'Indica un código inicial y una cantidad entre 1 y 5.000.');
    const cods = Array.from({ length: n }, (_, i) => pad(d + i));
    const r = await pool.query('INSERT INTO manillas (evento_id, cod) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING', [evId(req), cods]);
    res.status(201).json({ creadas: r.rowCount, desde: cods[0], hasta: cods[cods.length - 1] });
  }));

  // ---------- carga de manillas por Excel ----------
  // Cada caja de manillas trae su Excel: Código* (el impreso en la manilla), Chip (número de serie NFC, opcional) y Tipo (opcional).
  // Se pueden subir varios archivos: cada uno se suma a los anteriores. Es todo o nada por archivo.
  const COLS_M = { cod: ['codigo', 'cod', 'manilla', 'numero', 'n', 'nro', 'codigo de manilla'], chip: ['chip', 'uid', 'serie', 'numero de serie', 'nfc', 'tag', 'id nfc'],
    tipo: ['tipo', 'tipo de cliente', 'sector', 'seccion', 'categoria', 'acceso'] };
  app.get('/api/plantilla-manillas', puede('manillas'), h(async (_req, res) => {
    const buf = XLSX.escribir([
      { nombre: 'Manillas', filas: [['Código', 'Chip', 'Tipo'], ['000001', '04A1B2C3D4E580', 'General'], ['000002', '04A1B2C3D4E581', 'VIP'], ['000003', '', 'Menores']] },
      { nombre: 'Ayuda', filas: [['Columna', 'Qué poner'], ['Código', 'Obligatorio. El número impreso en la manilla. No puede repetirse en el evento.'],
        ['Chip', 'Opcional. Número de serie del chip NFC (hexadecimal, viene de fábrica). Si lo pones, la app reconoce la manilla al acercarla sin vincularla a mano.'],
        ['Tipo', 'Opcional. Tipo de cliente (General, VIP, Menores…). Si no existe en el evento, se crea. Define sus límites y por qué puertas entra.']] },
    ]);
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', 'attachment; filename="plantilla-manillas.xlsx"');
    res.send(buf);
  }));
  app.post('/api/manillas/importar', puede('manillas'), h(async (req, res) => {
    const E = evId(req);
    let filas;
    try { filas = XLSX.leer(Buffer.from(String(req.body.archivo || ''), 'base64')); } catch (e) { throw new Fallo(400, 'No se pudo leer el Excel: ' + e.message); }
    const ini = filas.findIndex((f) => f.some((v) => COLS_M.cod.includes(sinTilde(v))));
    if (ini < 0) throw new Fallo(400, 'No encuentro la columna «Código». Usa la plantilla.');
    const tit = filas[ini].map(sinTilde), col = {};
    for (const [k, alias] of Object.entries(COLS_M)) { const i = tit.findIndex((t) => alias.includes(t)); if (i >= 0) col[k] = i; }
    const datos = filas.slice(ini + 1).filter((f) => f.some((v) => String(v ?? '').trim()));
    if (!datos.length) throw new Fallo(400, 'El Excel no tiene manillas.');
    if (datos.length > 20000) throw new Fallo(400, 'Máximo 20.000 manillas por archivo.');
    const lote = opcional(req.body.lote || req.body.nombre, 60);
    const ya = await pool.query('SELECT cod, chip FROM manillas WHERE evento_id = $1', [E]);
    const codsYa = new Set(ya.rows.map((m) => m.cod)), chipsYa = new Set(ya.rows.map((m) => m.chip).filter(Boolean));
    const tipos = new Map((await pool.query('SELECT nombre FROM tipos WHERE evento_id = $1', [E])).rows.map((t) => [sinTilde(t.nombre), t.nombre]));
    const nuevosTipos = new Map(), vCod = new Set(), vChip = new Set();
    const L = datos.map((f, i) => {
      const v = (k) => (col[k] === undefined ? '' : String(f[col[k]] ?? '').trim());
      const errores = [];
      let cod = '';
      try { cod = normCod(v('cod')); } catch (e) { errores.push(v('cod') ? 'Código no válido' : 'Falta el código'); }
      if (cod && codsYa.has(cod)) errores.push('Ya está registrada en este evento');
      else if (cod && vCod.has(cod)) errores.push('Código repetido en el archivo');
      if (cod) vCod.add(cod);
      let chip = null;
      if (v('chip')) {
        try { chip = normChip(v('chip')); } catch { errores.push('Chip no válido (debe ser hexadecimal, 8 a 20 caracteres)'); }
        if (chip && chipsYa.has(chip)) errores.push('Ese chip ya está en otra manilla');
        else if (chip && vChip.has(chip)) errores.push('Chip repetido en el archivo');
        if (chip) vChip.add(chip);
      }
      let tipo = '';
      if (v('tipo')) {
        const k = sinTilde(v('tipo'));
        tipo = tipos.get(k) || nuevosTipos.get(k) || v('tipo').slice(0, 40);
        if (!tipos.has(k)) nuevosTipos.set(k, tipo);
      }
      return { fila: ini + i + 2, cod, chip, tipo, errores };
    });
    const conError = L.filter((x) => x.errores.length).length;
    const resumen = { filas: L.slice(0, 500), total: L.length, conError, tiposNuevos: [...nuevosTipos.values()] };
    if (!req.body.confirmar || conError) return res.json({ ...resumen, creadas: 0 });
    await tx(async (c) => {
      for (const t of nuevosTipos.values()) await c.query('INSERT INTO tipos (evento_id, nombre) VALUES ($1, $2) ON CONFLICT DO NOTHING', [E, t]);
      for (let i = 0; i < L.length; i += 1000) {
        const p = L.slice(i, i + 1000);
        await c.query(`INSERT INTO manillas (evento_id, cod, chip, tipo, lote) SELECT $1, x.cod, x.chip, x.tipo, $5
          FROM unnest($2::text[], $3::text[], $4::text[]) AS x(cod, chip, tipo)`, [E, p.map((x) => x.cod), p.map((x) => x.chip), p.map((x) => x.tipo), lote]);
      }
      await aud(req, 'Importó manillas', `${L.length} manillas desde Excel${lote ? ' · ' + lote : ''}${nuevosTipos.size ? ' · tipos nuevos: ' + [...nuevosTipos.values()].join(', ') : ''}`, c);
    });
    res.status(201).json({ ...resumen, creadas: L.length });
  }));

  // Datos del titular: nombre, documento y teléfono (todos opcionales).
  const titular = (b) => ({ cli: opcional(b.cli, 80), doc: opcional(b.doc, 30), tel: opcional(b.tel, 30) });

  // Activar: entrega la manilla a una persona. Si su tipo de cliente tiene crédito incluido, se acredita.
  // Entrega una manilla disponible a una persona. Si su tipo de cliente tiene crédito incluido, se acredita.
  async function activarManilla(c, req, cod, t, tipo, entrada = null) {
    const E = evId(req);
    const m = await manillaPara(c, E, cod);
    if (m.est !== 'Disponible') throw new Fallo(409, `La manilla #${cod} está ${m.est.toLowerCase()}.`);
    // Si la manilla ya trae su tipo (cargado por Excel), se respeta.
    tipo = tipo || m.tipo || '';
    let credito = 0;
    if (tipo) {
      const tp = (await c.query('SELECT credito FROM tipos WHERE evento_id = $1 AND nombre = $2', [E, tipo])).rows[0];
      if (!tp) throw new Fallo(400, 'Ese tipo de cliente no existe en este evento.');
      credito = Number(tp.credito);
    }
    if (entrada) {
      const ya = (await c.query('SELECT cod FROM manillas WHERE evento_id = $1 AND entrada = $2', [E, entrada])).rows[0];
      if (ya) throw new Fallo(409, `Esa entrada ya se canjeó por la manilla #${ya.cod}.`);
    }
    await c.query("UPDATE manillas SET est='Activa', titular_t=now(), cli=$3, doc=$4, tel=$5, tipo=$6, entrada=$7 WHERE evento_id = $1 AND cod = $2", [E, cod, t.cli, t.doc, t.tel, tipo, entrada]);
    const s = credito > 0 ? await darCredito(c, req, cod, credito, `Crédito incluido (${tipo})`) : { saldo: 0, cortesia: 0 };
    await aud(req, entrada ? 'Canjeó entrada iPass' : 'Activó manilla', `#${cod}${t.cli ? ' · ' + t.cli : ''}${tipo ? ' · ' + tipo : ''}${entrada ? ' · entrada ' + entrada : ''}${credito ? ' · crédito incluido ' + aUnidades(credito) : ''}`, c);
    return saldoInfo(s);
  }
  app.post('/api/manillas/:cod/activar', puede('manillas'), h(async (req, res) => {
    abierto(req);
    const cod = normCod(req.params.cod);
    const r = await tx((c) => activarManilla(c, req, cod, titular(req.body), opcional(req.body.tipo, 40)));
    res.json({ cod, ...r });
  }));

  // Canje: la entrada de iPass (QR) se cambia por una manilla. iPass confirma la entrada y da el titular.
  // Consulta una entrada antes de canjearla (no la usa): la app la muestra para que la cajera confirme que leyó la correcta.
  app.get('/api/entradas/consultar', puede('manillas'), h(async (req, res) => {
    const E = evId(req);
    let leido = String(req.query.codigo ?? '').trim();
    const tk = /^TK1\.([^.]+)\./.exec(leido);
    if (tk) leido = tk[1];
    if (!leido || leido.length > 300) throw new Fallo(400, 'Lee o escribe el código de la entrada.');
    let codigo, tipo = null, titular = '';
    if (req.ev.ipass_id) {
      const r = await pedirIpass(`/api/integracion/cashless/entradas/${encodeURIComponent(leido)}?evento=${encodeURIComponent(req.ev.ipass_id)}`);
      const b = r.body || {};
      if (r.status === 404 || (r.status === 200 && b.valida === false)) throw new Fallo(409, `Entrada no válida: ${String(b.motivo || 'no existe en iPass').slice(0, 80)}.`);
      if (r.status !== 200 || b.valida !== true || !b.codigo) throw new Fallo(502, 'iPass respondió algo inesperado. Intenta de nuevo.');
      codigo = String(b.codigo).slice(0, 60); tipo = b.tipoEntrada || null; titular = String(b.titular?.nombre || '').slice(0, 80);
    } else {
      const e = (await pool.query('SELECT codigo, tipo, titular FROM entradas WHERE evento_id = $1 AND upper(codigo) = upper($2)', [E, leido])).rows[0];
      if (!e) throw new Fallo(409, 'Entrada no válida: no está en la lista de entradas de este evento.');
      codigo = e.codigo; tipo = e.tipo || null; titular = e.titular || '';
    }
    const ya = (await pool.query('SELECT cod FROM manillas WHERE evento_id = $1 AND entrada = $2', [E, codigo])).rows[0];
    res.json({ leido, codigo, tipo, titular, canjeada: ya ? ya.cod : null });
  }));

  app.post('/api/manillas/:cod/canjear', puede('manillas'), h(async (req, res) => {
    abierto(req);
    const cod = normCod(req.params.cod), E = evId(req);
    if (!req.ev.ipass_id) return res.json(await canjeLocal(req, cod));
    // El QR de iPass trae un token firmado «TK1.<código>.<firma>»: se consulta por el código del medio.
    let leido = String(req.body.entrada ?? '').trim();
    const tk = /^TK1\.([^.]+)\./.exec(leido);
    if (tk) leido = tk[1];
    if (!leido || leido.length > 300) throw new Fallo(400, 'Lee o escribe el código de la entrada.');
    const r = await pedirIpass(`/api/integracion/cashless/entradas/${encodeURIComponent(leido)}?evento=${encodeURIComponent(req.ev.ipass_id)}`);
    const b = r.body || {};
    if (r.status === 404 || (r.status === 200 && b.valida === false)) throw new Fallo(409, `Entrada no válida: ${String(b.motivo || 'no existe en iPass').slice(0, 80)}.`);
    if (r.status !== 200 || b.valida !== true || !b.codigo) throw new Fallo(502, 'iPass respondió algo inesperado. Intenta de nuevo.');
    const entrada = String(b.codigo).slice(0, 60);
    const t = { cli: opcional(b.titular?.nombre, 80), doc: opcional(b.titular?.doc, 30), tel: '' };
    const out = await tx(async (c) => {
      let tipo = opcional(req.body.tipo, 40) || null;
      // El tipo que trae la manilla desde el Excel manda sobre el tipo de entrada de iPass.
      if (!tipo) tipo = (await c.query('SELECT tipo FROM manillas WHERE evento_id = $1 AND cod = $2', [E, cod])).rows[0]?.tipo || null;
      if (!tipo && b.tipoEntrada) {
        const tp = await c.query('SELECT nombre FROM tipos WHERE evento_id = $1 AND lower(nombre) = lower($2)', [E, String(b.tipoEntrada)]);
        tipo = tp.rows[0]?.nombre || null;
      }
      return { tipo, ...(await activarManilla(c, req, cod, t, tipo, entrada)) };
    });
    res.json({ cod, ...t, entrada, tipoEntrada: b.tipoEntrada || null, ...out });
  }));

  // Canje sin iPass: la entrada debe estar en la lista cargada por Excel (ticketera externa o entradas propias).
  async function canjeLocal(req, cod) {
    const E = evId(req);
    const leido = String(req.body.entrada ?? '').trim();
    if (!leido || leido.length > 300) throw new Fallo(400, 'Lee o escribe el código de la entrada.');
    const e = (await pool.query('SELECT codigo, tipo, titular FROM entradas WHERE evento_id = $1 AND upper(codigo) = upper($2)', [E, leido])).rows[0];
    if (!e) throw new Fallo(409, 'Entrada no válida: no está en la lista de entradas de este evento.');
    const t = { cli: e.titular, doc: '', tel: '' };
    const out = await tx(async (c) => {
      let tipo = opcional(req.body.tipo, 40) || (await c.query('SELECT tipo FROM manillas WHERE evento_id = $1 AND cod = $2', [E, cod])).rows[0]?.tipo || e.tipo || '';
      if (tipo) tipo = (await c.query('SELECT nombre FROM tipos WHERE evento_id = $1 AND lower(nombre) = lower($2)', [E, tipo])).rows[0]?.nombre || '';
      return { tipo: tipo || null, ...(await activarManilla(c, req, cod, t, tipo, e.codigo)) };
    });
    return { cod, ...t, entrada: e.codigo, tipoEntrada: e.tipo || null, ...out };
  }

  // Lista de entradas por Excel (Código*, Tipo, Titular). Se suman archivo por archivo.
  app.get('/api/plantilla-entradas', puede('manillas'), h(async (_req, res) => {
    const buf = XLSX.escribir([
      { nombre: 'Entradas', filas: [['Código', 'Tipo', 'Titular'], ['VT-0001', 'General', 'Juan Pérez'], ['VT-0002', 'VIP', '']] },
      { nombre: 'Ayuda', filas: [['Columna', 'Qué poner'], ['Código', 'Obligatorio. El código o QR de la entrada (de la ticketera o propio). No puede repetirse.'],
        ['Tipo', 'Opcional. Tipo de cliente que recibe la manilla al canjear (si la manilla no trae uno).'], ['Titular', 'Opcional. Nombre de la persona.']] },
    ]);
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', 'attachment; filename="plantilla-entradas.xlsx"');
    res.send(buf);
  }));
  app.post('/api/entradas/importar', puede('manillas'), h(async (req, res) => {
    const E = evId(req);
    if (req.ev.ipass_id) throw new Fallo(409, 'Este evento está enlazado con iPass: las entradas se validan en iPass.');
    let filas;
    try { filas = XLSX.leer(Buffer.from(String(req.body.archivo || ''), 'base64')); } catch (e) { throw new Fallo(400, 'No se pudo leer el Excel: ' + e.message); }
    const C = { cod: ['codigo', 'cod', 'entrada', 'qr', 'codigo de entrada', 'ticket'], tipo: ['tipo', 'sector', 'seccion', 'categoria', 'tipo de entrada'], titular: ['titular', 'nombre', 'cliente', 'asistente'] };
    const ini = filas.findIndex((f) => f.some((v) => C.cod.includes(sinTilde(v))));
    if (ini < 0) throw new Fallo(400, 'No encuentro la columna «Código». Usa la plantilla.');
    const tit = filas[ini].map(sinTilde), col = {};
    for (const [k, alias] of Object.entries(C)) { const i = tit.findIndex((t) => alias.includes(t)); if (i >= 0) col[k] = i; }
    const datos = filas.slice(ini + 1).filter((f) => f.some((v) => String(v ?? '').trim()));
    if (!datos.length) throw new Fallo(400, 'El Excel no tiene entradas.');
    if (datos.length > 50000) throw new Fallo(400, 'Máximo 50.000 entradas por archivo.');
    const ya = new Set((await pool.query('SELECT upper(codigo) AS c FROM entradas WHERE evento_id = $1', [E])).rows.map((x) => x.c));
    const vistos = new Set();
    const L = datos.map((f, i) => {
      const v = (k) => (col[k] === undefined ? '' : String(f[col[k]] ?? '').trim());
      const errores = [], codigo = v('cod').slice(0, 300), k = codigo.toUpperCase();
      if (!codigo) errores.push('Falta el código');
      else if (ya.has(k)) errores.push('Ya está cargada');
      else if (vistos.has(k)) errores.push('Repetida en el archivo');
      vistos.add(k);
      return { fila: ini + i + 2, codigo, tipo: v('tipo').slice(0, 40), titular: v('titular').slice(0, 80), errores };
    });
    const conError = L.filter((x) => x.errores.length).length;
    const resumen = { filas: L.slice(0, 500), total: L.length, conError };
    if (!req.body.confirmar || conError) return res.json({ ...resumen, creadas: 0 });
    const lote = opcional(req.body.lote, 60);
    await tx(async (c) => {
      for (let i = 0; i < L.length; i += 1000) {
        const p = L.slice(i, i + 1000);
        await c.query(`INSERT INTO entradas (evento_id, codigo, tipo, titular, lote) SELECT $1, x.c, x.t, x.n, $5
          FROM unnest($2::text[], $3::text[], $4::text[]) AS x(c, t, n)`, [E, p.map((x) => x.codigo), p.map((x) => x.tipo), p.map((x) => x.titular), lote]);
      }
      await aud(req, 'Importó entradas', `${L.length} entradas desde Excel${lote ? ' · ' + lote : ''}`, c);
    });
    res.status(201).json({ ...resumen, creadas: L.length });
  }));

  // Corregir los datos del titular (misma persona).
  app.put('/api/manillas/:cod/titular', puede('manillas'), h(async (req, res) => {
    const cod = normCod(req.params.cod), E = evId(req), t = titular(req.body);
    await tx(async (c) => {
      const m = await manillaPara(c, E, cod);
      if (m.est === 'Disponible') throw new Fallo(409, `La manilla #${cod} no está en uso.`);
      await c.query('UPDATE manillas SET cli=$3, doc=$4, tel=$5 WHERE evento_id = $1 AND cod = $2', [E, cod, t.cli, t.doc, t.tel]);
      await aud(req, 'Editó titular', `#${cod} · ${m.cli || '—'} → ${t.cli || '—'}`, c);
    });
    res.json({ cod, ...t });
  }));

  // Reasignar: la manilla pasa a otra persona (con su saldo). Queda registrado quién era el titular anterior.
  app.post('/api/manillas/:cod/reasignar', puede('manillas'), h(async (req, res) => {
    abierto(req);
    const cod = normCod(req.params.cod), E = evId(req), t = titular(req.body);
    if (!t.cli) throw new Fallo(400, 'Falta el nombre de la nueva persona.');
    const motivo = texto(req.body.motivo, 'El motivo de la reasignación', 120);
    const tipo = opcional(req.body.tipo, 40) || null;
    const r = await tx(async (c) => {
      const m = await manillaPara(c, E, cod);
      if (m.est !== 'Activa') throw new Fallo(409, `Solo se reasigna una manilla activa (está ${m.est.toLowerCase()}).`);
      if (tipo) {
        const ok = await c.query('SELECT 1 FROM tipos WHERE evento_id = $1 AND nombre = $2', [E, tipo]);
        if (!ok.rowCount) throw new Fallo(400, 'Ese tipo de cliente no existe en este evento.');
      }
      await c.query('UPDATE manillas SET titular_t=now(), cli=$3, doc=$4, tel=$5, tipo=COALESCE($6, tipo) WHERE evento_id = $1 AND cod = $2', [E, cod, t.cli, t.doc, t.tel, tipo]);
      await aud(req, 'Reasignó manilla', `#${cod} · de ${m.cli || 'sin nombre'}${m.doc ? ' (' + m.doc + ')' : ''} a ${t.cli}${t.doc ? ' (' + t.doc + ')' : ''} · saldo ${aUnidades(m.saldo)} · motivo: ${motivo}`, c);
      return { anterior: m.cli, saldo: aUnidades(m.saldo) };
    });
    res.json({ cod, ...t, ...r });
  }));

  // ---------- chip NFC ----------
  // La app lee el número de serie del chip y lo traduce al código de la manilla del evento.
  const normChip = (v) => {
    const s = String(v ?? '').toUpperCase().replace(/[^0-9A-F]/g, '');
    if (s.length < 8 || s.length > 20) throw new Fallo(400, 'Número de chip no válido.');
    return s;
  };
  async function operaChip(req) {
    const u = await usuario(req);
    if (!OPERA_CHIP.includes(u.rol)) throw new Fallo(403, 'Tu perfil no tiene permiso para esta acción.');
    return eventoRequerido(req);
  }
  async function manillaDeChip(c, E, uid) {
    const m = (await c.query('SELECT * FROM manillas WHERE evento_id = $1 AND chip = $2 FOR UPDATE', [E, uid])).rows[0];
    if (!m) throw new Fallo(404, 'Este chip no está vinculado a ninguna manilla de este evento. Vincúlalo en caja.');
    return m;
  }
  // Compara lo que trae el chip con el servidor y da el saldo real de la manilla:
  // - el chip puede llevar operaciones hechas sin internet que aún no llegan aquí: su saldo manda, y se le suma lo que
  //   el chip todavía no conoce (recargas, cobros o ajustes hechos sin la manilla en la mano);
  // - un chip vacío, de formato anterior, de antes de una baja o recién activado se graba de cero con lo del servidor.
  async function conciliarChip(c, ev, m, uid, hex, forzar = false) {
    const E = Number(ev.id), servidor = { saldo: Number(m.saldo), cont: m.chip_cont, gastado: 0, dia: 0 };
    if (forzar) return servidor;
    const propio = hex && eventoDeBloque(hex) === E;
    const d = propio ? leerBloque(hex, claveChip(ev.secreto), uid) : null;
    if (propio && !d) throw new Fallo(409, 'Los datos del chip no son válidos (modificados o copiados de otro chip).', { chip: 'invalido' });
    if (!d || d.cod !== m.cod) {
      if (m.chip_t && m.est !== 'Disponible') throw new Fallo(409, `El chip de la manilla #${m.cod} está vacío, pero ya tenía saldo grabado. Un supervisor o la caja debe volver a grabarlo desde «Leer manilla».`, { chip: 'vacio', cod: m.cod });
      return servidor;
    }
    if (masViejo(d.cont, m.chip_cont)) throw new Fallo(409, `El chip de la manilla #${m.cod} trae datos más viejos que los últimos registrados (posible copia). Revísala con un supervisor.`, { chip: 'copia', cod: m.cod });
    const baja = m.baja_t ? Math.floor(new Date(m.baja_t).getTime() / 1000) : null;
    if (d.ver < 3 || (baja != null && d.t < baja) || (d.est === 'Disponible') !== (m.est === 'Disponible')) return { ...servidor, cont: d.cont };
    const x = (await c.query('SELECT COALESCE(SUM(monto), 0) AS suma FROM movimientos WHERE evento_id = $1 AND cod = $2 AND id > $3 AND NOT chip', [E, m.cod, d.mov])).rows[0];
    return { saldo: Math.max(0, d.saldo + Number(x.suma)), cont: d.cont, gastado: d.gastado, dia: d.dia };
  }
  const gastadoHoy = async (c, E, cod, zona) => Number((await c.query(`SELECT COALESCE(SUM(-monto),0) AS g FROM movimientos WHERE evento_id = $1 AND cod = $2 AND tipo IN ('Cobro','Anulación')
    AND t >= (date_trunc('day', now() AT TIME ZONE $3) AT TIME ZONE $3)`, [E, cod, zona])).rows[0].g);
  // Lo que la app debe dejar grabado en el chip (montos en centavos). La app lo firma y sube el contador en 1.
  async function datosParaChip(c, ev, cod, saldo, leido) {
    const E = Number(ev.id), zona = (await c.query('SELECT zona FROM config WHERE id = 1')).rows[0].zona;
    const m = (await c.query(`SELECT m.est, COALESCE(t.tope_diario, 0) AS tope, COALESCE(t.restringido, FALSE) AS restringido,
        (SELECT COALESCE(MAX(id), 0) FROM movimientos WHERE evento_id = $1 AND cod = $2) AS hasta, (now() AT TIME ZONE $3)::date - DATE '1970-01-01' AS dia
      FROM manillas m LEFT JOIN tipos t ON t.evento_id = m.evento_id AND t.nombre = m.tipo WHERE m.evento_id = $1 AND m.cod = $2`, [E, cod, zona])).rows[0];
    const hoy = await gastadoHoy(c, E, cod, zona);
    return { cod, est: m.est, saldo: Math.max(0, saldo), cont: leido.cont, mov: Number(m.hasta), restringido: m.restringido, tope: Number(m.tope),
      dia: m.dia, gastado: Math.max(0, hoy, leido.dia === m.dia ? leido.gastado : 0) };
  }
  // La app avisa que el chip quedó grabado: con qué contador y hasta qué movimiento refleja.
  async function chipGrabado(c, E, cod, b) {
    const cont = Math.floor(Number(b.cont)), mov = Math.floor(Number(b.mov)) || 0;
    if (!(cont >= 0 && cont <= 0xFFFF)) return;
    const m = (await c.query('SELECT chip_cont FROM manillas WHERE evento_id = $1 AND cod = $2', [E, cod])).rows[0];
    await c.query('UPDATE manillas SET chip_cont = $3, chip_t = now(), chip_mov = GREATEST(chip_mov, $4) WHERE evento_id = $1 AND cod = $2', [E, cod, masViejo(cont, m.chip_cont) ? m.chip_cont : cont, mov]);
  }

  // Leer una manilla con internet: su ficha corta y, en «chip», lo que debe quedar grabado.
  // forzar: vuelve a grabar el chip con el saldo del servidor (chip vacío, recién vinculado o recién canjeado).
  app.post('/api/chip/leer', h(async (req, res) => {
    const ev = await operaChip(req), E = Number(ev.id), uid = normChip(req.body.uid), forzar = req.body.forzar === true;
    if (forzar && !PERMISOS.manillas.includes(req.u.rol)) throw new Fallo(403, 'Tu perfil no puede volver a grabar un chip.');
    res.json(await tx(async (c) => {
      const m = await manillaDeChip(c, E, uid);
      const leido = await conciliarChip(c, ev, m, uid, req.body.bloque, forzar);
      if (forzar && m.chip_t && m.est === 'Activa') await aud(req, 'Volvió a grabar un chip', `Manilla #${m.cod} · saldo ${aUnidades(m.saldo)}`, c);
      return { cod: m.cod, est: m.est, tipo: m.tipo, cli: req.u.rol === 'punto' ? undefined : m.cli, ...saldoInfo(m), moneda: ev.moneda, chip: await datosParaChip(c, ev, m.cod, leido.saldo, leido) };
    }));
  }));
  app.post('/api/chip/grabado', h(async (req, res) => {
    const ev = await operaChip(req), E = Number(ev.id);
    await tx(async (c) => { const m = await manillaDeChip(c, E, normChip(req.body.uid)); await chipGrabado(c, E, m.cod, req.body); });
    res.json({ ok: true });
  }));

  app.get('/api/chip/:uid', h(async (req, res) => {
    const u = await usuario(req);
    if (![...PERMISOS.cobrar, ...PERMISOS.recargar, ...PERMISOS.manillas].includes(u.rol)) throw new Fallo(403, 'Tu perfil no tiene permiso para esta acción.');
    const ev = await eventoRequerido(req);
    const { rows } = await pool.query('SELECT cod, est, cli, tipo, saldo, cortesia FROM manillas WHERE evento_id = $1 AND chip = $2', [ev.id, normChip(req.params.uid)]);
    if (!rows[0]) throw new Fallo(404, 'Este chip no está vinculado a ninguna manilla de este evento. Vincúlalo en caja.');
    const m = rows[0];
    // El perfil Punto de consumo no ve el nombre del cliente.
    res.json({ cod: m.cod, est: m.est, tipo: m.tipo, cli: u.rol === 'punto' ? undefined : m.cli, ...saldoInfo(m), moneda: ev.moneda });
  }));
  app.post('/api/manillas/:cod/chip', puede('manillas'), h(async (req, res) => {
    const cod = normCod(req.params.cod), chip = normChip(req.body.uid), E = evId(req);
    await tx(async (c) => {
      const m = await manillaPara(c, E, cod);
      const otra = await c.query('SELECT cod FROM manillas WHERE evento_id = $1 AND chip = $2 AND cod <> $3', [E, chip, cod]);
      if (otra.rowCount) throw new Fallo(409, `Ese chip ya está vinculado a la manilla #${otra.rows[0].cod}.`);
      if (m.chip && m.chip !== chip && !req.body.reemplazar) throw new Fallo(409, `La manilla #${cod} ya tiene otro chip vinculado.`);
      await c.query('UPDATE manillas SET chip = $3, chip_t = CASE WHEN chip = $3 THEN chip_t END WHERE evento_id = $1 AND cod = $2', [E, cod, chip]);
      await aud(req, 'Vinculó un chip', `Manilla #${cod} · chip ${chip}`, c);
    });
    res.json({ cod, chip });
  }));

  // Eliminar una manilla (solo administrador): borra también sus movimientos, así que cambian reportes y caja.
  app.delete('/api/manillas/:cod', puede('configurar'), h(async (req, res) => {
    const cod = normCod(req.params.cod), E = evId(req);
    const r = await tx(async (c) => {
      const m = await manillaPara(c, E, cod);
      if (!req.ev.prueba && (await c.query('SELECT 1 FROM movimientos WHERE evento_id = $1 AND cod = $2 LIMIT 1', [E, cod])).rowCount) throw new Fallo(409, `La manilla #${cod} tiene movimientos y este es un evento real: no se borra. Usa devolver, cerrar o un ajuste.`);
      const n = (await c.query('SELECT count(*)::int AS n FROM movimientos WHERE evento_id = $1 AND cod = $2', [E, cod])).rows[0].n;
      await c.query("SELECT set_config('cashless.eliminar_manilla', 'si', true)");
      await c.query('DELETE FROM movimientos WHERE evento_id = $1 AND cod = $2', [E, cod]);
      await c.query("SELECT set_config('cashless.eliminar_manilla', '', true)");
      await c.query('DELETE FROM manillas WHERE evento_id = $1 AND cod = $2', [E, cod]);
      await aud(req, 'Eliminó manilla', `#${cod} · ${m.est} · saldo ${aUnidades(Number(m.saldo))} · ${n} movimiento(s) borrado(s)`, c);
      return { cod, movimientos: n };
    });
    res.json(r);
  }));

  // Borrar solo los datos: la manilla queda como recién cargada (mismo código, chip y lote), Disponible, sin cliente,
  // tipo, entrada (que queda libre para volver a canjearse), saldo ni movimientos. Solo administrador.
  app.post('/api/manillas/:cod/reiniciar', puede('configurar'), h(async (req, res) => {
    const cod = normCod(req.params.cod), E = evId(req);
    const r = await tx(async (c) => {
      const m = await manillaPara(c, E, cod);
      if (!req.ev.prueba && (await c.query('SELECT 1 FROM movimientos WHERE evento_id = $1 AND cod = $2 LIMIT 1', [E, cod])).rowCount) throw new Fallo(409, `La manilla #${cod} tiene movimientos y este es un evento real: no se borra. Usa devolver, cerrar o un ajuste.`);
      const n = (await c.query('SELECT count(*)::int AS n FROM movimientos WHERE evento_id = $1 AND cod = $2', [E, cod])).rows[0].n;
      await c.query("SELECT set_config('cashless.eliminar_manilla', 'si', true)");
      await c.query('DELETE FROM movimientos WHERE evento_id = $1 AND cod = $2', [E, cod]);
      await c.query("SELECT set_config('cashless.eliminar_manilla', '', true)");
      await c.query("UPDATE manillas SET est = 'Disponible', cli = '', doc = '', tel = '', tipo = '', saldo = 0, cortesia = 0, entrada = NULL, baja_t = now(), chip_t = NULL WHERE evento_id = $1 AND cod = $2", [E, cod]);
      await aud(req, 'Borró datos de manilla', `#${cod} · estaba ${m.est} · saldo ${aUnidades(Number(m.saldo))}${m.entrada ? ' · entrada ' + m.entrada + ' liberada' : ''} · ${n} movimiento(s) borrado(s)`, c);
      return { cod, movimientos: n, entrada: m.entrada || null };
    });
    res.json(r);
  }));

  app.post('/api/manillas/:cod/bloquear', puede('manillas'), h(async (req, res) => {
    const cod = normCod(req.params.cod), E = evId(req);
    await tx(async (c) => {
      const m = await manillaPara(c, E, cod);
      if (m.est !== 'Activa') throw new Fallo(409, `Solo se puede bloquear una manilla activa.`);
      await c.query("UPDATE manillas SET est='Bloqueada', baja_t=now() WHERE evento_id = $1 AND cod = $2", [E, cod]);
      await aud(req, 'Bloqueó manilla', `#${cod}${req.body.motivo ? ' · ' + opcional(req.body.motivo, 120) : ''}`, c);
    });
    res.json({ cod });
  }));

  // Desbloquear: la manilla apareció y vuelve a usarse con su saldo.
  app.post('/api/manillas/:cod/desbloquear', puede('manillas'), h(async (req, res) => {
    abierto(req);
    const cod = normCod(req.params.cod), E = evId(req);
    await tx(async (c) => {
      const m = await manillaPara(c, E, cod);
      if (m.est !== 'Bloqueada') throw new Fallo(409, 'Solo se puede desbloquear una manilla bloqueada.');
      await c.query("UPDATE manillas SET est='Activa', baja_t=NULL WHERE evento_id = $1 AND cod = $2", [E, cod]);
      await aud(req, 'Desbloqueó manilla', `#${cod}`, c);
    });
    res.json({ cod });
  }));

  app.post('/api/manillas/:cod/liberar', puede('manillas'), h(async (req, res) => {
    const cod = normCod(req.params.cod), E = evId(req);
    await tx(async (c) => {
      const m = await manillaPara(c, E, cod);
      if (m.est !== 'Cerrada') throw new Fallo(409, 'Solo se puede liberar una manilla cerrada.');
      if (Number(m.saldo) > 0) throw new Fallo(409, 'La manilla tiene saldo: devuélvelo antes de liberarla.');
      if (Number(m.saldo) < 0) throw new Fallo(409, 'La manilla tiene saldo negativo: falta subir una recarga o hace falta un ajuste.');
      await c.query("UPDATE manillas SET est='Disponible', cli='', doc='', tel='', tipo='', saldo=0, cortesia=0, baja_t=now() WHERE evento_id = $1 AND cod = $2", [E, cod]);
    });
    res.json({ cod });
  }));

  // Reponer una manilla perdida o dañada: la nueva recibe titular, saldo y crédito incluido.
  app.post('/api/manillas/:cod/reponer', puede('manillas'), h(async (req, res) => {
    abierto(req);
    const vieja = normCod(req.params.cod), nueva = normCod(req.body.nueva), E = evId(req);
    if (vieja === nueva) throw new Fallo(400, 'La nueva manilla debe ser otra.');
    const r = await tx(async (c) => {
      // Bloquear en orden fijo para evitar bloqueos cruzados.
      const [a, b] = [vieja, nueva].sort();
      const ma = await manillaPara(c, E, a), mb = await manillaPara(c, E, b);
      const o = a === vieja ? ma : mb, n = a === vieja ? mb : ma;
      if (o.est !== 'Bloqueada') throw new Fallo(409, 'Primero bloquea la manilla perdida.');
      if (n.est !== 'Disponible') throw new Fallo(409, 'La nueva manilla debe estar disponible.');
      const s = Number(o.saldo), cs = Number(o.cortesia);
      // La entrada de iPass pasa a la manilla nueva (primero se libera de la vieja: es única por evento).
      await c.query("UPDATE manillas SET est='Cerrada', saldo=0, cortesia=0, entrada=NULL, baja_t=now() WHERE evento_id = $1 AND cod = $2", [E, vieja]);
      await c.query("UPDATE manillas SET est='Activa', titular_t=now(), cli=$3, doc=$4, tel=$5, tipo=$6, saldo=$7, cortesia=$8, entrada=$9 WHERE evento_id = $1 AND cod = $2", [E, nueva, o.cli, o.doc, o.tel, o.tipo, s, cs, o.entrada]);
      if (s !== 0) {
        await c.query("INSERT INTO movimientos (evento_id,tipo,cod,monto,cort,punto,op) VALUES ($1,'Traspaso',$2,$3,$4,'Caja',$5),($1,'Traspaso',$6,$7,$8,'Caja',$5)",
          [E, vieja, -s, -cs, req.u.nombre, nueva, s, cs]);
      }
      await aud(req, 'Repuso manilla', `#${vieja} → #${nueva} · saldo ${aUnidades(s)}`, c);
      return { saldo: aUnidades(s), cortesia: aUnidades(cs) };
    });
    res.json({ nueva, ...r });
  }));

  // ---------- dinero ----------
  // Hay dos formas de registrar una recarga o un cobro:
  // - normal: el servidor decide. Si algo no cumple, se rechaza y no pasa nada.
  // - hecha sin internet (offline): el chip ya cambió y el producto o el dinero ya se entregó. Se registra siempre que se
  //   pueda, y lo que no cumplió alguna regla queda como incidencia para revisar. Si no se puede registrar, también.
  const esOffline = (b) => b.offline === true || b.chip === true;
  async function manillaDelPedido(c, x, b, off) {
    const E = evId(x);
    if (!off && b.uid) return manillaDeChip(c, E, normChip(b.uid));
    return manillaPara(c, E, normCod(b.cod));
  }
  // Hora en que se hizo: la que manda la app si es razonable (hasta 7 días atrás).
  function horaHecho(b) {
    const t = Number(b.t), ahora = Date.now() / 1000;
    return t > ahora - 7 * 86400 && t < ahora + 300 ? new Date(Math.min(t, ahora) * 1000) : new Date();
  }
  // Lo que impide registrar una operación hecha sin internet: la manilla ya no es de la misma persona o su saldo ya se entregó.
  function offlinePosible(x, m, hecho) {
    if (x.ev.vencido) throw new Fallo(409, 'El saldo del evento ya venció.');
    if (!['Activa', 'Bloqueada'].includes(m.est)) throw new Fallo(409, `La manilla #${m.cod} está ${m.est.toLowerCase()}: su saldo ya se devolvió o se traspasó.`);
    if (m.titular_t && hecho.getTime() < new Date(m.titular_t).getTime() - 60000) throw new Fallo(409, `La operación es de antes de entregar la manilla #${m.cod} a su titular actual.`);
  }
  async function guardarIncidencia(c, x, ruta, b, registrada, motivo, cod, monto) {
    await c.query(`INSERT INTO incidencias (evento_id, hecho_t, idem, ruta, registrada, cod, monto, punto, usuario_id, op, equipo, motivo, datos)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT DO NOTHING`,
      [evId(x), horaHecho(b), b.idem ? String(b.idem).slice(0, 80) : null, ruta, registrada, cod ?? opcional(b.cod, 20), monto, opcional(b.punto, 40), x.u.id, x.u.nombre,
        opcional(b.equipo, 40), String(motivo).slice(0, 500), JSON.stringify(b)]);
  }
  const montoSeguro = (b) => {
    const n = Math.round(Number(b.monto ?? (Array.isArray(b.items) ? b.items.reduce((a, i) => a + Number(i?.precio || 0) * Number(i?.cant || 0), 0) : 0)) * 100);
    return Number.isFinite(n) && Math.abs(n) < 1e12 ? n : 0;
  };
  // Reintento de algo ya registrado: se devuelve el mismo resultado. El mismo identificador con otros datos es un error.
  async function yaRegistrada(c, x, tipo, idem, cod, monto, off, b, reglas) {
    const prev = (await c.query('SELECT id, t, cod, monto, met, evento_id, chip FROM movimientos WHERE idem = $1 AND tipo = $2', [idem, tipo])).rows[0];
    if (!prev) return null;
    const p = Math.abs(Number(prev.monto));
    if (Number(prev.evento_id) !== evId(x) || prev.cod !== cod || p !== monto) throw new Fallo(409, 'Ese identificador ya se usó en otra operación.');
    const s = (await c.query('SELECT saldo, cortesia, chip_mov FROM manillas WHERE evento_id = $1 AND cod = $2', [prev.evento_id, prev.cod])).rows[0];
    if (off && !prev.chip) {
      // Se registró aquí pero la respuesta no llegó, y la app lo hizo en el chip: se marca para no aplicarlo dos veces.
      await c.query('UPDATE movimientos SET chip = TRUE WHERE id = $1', [prev.id]);
      if (Number(s.chip_mov) >= Number(prev.id)) reglas.push('El chip pudo aplicar esta operación dos veces (se cortó la respuesta). Compara el saldo del chip con el del servidor.');
      await chipGrabado(c, evId(x), prev.cod, b);
    }
    const saldo = Number(s.saldo);
    return { repetido: true, cod: prev.cod, id: Number(prev.id), t: new Date(prev.t).getTime(), monto: aUnidades(p), metodo: prev.met || undefined, antes: aUnidades(saldo - Number(prev.monto)), ...saldoInfo(s) };
  }
  // Ejecuta una recarga o un cobro y, si fue sin internet, deja las incidencias que correspondan.
  async function registrarOperacion(x, ruta, b, fn) {
    const off = esOffline(b);
    if (b.evento != null && Number(b.evento) !== evId(x)) throw new Fallo(409, 'Esta operación es de otro evento.', { elegirEvento: true });
    try {
      return await tx(async (c) => {
        const reglas = [];
        const r = await fn(c, off, (msg) => { if (!off) throw new Fallo(409, msg); reglas.push(msg); }, reglas);
        if (reglas.length) await guardarIncidencia(c, x, ruta, b, true, reglas.join(' '), r.cod, Math.round(r.monto * 100));
        return { ...r, incidencia: reglas.length ? reglas.join(' ') : undefined };
      });
    } catch (e) {
      const negocio = e instanceof Fallo || e.code === '23514';
      if (!off || x.reintento || !negocio) throw e;
      const motivo = e instanceof Fallo ? e.message : 'Operación no válida para el saldo.';
      await guardarIncidencia(pool, x, ruta, b, false, motivo, null, montoSeguro(b));
      return { noRegistrada: motivo };
    }
  }

  function hacerRecarga(x, b) {
    const E = evId(x), idem = b.idem ? String(b.idem).slice(0, 80) : null;
    return registrarOperacion(x, 'recargas', b, async (c, off, regla, reglas) => {
      const monto = aCentavos(b.monto), metodo = texto(b.metodo, 'El método de recarga', 40);
      const m = await manillaDelPedido(c, x, b, off), cod = m.cod;
      const prev = idem ? await yaRegistrada(c, x, 'Recarga', idem, cod, monto, off, b, reglas) : null;
      if (prev) return prev;
      if (x.ev.fin) { if (off) regla('El evento ya estaba cerrado.'); else abierto(x); }
      const ok = await c.query('SELECT 1 FROM metodos WHERE evento_id = $1 AND nombre = $2', [E, metodo]);
      if (!ok.rowCount) { if (off) regla(`El método «${metodo}» ya no existe.`); else throw new Fallo(400, 'Ese método de recarga no existe.'); }
      // Punto de recarga opcional (si no se indica, queda como "Caja").
      let pr = 'Caja', turno = null;
      if (b.punto) {
        pr = texto(b.punto, 'El punto', 40);
        try { pr = (await puntoPara(c, x, pr, ['recarga'], 'recarga')).nombre; } catch (e) { if (!off) throw e; regla(e.message); }
      }
      try { turno = await turnoRequerido(c, x); } catch (e) { if (!off) throw e; regla('Se recargó sin un turno de caja abierto: este dinero no está en ningún arqueo.'); }
      const hecho = off ? horaHecho(b) : null; // null: la hora de la base
      let leido = null;
      if (off) {
        offlinePosible(x, m, hecho);
        if (m.est === 'Bloqueada') regla('La manilla estaba bloqueada.');
      } else {
        if (m.est !== 'Activa') throw new Fallo(409, `La manilla #${cod} no está activa (${m.est.toLowerCase()}).`);
        if (b.uid) leido = await conciliarChip(c, x.ev, m, normChip(b.uid), b.bloque);
      }
      const u = await c.query('UPDATE manillas SET saldo = saldo + $3 WHERE evento_id = $1 AND cod = $2 RETURNING saldo, cortesia', [E, cod, monto]);
      const ins = await c.query("INSERT INTO movimientos (evento_id,tipo,cod,monto,punto,op,met,turno_id,idem,chip,t) VALUES ($1,'Recarga',$2,$3,$8,$4,$5,$6,$7,$9,COALESCE($10::timestamptz, now())) RETURNING id, t", [E, cod, monto, x.u.nombre, metodo, turno ? turno.id : null, idem, pr, off, hecho]);
      if (off) await chipGrabado(c, E, cod, b);
      return { cod, id: Number(ins.rows[0].id), t: new Date(ins.rows[0].t).getTime(), monto: aUnidades(monto), metodo, antes: aUnidades(leido ? leido.saldo : m.saldo), ...saldoInfo(u.rows[0]),
        chip: leido ? await datosParaChip(c, x.ev, cod, leido.saldo + monto, leido) : undefined };
    });
  }
  // 201: registrada. 202: no se pudo registrar y quedó como incidencia (solo las hechas sin internet).
  const responder = (res, r) => res.status(r.noRegistrada ? 202 : 201).json(r);
  app.post('/api/recargas', puede('recargar'), h(async (req, res) => responder(res, await hacerRecarga(req, req.body))));

  function hacerCobro(x, b) {
    const E = evId(x), idem = b.idem ? String(b.idem).slice(0, 80) : null;
    return registrarOperacion(x, 'cobros', b, async (c, off, regla, reglas) => {
      const punto = texto(b.punto, 'El punto de venta', 40), bajos = [];
      // Con productos, el servidor calcula el total con los precios guardados (no confía en el monto enviado).
      // Sin internet vale el precio con el que se cobró: es lo que salió del chip.
      let monto, detalle = null;
      const restringidos = [], avisos = [];
      if (Array.isArray(b.items) && b.items.length) {
        const pedidos = new Map(), enviados = new Map();
        for (const it of b.items.slice(0, 50)) {
          const id = Number(it.id), cant = Math.floor(Number(it.cant));
          if (!id || !(cant >= 1) || cant > 999) throw new Fallo(400, 'Cantidad de producto no válida.');
          pedidos.set(id, (pedidos.get(id) || 0) + cant); enviados.set(id, it);
        }
        const { rows } = await c.query('SELECT id, nombre, precio, restringido FROM productos WHERE evento_id = $1 AND punto = $2 AND id = ANY($3::bigint[])', [E, punto, [...pedidos.keys()]]);
        const hay = new Map(rows.map((p) => [Number(p.id), p]));
        monto = 0; detalle = [];
        for (const [id, cant] of pedidos) {
          const p = hay.get(id), e = enviados.get(id);
          let precio = p ? Number(p.precio) : null;
          if (off && Number(e.precio) > 0) {
            const cobrado = aCentavos(e.precio);
            if (p && cobrado !== precio) avisos.push(`Se cobró «${p.nombre}» a ${aUnidades(cobrado)} y su precio ahora es ${aUnidades(precio)}.`);
            precio = cobrado;
          }
          if (precio == null) throw new Fallo(400, 'Algún producto no existe en este punto de venta.');
          if (!p) avisos.push(`El producto «${opcional(e.nombre, 40) || id}» ya no existe en este punto.`);
          if (p && p.restringido) restringidos.push(p.nombre);
          detalle.push({ id, nombre: p ? p.nombre : opcional(e.nombre, 40) || 'Producto', cant, precio: aUnidades(precio) });
          monto += precio * cant;
        }
      } else monto = aCentavos(b.monto);

      const m = await manillaDelPedido(c, x, b, off), cod = m.cod;
      const prev = idem ? await yaRegistrada(c, x, 'Cobro', idem, cod, monto, off, b, reglas) : null;
      if (prev) return prev;
      avisos.forEach(regla);
      if (x.ev.fin) { if (off) regla('El evento ya estaba cerrado.'); else abierto(x); }
      try { await puntoPara(c, x, punto, ['venta'], 'venta'); } catch (e) { if (!off) throw e; regla(e.message); }
      const hecho = off ? horaHecho(b) : null; // null: la hora de la base
      let leido = null;
      if (off) {
        offlinePosible(x, m, hecho);
        if (m.est === 'Bloqueada') regla('La manilla estaba bloqueada.');
        if (b.uid && m.chip && normChip(b.uid) !== m.chip) regla('El chip que pagó no es el vinculado a esta manilla.');
      } else {
        if (m.est !== 'Activa') throw new Fallo(409, `Manilla #${cod} ${m.est.toLowerCase()}.`);
        if (x.ev.solo_manilla && !b.uid) throw new Fallo(409, 'En este evento solo se cobra acercando la manilla, no escribiendo su número.');
        if (b.uid) leido = await conciliarChip(c, x.ev, m, normChip(b.uid), b.bloque);
        const disponible = leido ? leido.saldo : Number(m.saldo);
        if (disponible < monto) throw new Fallo(409, `Saldo insuficiente. Saldo: ${aUnidades(disponible)}.`);
      }
      // Límites configurables: monto máximo por cobro, productos restringidos y tope diario por tipo de cliente.
      const zona = (await c.query('SELECT zona FROM config WHERE id = 1')).rows[0].zona;
      const lim = Number(x.ev.lim_cobro), limOff = Number(x.ev.off_cobro);
      if (lim > 0 && monto > lim) regla(`Supera el monto máximo por cobro (${aUnidades(lim)}).`);
      else if (off && limOff > 0 && monto > limOff) regla(`Supera el monto máximo por cobro sin internet (${aUnidades(limOff)}).`);
      const tp = m.tipo ? (await c.query('SELECT tope_diario, restringido FROM tipos WHERE evento_id = $1 AND nombre = $2', [E, m.tipo])).rows[0] : null;
      if (tp && tp.restringido && restringidos.length) regla(`Producto no permitido para clientes ${m.tipo}: ${restringidos.join(', ')}.`);
      // Con monto libre no se sabe qué se compra: si el punto vende productos restringidos, un cliente restringido debe pagar eligiendo productos.
      if (tp && tp.restringido && !detalle) {
        const hay = await c.query('SELECT 1 FROM productos WHERE evento_id = $1 AND punto = $2 AND restringido LIMIT 1', [E, punto]);
        if (hay.rowCount) regla(`Este punto vende productos restringidos: a clientes ${m.tipo} se les cobra eligiendo los productos, no con monto libre.`);
      }
      if (tp && Number(tp.tope_diario) > 0) {
        const queda = Number(tp.tope_diario) - await gastadoHoy(c, E, cod, zona);
        if (monto > queda) regla(`Supera el tope diario de ${aUnidades(tp.tope_diario)} para clientes ${m.tipo}. Hoy le queda ${aUnidades(Math.max(0, queda))}.`);
      }
      // Stock: se bloquean los productos y se descuenta lo vendido (sin stock definido = sin control).
      if (detalle) {
        const st = await c.query('SELECT id, nombre, stock FROM productos WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [detalle.map((d) => d.id)]);
        const cant = (id) => detalle.find((d) => d.id === Number(id)).cant;
        const sin = st.rows.filter((p) => p.stock != null && p.stock < cant(p.id));
        if (sin.length) regla('Sin stock suficiente: ' + sin.map((p) => `${p.nombre} (quedan ${p.stock})`).join(', ') + '.');
        for (const p of st.rows) {
          if (p.stock == null) continue;
          const q = (await c.query('UPDATE productos SET stock = GREATEST(0, stock - $2) WHERE id = $1 RETURNING stock, stock_min', [p.id, cant(p.id)])).rows[0];
          // Avisa una sola vez: cuando esta venta cruza el mínimo (o lo agota).
          const min = q.stock_min ?? 0;
          if (q.stock <= min && p.stock > min) {
            bajos.push({ nombre: p.nombre, stock: q.stock });
            await c.query("INSERT INTO auditoria (usuario, accion, detalle, evento_id) VALUES ('Sistema', 'Alerta de stock', $1, $2)", [`${punto} · ${p.nombre}: quedan ${q.stock}${q.stock_min != null ? ' (mínimo ' + q.stock_min + ')' : ''}`, E]);
          }
        }
      }
      // El crédito incluido se gasta primero.
      const cort = Math.min(Number(m.cortesia), monto);
      const u = await c.query('UPDATE manillas SET saldo = saldo - $3, cortesia = cortesia - $4 WHERE evento_id = $1 AND cod = $2 RETURNING saldo, cortesia', [E, cod, monto, cort]);
      const ins = await c.query("INSERT INTO movimientos (evento_id,tipo,cod,monto,cort,punto,op,idem,detalle,chip,t) VALUES ($1,'Cobro',$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10::timestamptz, now())) RETURNING id, t",
        [E, cod, -monto, -cort, punto, x.u.nombre, idem, detalle ? JSON.stringify(detalle) : null, off, hecho]);
      if (off) await chipGrabado(c, E, cod, b);
      return { cod, id: Number(ins.rows[0].id), t: new Date(ins.rows[0].t).getTime(), monto: aUnidades(monto), detalle, antes: aUnidades(leido ? leido.saldo : m.saldo), stockBajo: bajos, ...saldoInfo(u.rows[0]),
        chip: leido ? await datosParaChip(c, x.ev, cod, leido.saldo - monto, leido) : undefined };
    });
  }
  app.post('/api/cobros', puede('cobrar'), h(async (req, res) => responder(res, await hacerCobro(req, req.body))));

  // ---------- incidencias del modo sin internet ----------
  app.get('/api/incidencias', puede('reportes'), h(async (req, res) => {
    const { rows } = await pool.query('SELECT * FROM incidencias WHERE evento_id = $1 ORDER BY (revisado_t IS NULL) DESC, id DESC LIMIT 500', [evId(req)]);
    const neg = await pool.query('SELECT cod, cli, saldo FROM manillas WHERE evento_id = $1 AND saldo < 0 ORDER BY saldo', [evId(req)]);
    res.json({
      lista: rows.map((i) => ({ id: Number(i.id), t: new Date(i.hecho_t || i.t).getTime(), subio: new Date(i.t).getTime(), ruta: i.ruta, registrada: i.registrada, cod: i.cod, monto: aUnidades(i.monto), punto: i.punto,
        op: i.op, equipo: i.equipo, motivo: i.motivo, revisado: i.revisado_t ? new Date(i.revisado_t).getTime() : null, reviso: i.reviso, nota: i.nota })),
      negativas: neg.rows.map((m) => ({ cod: m.cod, cli: m.cli, saldo: aUnidades(m.saldo) })),
    });
  }));
  // La app avisa de algo que no es una operación: p. ej. un cobro cancelado cuando el chip ya pudo haber cambiado.
  app.post('/api/incidencias', h(async (req, res) => {
    await operaChip(req);
    const b = req.body;
    if (b.evento != null && Number(b.evento) !== evId(req)) throw new Fallo(409, 'Este aviso es de otro evento.', { elegirEvento: true });
    await guardarIncidencia(pool, req, 'aviso', b, false, texto(b.motivo, 'El motivo', 300), b.cod ? normCod(b.cod) : null, montoSeguro(b));
    res.status(201).json({ ok: true });
  }));
  app.post('/api/incidencias/:id/revisar', puede('ajustar'), h(async (req, res) => {
    const nota = texto(req.body.nota, 'La nota de la revisión', 200);
    const r = await pool.query('UPDATE incidencias SET revisado_t = now(), reviso = $3, nota = $4 WHERE id = $1 AND evento_id = $2 AND revisado_t IS NULL RETURNING cod, motivo', [Number(req.params.id) || 0, evId(req), req.u.nombre, nota]);
    if (!r.rowCount) throw new Fallo(409, 'Esa incidencia no existe o ya se revisó.');
    await aud(req, 'Revisó una incidencia', `#${r.rows[0].cod || '—'} · ${r.rows[0].motivo.slice(0, 120)} · ${nota}`);
    res.json({ ok: true });
  }));
  // Volver a intentar una operación que no se pudo registrar (p. ej. tras registrar la manilla que faltaba).
  app.post('/api/incidencias/:id/registrar', puede('ajustar'), h(async (req, res) => {
    const i = (await pool.query('SELECT * FROM incidencias WHERE id = $1 AND evento_id = $2 AND revisado_t IS NULL AND NOT registrada', [Number(req.params.id) || 0, evId(req)])).rows[0];
    const hacer = i && { recargas: hacerRecarga, cobros: hacerCobro }[i.ruta];
    if (!hacer) throw new Fallo(409, 'Esa incidencia no se puede registrar desde aquí.');
    const u = (await pool.query('SELECT id, nombre, rol FROM usuarios WHERE id = $1', [i.usuario_id])).rows[0] || { id: '', nombre: i.op, rol: 'punto' };
    const r = await hacer({ u, ev: req.ev, reintento: true }, i.datos);
    await pool.query("UPDATE incidencias SET revisado_t = now(), reviso = $2, nota = 'Registrada desde el panel' WHERE id = $1", [i.id, req.u.nombre]);
    await aud(req, 'Registró una operación pendiente', `#${r.cod} · ${r.monto} · ${i.ruta}`);
    res.json(r);
  }));

  // Cierre de cuenta. Al devolver, solo el saldo propio vuelve en dinero; el crédito incluido vence.
  app.post('/api/cierre/:cod', puede('cerrar'), h(async (req, res) => {
    abierto(req);
    const cod = normCod(req.params.cod), accion = req.body.accion, E = evId(req), ev = req.ev;
    const r = await tx(async (c) => {
      const m = await manillaPara(c, E, cod);
      // Una manilla cerrada que conservó saldo todavía se puede devolver.
      const cerradaConSaldo = m.est === 'Cerrada' && accion === 'devolver' && Number(m.saldo) > 0;
      if (m.est !== 'Activa' && !cerradaConSaldo) throw new Fallo(409, `La manilla #${cod} está ${m.est.toLowerCase()}.`);
      const s = Number(m.saldo), cs = Number(m.cortesia), propio = s - cs;
      if (s < 0 && (accion === 'devolver' || accion === 'devolver-sin-liberar')) throw new Fallo(409, 'La manilla tiene saldo negativo: falta subir una recarga hecha sin internet o hace falta un ajuste.');
      if (accion === 'devolver-sin-liberar') {
        if (!ev.pol_devolver) throw new Fallo(403, 'La devolución de saldo está desactivada.');
        if (propio <= 0) throw new Fallo(409, 'No hay saldo propio para devolver.');
        const turno = await turnoRequerido(c, req);
        await c.query("INSERT INTO movimientos (evento_id,tipo,cod,monto,punto,op,turno_id) VALUES ($1,'Devolución',$2,$3,'Caja',$4,$5)", [E, cod, -propio, req.u.nombre, turno ? turno.id : null]);
        await c.query("UPDATE manillas SET saldo = cortesia WHERE evento_id = $1 AND cod = $2", [E, cod]);
        return {
          mensaje: `Se devolvieron ${aUnidades(propio)}. La manilla sigue activa.` + (cs > 0 ? ` Conserva ${aUnidades(cs)} de crédito incluido.` : ' Queda en 0.'),
          devuelto: aUnidades(propio),
        };
      }
      if (accion === 'devolver') {
        if (!ev.pol_devolver) throw new Fallo(403, 'La devolución de saldo está desactivada.');
        const turno = propio > 0 ? await turnoRequerido(c, req) : null;
        if (propio > 0) await c.query("INSERT INTO movimientos (evento_id,tipo,cod,monto,punto,op,turno_id) VALUES ($1,'Devolución',$2,$3,'Caja',$4,$5)", [E, cod, -propio, req.u.nombre, turno ? turno.id : null]);
        if (cs > 0) await c.query("INSERT INTO movimientos (evento_id,tipo,cod,monto,cort,punto,op,motivo) VALUES ($1,'Vencimiento',$2,$3,$3,'Caja',$4,'El crédito incluido no se devuelve en dinero')", [E, cod, -cs, req.u.nombre]);
        await c.query("UPDATE manillas SET est='Disponible', cli='', doc='', tel='', tipo='', saldo=0, cortesia=0, baja_t=now() WHERE evento_id = $1 AND cod = $2", [E, cod]);
        return {
          mensaje: 'Saldo devuelto. La manilla quedó disponible.' + (cs > 0 ? ` El crédito incluido (${aUnidades(cs)}) no se devuelve.` : ''),
          devuelto: aUnidades(propio), cortesiaVencida: aUnidades(cs),
        };
      }
      if (accion === 'mantener') {
        if (!ev.pol_mantener) throw new Fallo(403, 'Mantener saldo está desactivado.');
        return { mensaje: 'Saldo guardado para la próxima visita.' };
      }
      if (accion === 'cerrar') {
        if (!ev.pol_cerrar) throw new Fallo(403, 'Cerrar manillas está desactivado.');
        await c.query("UPDATE manillas SET est='Cerrada', baja_t=now() WHERE evento_id = $1 AND cod = $2", [E, cod]);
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
    const punto = texto(req.body.punto, 'El punto de venta', 40), E = evId(req);
    const nombre = texto(req.body.nombre, 'El nombre del producto', 40);
    const precio = aCentavos(req.body.precio);
    const stock = leerStock(req.body.stock), stockMin = leerStock(req.body.stockMin);
    const ok = await pool.query('SELECT 1 FROM puntos WHERE evento_id = $1 AND nombre = $2', [E, punto]);
    if (!ok.rowCount) throw new Fallo(400, 'Ese punto de venta no existe.');
    const r = await pool.query('INSERT INTO productos (evento_id, punto, nombre, precio, restringido, stock, stock_min) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING', [E, punto, nombre, precio, !!req.body.restringido, stock, stockMin]);
    if (!r.rowCount) throw new Fallo(409, 'Ese producto ya existe en este punto.');
    await aud(req, 'Creó producto', `${punto} · ${nombre} · ${aUnidades(precio)}`);
    res.status(201).json({ ok: true });
  }));
  // Productos por Excel: Punto (o «Todos» = todos los puntos de venta), Producto, Precio, Stock, Avisar en, Restringido.
  // Si el producto ya existe en ese punto se actualiza (sirve también para cambiar precios). Todo o nada.
  app.get('/api/plantilla-productos', puede('configurar'), h(async (_req, res) => {
    const buf = XLSX.escribir([
      { nombre: 'Productos', filas: [['Punto', 'Producto', 'Precio', 'Stock', 'Avisar en', 'Restringido'],
        ['Todos', 'Agua', 10, '', '', ''], ['Todos', 'Cerveza', 25, 500, 100, 'Sí'], ['Barra 1', 'Fernet', 40, 100, 20, 'Sí'], ['Comidas', 'Hamburguesa', 40, '', '', '']] },
      { nombre: 'Ayuda', filas: [['Columna', 'Qué poner'],
        ['Punto', 'Obligatorio. Nombre exacto del punto de venta, o «Todos» para cargarlo en todos los puntos de venta.'],
        ['Producto', 'Obligatorio. Nombre del producto. Si ya existe en ese punto, se actualiza.'],
        ['Precio', 'Obligatorio. Mayor a 0.'],
        ['Stock', 'Opcional. Unidades disponibles; vacío = sin control de stock.'],
        ['Avisar en', 'Opcional. Avisa cuando el stock baja de este número.'],
        ['Restringido', 'Opcional. «Sí» si no lo pueden comprar los tipos de cliente restringidos (p. ej. alcohol para menores).']] },
    ]);
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', 'attachment; filename="plantilla-productos.xlsx"');
    res.send(buf);
  }));
  app.post('/api/productos/importar', puede('configurar'), h(async (req, res) => {
    const E = evId(req);
    let filas;
    try { filas = XLSX.leer(Buffer.from(String(req.body.archivo || ''), 'base64')); } catch (e) { throw new Fallo(400, 'No se pudo leer el Excel: ' + e.message); }
    const C = { punto: ['punto', 'punto de venta', 'puesto', 'barra'], nombre: ['producto', 'nombre', 'articulo', 'item'], precio: ['precio', 'precio (bs)', 'valor'],
      stock: ['stock', 'cantidad', 'unidades'], min: ['avisar en', 'minimo', 'stock minimo', 'alerta'], restr: ['restringido', 'restringida', 'solo mayores', '+18'] };
    const ini = filas.findIndex((f) => f.some((v) => C.nombre.includes(sinTilde(v))));
    if (ini < 0) throw new Fallo(400, 'No encuentro la columna «Producto». Usa la plantilla.');
    const tit = filas[ini].map(sinTilde), col = {};
    for (const [k, alias] of Object.entries(C)) { const i = tit.findIndex((t) => alias.includes(t)); if (i >= 0) col[k] = i; }
    if (col.punto === undefined || col.precio === undefined) throw new Fallo(400, 'Faltan las columnas «Punto» y «Precio». Usa la plantilla.');
    const datos = filas.slice(ini + 1).filter((f) => f.some((v) => String(v ?? '').trim()));
    if (!datos.length) throw new Fallo(400, 'El Excel no tiene productos.');
    if (datos.length > 2000) throw new Fallo(400, 'Máximo 2.000 filas por archivo.');
    const puntos = (await pool.query('SELECT nombre, tipo FROM puntos WHERE evento_id = $1', [E])).rows;
    const deVenta = puntos.filter((p) => p.tipo === 'venta').map((p) => p.nombre);
    const porNombre = new Map(puntos.map((p) => [sinTilde(p.nombre), p.nombre]));
    const ya = new Map((await pool.query('SELECT id, punto, nombre FROM productos WHERE evento_id = $1', [E])).rows.map((r) => [r.punto + '|' + sinTilde(r.nombre), Number(r.id)]));
    const vistos = new Set(), L = [];
    datos.forEach((f, i) => {
      const v = (k) => (col[k] === undefined ? '' : String(f[col[k]] ?? '').trim());
      const errores = [], pto = v('punto'), nombre = v('nombre').slice(0, 40);
      let precio = null, stock = null, min = null;
      if (!nombre) errores.push('Falta el producto');
      try { precio = aCentavos(v('precio').replace(',', '.')); } catch { errores.push('Precio no válido'); }
      try { stock = leerStock(v('stock')); } catch { errores.push('Stock no válido'); }
      try { min = leerStock(v('min')); } catch { errores.push('«Avisar en» no válido'); }
      const restringido = ['si', 'sí', 'x', '1', 'true', 'yes'].includes(sinTilde(v('restr')));
      let destinos = [];
      if (!pto) errores.push('Falta el punto');
      else if (sinTilde(pto) === 'todos') { destinos = deVenta; if (!destinos.length) errores.push('No hay puntos de venta creados'); }
      else if (porNombre.has(sinTilde(pto))) destinos = [porNombre.get(sinTilde(pto))];
      else errores.push(`No existe el punto «${pto}»: créalo primero`);
      for (const d of destinos) {
        const k = d + '|' + sinTilde(nombre);
        if (vistos.has(k)) errores.push(`Repetido en el archivo (${d})`);
        vistos.add(k);
      }
      const nuevos = destinos.filter((d) => !ya.has(d + '|' + sinTilde(nombre))).length;
      L.push({ fila: ini + i + 2, punto: pto, nombre, precio: precio === null ? '' : aUnidades(precio), stock: stock ?? '', restringido: restringido ? 'Sí' : '',
        accion: errores.length ? '' : `${nuevos ? nuevos + ' nuevo(s)' : ''}${nuevos && destinos.length - nuevos ? ' · ' : ''}${destinos.length - nuevos ? destinos.length - nuevos + ' se actualiza(n)' : ''}`,
        errores: [...new Set(errores)], _d: destinos, _p: precio, _s: stock, _m: min, _r: restringido });
    });
    const conError = L.filter((x) => x.errores.length).length;
    const resumen = { filas: L.slice(0, 500).map(({ _d, _p, _s, _m, _r, ...x }) => x), total: L.length, conError };
    if (!req.body.confirmar || conError) return res.json({ ...resumen, creadas: 0 });
    let creados = 0, cambiados = 0;
    await tx(async (c) => {
      for (const x of L) for (const d of x._d) {
        const id = ya.get(d + '|' + sinTilde(x.nombre));
        if (id) { await c.query('UPDATE productos SET precio = $2, stock = $3, stock_min = $4, restringido = $5 WHERE id = $1', [id, x._p, x._s, x._m, x._r]); cambiados++; }
        else { await c.query('INSERT INTO productos (evento_id, punto, nombre, precio, restringido, stock, stock_min) VALUES ($1,$2,$3,$4,$5,$6,$7)', [E, d, x.nombre, x._p, x._r, x._s, x._m]); creados++; }
      }
      await aud(req, 'Importó productos', `${creados} nuevo(s) · ${cambiados} actualizado(s) desde Excel`, c);
    });
    res.status(201).json({ ...resumen, creadas: creados + cambiados, creados, cambiados });
  }));

  app.put('/api/productos/:id', puede('configurar'), h(async (req, res) => {
    const id = Number(req.params.id) || 0;
    const { rows } = await pool.query('SELECT * FROM productos WHERE id = $1 AND evento_id = $2', [id, evId(req)]);
    const p = rows[0];
    if (!p) throw new Fallo(404, 'Producto no encontrado.');
    const nombre = req.body.nombre === undefined ? p.nombre : texto(req.body.nombre, 'El nombre del producto', 40);
    const precio = req.body.precio === undefined ? Number(p.precio) : aCentavos(req.body.precio);
    try {
      const restr = req.body.restringido === undefined ? p.restringido : !!req.body.restringido;
      const stock = req.body.stock === undefined ? p.stock : leerStock(req.body.stock);
      const stockMin = req.body.stockMin === undefined ? p.stock_min : leerStock(req.body.stockMin);
      await pool.query('UPDATE productos SET nombre = $2, precio = $3, restringido = $4, stock = $5, stock_min = $6 WHERE id = $1', [id, nombre, precio, restr, stock, stockMin]);
      if (stock !== p.stock) await aud(req, 'Cambió stock', `${p.punto} · ${nombre}: ${p.stock ?? 'sin control'} → ${stock ?? 'sin control'}`);
    } catch (e) {
      if (e.code === '23505') throw new Fallo(409, 'Ya existe otro producto con ese nombre en este punto.');
      throw e;
    }
    await aud(req, 'Editó producto', `${p.punto} · ${p.nombre} ${aUnidades(p.precio)} → ${nombre} ${aUnidades(precio)}`);
    res.json({ ok: true });
  }));
  app.delete('/api/productos/:id', puede('configurar'), h(async (req, res) => {
    const r = await pool.query('DELETE FROM productos WHERE id = $1 AND evento_id = $2 RETURNING punto, nombre', [Number(req.params.id) || 0, evId(req)]);
    if (r.rows[0]) await aud(req, 'Quitó producto', `${r.rows[0].punto} · ${r.rows[0].nombre}`);
    res.json({ ok: true });
  }));

  // ---------- clave de consulta ----------
  // Cada manilla tiene una clave de 6 caracteres derivada de su código y del secreto de su evento.
  // Va impresa en la etiqueta (y dentro del QR): sin ella no se puede consultar el saldo de otra manilla.
  const LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function claveDe(ev, cod) {
    const b = crypto.createHmac('sha256', ev.secreto).update('consulta|' + cod).digest();
    let s = ''; for (let i = 0; i < 6; i++) s += LETRAS[b[i] % 32];
    return s;
  }
  app.get('/api/etiquetas', puede('manillas'), h(async (req, res) => {
    const d = Math.floor(Number(req.query.desde)), hh = Math.floor(Number(req.query.hasta));
    if (!(d >= 1) || !(hh >= d) || hh - d > 499) throw new Fallo(400, 'Rango no válido (máximo 500 etiquetas).');
    const L = [];
    for (let i = d; i <= hh; i++) { const cod = String(i).padStart(6, '0'); L.push({ cod, clave: claveDe(req.ev, cod) }); }
    res.json(L);
  }));

  // ---------- consulta pública de saldo ----------
  // Solo devuelve estado y saldo (sin nombre ni historial). Límite de consultas por IP.
  // El código puede repetirse entre eventos: la clave indica a cuál pertenece la manilla.
  const consultas = new Map();
  app.get('/api/saldo/:cod', h(async (req, res) => {
    const ahora = Date.now(), ip = req.ip || 'x';
    const v = (consultas.get(ip) || []).filter((t) => ahora - t < 60000);
    if (v.length >= 20) throw new Fallo(429, 'Demasiadas consultas. Espera un minuto.');
    v.push(ahora); consultas.set(ip, v);
    if (consultas.size > 5000) consultas.clear();
    const cod = normCod(req.params.cod);
    const k = String(req.query.k || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const mal = new Fallo(404, 'Código o clave incorrectos. Revisa la etiqueta de tu manilla.');
    if (k.length !== 6) throw mal;
    const cands = (await pool.query('SELECT m.evento_id, m.titular_t, m.est, m.saldo, m.cortesia, e.secreto, e.moneda, e.nombre FROM manillas m JOIN eventos e ON e.id = m.evento_id WHERE m.cod = $1 ORDER BY (e.fin IS NULL) DESC, e.id DESC', [cod])).rows;
    const m = cands.find((x) => crypto.timingSafeEqual(Buffer.from(k), Buffer.from(claveDe(x, cod))));
    if (!m) throw mal;
    if (m.est === 'Disponible') throw new Fallo(404, 'No encontramos una manilla activa con ese código.');
    // Últimos movimientos, sin nombre de cliente ni de operador.
    const mv = await pool.query(`SELECT t, tipo, monto, punto, detalle FROM movimientos WHERE evento_id = $1 AND cod = $2 AND tipo IN ('Recarga','Cobro','Anulación','Devolución','Crédito','Ajuste')
      AND t >= COALESCE((SELECT MAX(t) FROM movimientos WHERE evento_id = $1 AND cod = $2 AND tipo = 'Devolución'), '-infinity') AND t >= COALESCE($3::timestamptz - interval '1 minute', '-infinity') ORDER BY id DESC LIMIT 10`, [m.evento_id, cod, m.titular_t]);
    res.json({
      cod, evento: m.nombre, estado: m.est, saldo: aUnidades(m.saldo), cortesia: aUnidades(m.cortesia), moneda: m.moneda,
      movs: mv.rows.filter((x) => x.tipo !== 'Devolución').map((x) => ({ t: new Date(x.t).getTime(), tipo: x.tipo, monto: aUnidades(x.monto), punto: ['Cobro', 'Anulación'].includes(x.tipo) ? x.punto : null,
        detalle: (x.detalle || []).map((d) => `${d.cant} × ${d.nombre}`).join(', ') || null })),
    });
  }));

  // ---------- cierre de jornada ----------
  // Resumen de un día del evento (en la zona horaria del negocio) para imprimir o guardar en PDF.
  app.get('/api/jornada', puede('reportes'), h(async (req, res) => {
    const cfg = (await pool.query('SELECT * FROM config WHERE id = 1')).rows[0], E = evId(req);
    let fecha = String(req.query.fecha || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      fecha = (await pool.query("SELECT to_char(now() AT TIME ZONE $1, 'YYYY-MM-DD') AS f", [cfg.zona])).rows[0].f;
    }
    const dia = (col) => `${col} >= ($1::date::timestamp AT TIME ZONE $2) AND ${col} < (($1::date + 1)::timestamp AT TIME ZONE $2)`;
    const mv = (await pool.query(`SELECT id, t, tipo, cod, monto, punto, op, met, anula, motivo, detalle FROM movimientos WHERE evento_id = $3 AND ${dia('t')} ORDER BY id`, [fecha, cfg.zona, E])).rows
      .map((m) => ({ ...m, id: Number(m.id), anula: m.anula ? Number(m.anula) : null, monto: Number(m.monto) }));
    const tu = (await pool.query(`SELECT * FROM turnos WHERE evento_id = $3 AND ${dia('abierto')} ORDER BY id`, [fecha, cfg.zona, E])).rows;
    const pend = (await pool.query("SELECT COALESCE(SUM(saldo),0) AS s, COUNT(*) FILTER (WHERE est='Activa') AS a FROM manillas WHERE evento_id = $1", [E])).rows[0];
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
    const neto = (t) => aUnidades(de(t).reduce((a, m) => a + m.monto, 0));
    res.json({
      fecha, zona: cfg.zona, generado: Date.now(), marca: marcaDe(cfg), moneda: req.ev.moneda, evento: fmtEvento(req.ev),
      totales: {
        recargas: aUnidades(suma(de('Recarga'))), nRecargas: de('Recarga').length,
        cobros: aUnidades(suma(cobros)), nCobros: cobros.length,
        anulaciones: aUnidades(suma(de('Anulación'))), nAnulaciones: de('Anulación').length,
        devoluciones: aUnidades(suma(de('Devolución'))), nDevoluciones: de('Devolución').length,
        ajustes: neto('Ajuste'), nAjustes: de('Ajuste').length,
        creditos: neto('Crédito'), nCreditos: de('Crédito').length,
        vencimientos: aUnidades(suma(de('Vencimiento'))), nVencimientos: de('Vencimiento').length,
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
      ajustes: de('Ajuste').map((m) => ({ id: m.id, t: new Date(m.t).getTime(), cod: m.cod, op: m.op, monto: aUnidades(m.monto), motivo: m.motivo })),
      turnos: tu.map(fmtTurno),
    });
  }));

  // ---------- respaldo ----------
  // Descarga de todos los datos (todos los eventos) en un archivo JSON (sin claves, secretos ni sesiones).
  app.get('/api/respaldo', puede('configurar', false), h(async (req, res) => {
    const q = async (sql) => (await pool.query(sql)).rows;
    const datos = {
      sistema: 'sistema-cashless', version: 2, generado: new Date().toISOString(), nota: 'Montos en centavos.',
      config: (await q('SELECT * FROM config')).map(({ secreto, ...x }) => x),
      eventos: (await q('SELECT * FROM eventos ORDER BY id')).map(({ secreto, ...x }) => x),
      usuarios: await q('SELECT id, nombre, rol, creado FROM usuarios ORDER BY creado'),
      usuarios_eventos: await q('SELECT * FROM usuarios_eventos ORDER BY evento_id, usuario_id'),
      puntos: await q('SELECT * FROM puntos ORDER BY evento_id, creado'),
      puntos_usuarios: await q('SELECT * FROM puntos_usuarios ORDER BY evento_id, punto'),
      tipos: await q('SELECT * FROM tipos ORDER BY evento_id, creado'),
      metodos: await q('SELECT * FROM metodos ORDER BY evento_id, creado'),
      productos: await q('SELECT * FROM productos ORDER BY id'),
      manillas: await q('SELECT * FROM manillas ORDER BY evento_id, cod'),
      movimientos: await q('SELECT * FROM movimientos ORDER BY id'),
      turnos: await q('SELECT * FROM turnos ORDER BY id'),
      auditoria: await q('SELECT * FROM auditoria ORDER BY id'),
    };
    await auditar(req.u.nombre, 'Descargó un respaldo', `${datos.eventos.length} eventos, ${datos.manillas.length} manillas, ${datos.movimientos.length} movimientos`);
    const f = new Date().toISOString().slice(0, 10);
    res.set('Content-Disposition', `attachment; filename="respaldo-cashless-${f}.json"`);
    res.type('application/json').send(JSON.stringify(datos, null, 1));
  }));

  // ---------- datos de demostración ----------
  // Cada rubro trae sus puntos, productos, tipos de cliente y métodos para presentar el sistema.
  // Productos: [nombre, precio, restringido]; tipos: [nombre, tope diario, con restricción, crédito incluido].
  const RUBROS = {
    evento: {
      nombre: 'Festival / evento', marca: ['Festival Cashless', 'Paga con tu manilla en todo el evento', '#7c3aed'],
      puntos: { 'Barra principal': [['Cerveza', 25, 1], ['Gaseosa', 12], ['Agua', 8], ['Trago de la casa', 35, 1]],
        'Patio de comidas': [['Hamburguesa', 45], ['Salchipapa', 30], ['Empanada', 10], ['Porción de pizza', 22]],
        'Merchandising': [['Gorra', 60], ['Polera oficial', 90], ['Llavero', 15]] },
      tipos: [['General', 0, false, 0], ['VIP', 0, false, 50], ['Menor de edad', 150, true, 0]],
      metodos: ['Efectivo', 'QR', 'Tarjeta'], recargas: [100, 150, 200, 300],
    },
    hotel: {
      nombre: 'Hotel / club / resort', marca: ['Resort Cashless', 'Todo tu consumo en una sola manilla', '#0e7490'],
      puntos: { 'Restaurante': [['Desayuno buffet', 70], ['Almuerzo ejecutivo', 85], ['Cena a la carta', 120]],
        'Bar de la piscina': [['Cóctel', 45, 1], ['Jugo natural', 20], ['Cerveza', 25, 1], ['Agua', 10]],
        'Spa': [['Masaje relajante', 250], ['Sauna', 80]], 'Tienda': [['Bloqueador solar', 65], ['Toalla', 90]] },
      tipos: [['Huésped', 0, false, 0], ['Socio', 0, false, 100], ['Niño', 100, true, 0]],
      metodos: ['Efectivo', 'Tarjeta', 'Cargo a la habitación'], recargas: [300, 500, 800],
    },
    colegio: {
      nombre: 'Colegio / universidad', marca: ['Colegio Cashless', 'Recreo sin efectivo', '#16a34a'],
      puntos: { 'Cafetería': [['Sándwich', 12], ['Salteña', 8], ['Jugo', 6], ['Fruta', 4]],
        'Kiosco': [['Galletas', 5], ['Chocolate', 7, 1], ['Agua', 4]], 'Librería': [['Cuaderno', 15], ['Bolígrafo', 3], ['Fotocopia', 1]] },
      tipos: [['Estudiante', 0, false, 0], ['Docente', 0, false, 0], ['Estudiante primaria', 40, true, 0]],
      metodos: ['Efectivo', 'QR', 'Transferencia'], recargas: [50, 100, 150],
    },
    parque: {
      nombre: 'Parque / centro recreativo', marca: ['Parque Cashless', 'Diversión sin billetera', '#ea580c'],
      puntos: { 'Juegos': [['Montaña rusa', 30], ['Carros chocones', 20], ['Rueda de la fortuna', 15]],
        'Comidas': [['Pipocas', 12], ['Hot dog', 18], ['Gaseosa', 10], ['Helado', 10]],
        'Souvenirs': [['Peluche', 55], ['Foto recuerdo', 25]] },
      tipos: [['Adulto', 0, false, 0], ['Grupo escolar', 80, false, 0], ['Niño', 120, false, 0]],
      metodos: ['Efectivo', 'QR', 'Tarjeta'], recargas: [80, 120, 200],
    },
  };
  app.get('/api/demo/rubros', h(async (_req, res) => res.json(Object.entries(RUBROS).map(([id, r]) => ({ id, nombre: r.nombre })))));

  // Carga la demo en el evento en uso (debe estar vacío): tres jornadas de operación dentro del mismo evento.
  app.post('/api/demo', puede('configurar'), h(async (req, res) => {
    const id = Object.hasOwn(RUBROS, String(req.body?.rubro)) ? req.body.rubro : 'evento';
    const R = RUBROS[id], E = evId(req);
    abierto(req);
    const r = await tx(async (c) => {
      const usado = await c.query('SELECT (SELECT COUNT(*) FROM manillas WHERE evento_id = $1) + (SELECT COUNT(*) FROM movimientos WHERE evento_id = $1) + (SELECT COUNT(*) FROM puntos WHERE evento_id = $1) AS n', [E]);
      if (Number(usado.rows[0].n) > 0) throw new Fallo(409, 'Los datos de demostración solo se cargan en un evento vacío. Crea un evento nuevo o usa "Borrar todos los datos".');
      const prod = {};
      for (const [p, lista] of Object.entries(R.puntos)) {
        await c.query('INSERT INTO puntos (evento_id, nombre) VALUES ($1, $2)', [E, p]);
        prod[p] = [];
        for (const [n, pr, rest] of lista) {
          const x = await c.query('INSERT INTO productos (evento_id, punto, nombre, precio, restringido) VALUES ($1,$2,$3,$4,$5) RETURNING id', [E, p, n, pr * 100, !!rest]);
          prod[p].push({ id: Number(x.rows[0].id), nombre: n, precio: pr * 100, rest: !!rest });
        }
      }
      for (const m of R.metodos) await c.query('INSERT INTO metodos (evento_id, nombre) VALUES ($1, $2)', [E, m]);
      for (const [t, tope, rest, cred] of R.tipos) await c.query('INSERT INTO tipos (evento_id, nombre, tope_diario, restringido, credito) VALUES ($1,$2,$3,$4,$5)', [E, t, tope * 100, rest, cred * 100]);
      // La marca de ejemplo solo se aplica si todavía no se personalizó.
      await c.query("UPDATE config SET marca_nombre=$1, marca_lema=$2, marca_color=$3 WHERE id=1 AND marca_nombre='Sistema Cashless' AND marca_logo IS NULL", R.marca);
      const cods = Array.from({ length: 60 }, (_, i) => pad(i + 1));
      await c.query('INSERT INTO manillas (evento_id, cod) SELECT $1, unnest($2::text[])', [E, cods]);
      const nombres = ['Ana Rojas', 'Luis Vargas', 'María Quispe', 'Jorge Flores', 'Sofía Mamani', 'Diego Choque', 'Valeria Rivero', 'Carlos Gutiérrez', 'Lucía Paz', 'Andrés Soliz',
        'Camila Torrez', 'Mateo Arce', 'Daniela Vaca', 'Sebastián Ríos', 'Paola Méndez', 'Rodrigo Salas'];
      // generador determinista para que la demo sea igual cada vez
      let seed = 7; const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
      const pick = (a) => a[Math.floor(rnd() * a.length)];
      const H = 3600000, ahora = Date.now();
      // Tres jornadas: anteayer y ayer (con turno cerrado) y hoy (turno abierto). Nada queda en el futuro.
      const noches = [
        { ini: ahora - 50 * H, dur: 8 * H, cerrada: true, falta: 0 },
        { ini: ahora - 26 * H, dur: 8 * H, cerrada: true, falta: 2000 },
        { ini: ahora - 5 * H, dur: 5 * H - 10 * 60000, cerrada: false, falta: 0 },
      ];
      await c.query('UPDATE eventos SET inicio = $2 WHERE id = $1', [E, new Date(noches[0].ini - H)]);
      const ins = (cols, vals) => c.query(`INSERT INTO movimientos (evento_id,${cols}) VALUES ($1,${vals.map((_, i) => '$' + (i + 2)).join(',')}) RETURNING id`, [E, ...vals]);
      let movs = 0, activas = 0;
      for (const [k, N] of noches.entries()) {
        // El turno de la caja de demostración queda cerrado salvo el de hoy, que se deja abierto solo si no tiene otro.
        const turno = (await c.query('INSERT INTO turnos (usuario_id, usuario, abierto, inicial, evento_id, cerrado) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
          ['u3', 'Caja 1', new Date(N.ini - 15 * 60000), 50000, E, N.cerrada ? new Date(N.ini + N.dur + 20 * 60000) : new Date(ahora - 60000)])).rows[0].id;
        let efectivo = 0, devuelto = 0;
        const cobros = [];
        for (let j = 0; j < 12; j++) {
          const i = k * 12 + j, cod = cods[i];
          const [tipo, , rest, cred] = i % 7 === 0 ? R.tipos[2] : i % 5 === 0 ? R.tipos[1] : R.tipos[0];
          await c.query("UPDATE manillas SET est='Activa', cli=$3, tipo=$4 WHERE evento_id = $1 AND cod = $2", [E, cod, i < nombres.length ? nombres[i] : '', tipo]);
          let t = N.ini + Math.floor(rnd() * N.dur * 0.6);
          let saldo = 0, cortesia = 0;
          if (cred) { cortesia = cred * 100; saldo += cortesia; await ins('t,tipo,cod,monto,cort,punto,op,motivo', [new Date(t - 60000), 'Crédito', cod, cortesia, cortesia, 'Caja', 'Caja 1', `Crédito incluido (${tipo})`]); movs++; }
          const recargar = async () => {
            const carga = pick(R.recargas) * 100, met = pick([R.metodos[0], ...R.metodos]);
            saldo += carga; if (/efectivo/i.test(met)) efectivo += carga;
            await ins('t,tipo,cod,monto,punto,op,met,turno_id', [new Date(t), 'Recarga', cod, carga, 'Caja', 'Caja 1', met, turno]); movs++;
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
            const cort = Math.min(cortesia, monto);
            saldo -= monto; cortesia -= cort;
            const id = (await ins('t,tipo,cod,monto,cort,punto,op,detalle', [new Date(t), 'Cobro', cod, -monto, -cort, p, 'Punto 1', JSON.stringify([{ id: it.id, nombre: it.nombre, cant, precio: it.precio / 100 }])])).rows[0].id;
            cobros.push({ id, cod, monto, cort, p, t, it, cant, j });
            movs++;
          }
          // En las jornadas pasadas, uno de cada cuatro devuelve su saldo y la manilla queda libre.
          if (N.cerrada && j % 4 === 3) {
            t += 20 * 60000;
            const propio = saldo - cortesia;
            if (propio > 0) { await ins('t,tipo,cod,monto,punto,op,turno_id', [new Date(t), 'Devolución', cod, -propio, 'Caja', 'Caja 1', turno]); movs++; devuelto += propio; }
            if (cortesia > 0) { await ins('t,tipo,cod,monto,cort,punto,op,motivo', [new Date(t), 'Vencimiento', cod, -cortesia, -cortesia, 'Caja', 'Caja 1', 'El crédito incluido no se devuelve en dinero']); movs++; }
            await c.query("UPDATE manillas SET est='Disponible', cli='', tipo='', saldo=0, cortesia=0 WHERE evento_id = $1 AND cod = $2", [E, cod]);
            continue;
          }
          await c.query('UPDATE manillas SET saldo=$3, cortesia=$4 WHERE evento_id = $1 AND cod = $2', [E, cod, saldo, cortesia]);
          activas++;
        }
        // Una anulación por jornada (monto mal cobrado), con su saldo de vuelta.
        const a = cobros.find((x) => !(N.cerrada && x.j % 4 === 3));
        if (a) {
          await ins('t,tipo,cod,monto,cort,punto,op,anula,motivo', [new Date(a.t + 3 * 60000), 'Anulación', a.cod, a.monto, a.cort, a.p, 'Supervisor', a.id, 'Producto cobrado dos veces']); movs++;
          await c.query('UPDATE manillas SET saldo = saldo + $3, cortesia = cortesia + $4 WHERE evento_id = $1 AND cod = $2', [E, a.cod, a.monto, a.cort]);
        }
        // Cierre de turno: la segunda jornada faltó efectivo para que se vea la diferencia.
        const esperado = 50000 + efectivo - devuelto;
        await c.query('UPDATE turnos SET esperado=$2, declarado=$3 WHERE id=$1', [turno, esperado, esperado - N.falta]);
      }
      // Stock: casi todo con control; uno bajo, uno agotado y algunos sin control.
      const todos = Object.values(prod).flat();
      for (const [n, x] of todos.entries()) {
        const stock = n === 0 ? 3 : n === todos.length - 1 ? 0 : n % 4 === 2 ? null : 24 + Math.floor(rnd() * 60);
        await c.query('UPDATE productos SET stock=$2 WHERE id=$1', [x.id, stock]);
      }
      await aud(req, 'Cargó datos de demostración', `${R.nombre}: ${cods.length} manillas, ${noches.length} jornadas, ${movs} movimientos`, c);
      return { rubro: R.nombre, manillas: cods.length, activas, movimientos: movs, puntos: Object.keys(R.puntos).length, jornadas: noches.length };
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
    if (err instanceof Fallo) return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Datos mal formados.' });
    if (err.code === '23514') return res.status(409).json({ error: 'Operación no válida para el saldo.' });
    console.error(err);
    res.status(500).json({ error: 'Error interno del servidor.' });
  });

  return app;
}

module.exports = { crearApp, PERMISOS };
