// API del sistema cashless.
// El servidor es la única fuente de verdad del saldo: cada operación de dinero
// corre en una transacción y valida estado y saldo en la base de datos.
const express = require('express');
const path = require('path');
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
  if (!v) throw new Fallo(400, `Falta ${campo}.`);
  if (v.length > max) throw new Fallo(400, `${campo} es demasiado largo.`);
  return v;
}

function crearApp(pool) {
  const app = express();
  app.set('trust proxy', 1); // detrás del proxy de Coolify: detectar HTTPS para la cookie segura
  app.use(express.json({ limit: '100kb' }));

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

  // ---------- sesión ----------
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
    if (!A.verificarClave(clave, u.clave_hash)) {
      const n = u.intentos + 1;
      if (n >= A.MAX_INTENTOS) {
        await pool.query(`UPDATE usuarios SET intentos = 0, bloqueado_hasta = now() + interval '${A.MINUTOS_BLOQUEO} minutes' WHERE id = $1`, [id]);
        await auditar(u.nombre, 'Usuario bloqueado', `${A.MAX_INTENTOS} intentos fallidos de inicio de sesión`);
        throw new Fallo(429, `Demasiados intentos fallidos. Usuario bloqueado por ${A.MINUTOS_BLOQUEO} minutos.`);
      }
      await pool.query('UPDATE usuarios SET intentos = $2 WHERE id = $1', [id, n]);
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
    await usuario(req);
    const [cfg, us, pt, tp, mt, ma, mv] = await Promise.all([
      pool.query('SELECT * FROM config WHERE id = 1'),
      pool.query('SELECT id, nombre, rol, (clave_hash IS NOT NULL) AS activo, (bloqueado_hasta > now()) AS bloqueado FROM usuarios ORDER BY creado, id'),
      pool.query('SELECT nombre FROM puntos ORDER BY creado'),
      pool.query('SELECT nombre FROM tipos ORDER BY creado'),
      pool.query('SELECT nombre FROM metodos ORDER BY creado'),
      pool.query('SELECT cod, est, cli, tipo, saldo FROM manillas ORDER BY cod'),
      pool.query('SELECT id, t, tipo, cod, monto, punto, op, met, anula, motivo, turno_id, detalle FROM movimientos ORDER BY id DESC LIMIT 2000'),
    ]);
    const pr = await pool.query('SELECT id, punto, nombre, precio FROM productos ORDER BY punto, creado, id');
    const tu = await pool.query('SELECT * FROM turnos ORDER BY id DESC LIMIT 100');
    const yo = await usuario(req);
    const mio = await pool.query('SELECT * FROM turnos WHERE usuario_id = $1 AND cerrado IS NULL', [yo.id]);
    const c = cfg.rows[0];
    const manillas = {};
    for (const m of ma.rows) manillas[m.cod] = { ...m, saldo: aUnidades(m.saldo) };
    res.json({
      moneda: c.moneda,
      pol: { devolver: c.pol_devolver, mantener: c.pol_mantener, cerrar: c.pol_cerrar },
      usuarios: us.rows,
      puntos: pt.rows.map((r) => r.nombre),
      tipos: tp.rows.map((r) => r.nombre),
      metodos: mt.rows.map((r) => r.nombre),
      manillas,
      movs: mv.rows.reverse().map((m) => ({ ...m, id: Number(m.id), anula: m.anula ? Number(m.anula) : null, turno_id: m.turno_id ? Number(m.turno_id) : null, t: new Date(m.t).getTime(), monto: aUnidades(m.monto) })),
      productos: pr.rows.map((p) => ({ id: Number(p.id), punto: p.punto, nombre: p.nombre, precio: aUnidades(p.precio) })),
      turnos: tu.rows.map(fmtTurno),
      miTurno: mio.rows[0] ? await resumenTurno(pool, mio.rows[0]) : null,
    });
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
      const monto = -Number(m.monto);
      const u = await c.query('UPDATE manillas SET saldo = saldo + $2 WHERE cod = $1 RETURNING saldo', [m.cod, monto]);
      await c.query("INSERT INTO movimientos (tipo,cod,monto,punto,op,anula,motivo) VALUES ('Anulación',$1,$2,$3,$4,$5,$6)",
        [m.cod, monto, m.punto, req.u.nombre, id, motivo]);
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
        const r = await pool.query(`UPDATE ${tabla} SET nombre = $2 WHERE nombre = $1`, [viejo, nuevo]);
        if (!r.rowCount) throw new Fallo(404, 'No encontrado.');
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
      await c.query('TRUNCATE movimientos, manillas, productos, puntos, tipos, metodos, turnos RESTART IDENTITY');
      await c.query("DELETE FROM usuarios WHERE id NOT IN ('u1','u2','u3','u4','u5')");
      await c.query("UPDATE config SET moneda='Bs', pol_devolver=TRUE, pol_mantener=TRUE, pol_cerrar=TRUE WHERE id = 1");
      await auditar(req.u.nombre, 'Borró todos los datos', 'Manillas, movimientos, puntos, productos, tipos, métodos y turnos', c);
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
      ...m.rows[0], saldo: aUnidades(m.rows[0].saldo),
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
    const r = await tx(async (c) => {
      const ok = await c.query('SELECT 1 FROM metodos WHERE nombre=$1', [metodo]);
      if (!ok.rowCount) throw new Fallo(400, 'Ese método de recarga no existe.');
      const turno = await turnoRequerido(c, req.u);
      const m = await manillaPara(c, cod);
      if (m.est !== 'Activa') throw new Fallo(409, `La manilla #${cod} no está activa (${m.est.toLowerCase()}).`);
      const u = await c.query('UPDATE manillas SET saldo = saldo + $2 WHERE cod=$1 RETURNING saldo', [cod, monto]);
      const ins = await c.query("INSERT INTO movimientos (tipo,cod,monto,punto,op,met,turno_id) VALUES ('Recarga',$1,$2,'Caja',$3,$4,$5) RETURNING id, t", [cod, monto, req.u.nombre, metodo, turno ? turno.id : null]);
      return { id: Number(ins.rows[0].id), t: new Date(ins.rows[0].t).getTime(), monto: aUnidades(monto), metodo, antes: aUnidades(m.saldo), saldo: aUnidades(u.rows[0].saldo) };
    });
    res.status(201).json({ cod, ...r });
  }));

  app.post('/api/cobros', puede('cobrar'), h(async (req, res) => {
    const cod = normCod(req.body.cod);
    const punto = texto(req.body.punto, 'El punto de venta', 40);
    // Con productos, el servidor calcula el total con los precios guardados (no confía en el monto enviado).
    let monto, detalle = null;
    if (Array.isArray(req.body.items) && req.body.items.length) {
      const pedidos = new Map();
      for (const it of req.body.items.slice(0, 50)) {
        const id = Number(it.id), cant = Math.floor(Number(it.cant));
        if (!id || !(cant >= 1) || cant > 999) throw new Fallo(400, 'Cantidad de producto no válida.');
        pedidos.set(id, (pedidos.get(id) || 0) + cant);
      }
      const { rows } = await pool.query('SELECT id, nombre, precio FROM productos WHERE punto = $1 AND id = ANY($2::bigint[])', [punto, [...pedidos.keys()]]);
      if (rows.length !== pedidos.size) throw new Fallo(400, 'Algún producto no existe en este punto de venta.');
      detalle = rows.map((p) => ({ id: Number(p.id), nombre: p.nombre, cant: pedidos.get(Number(p.id)), precio: aUnidades(p.precio) }));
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
  app.post('/api/productos', puede('configurar'), h(async (req, res) => {
    const punto = texto(req.body.punto, 'El punto de venta', 40);
    const nombre = texto(req.body.nombre, 'El nombre del producto', 40);
    const precio = aCentavos(req.body.precio);
    const ok = await pool.query('SELECT 1 FROM puntos WHERE nombre = $1', [punto]);
    if (!ok.rowCount) throw new Fallo(400, 'Ese punto de venta no existe.');
    const r = await pool.query('INSERT INTO productos (punto, nombre, precio) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [punto, nombre, precio]);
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
      await pool.query('UPDATE productos SET nombre = $2, precio = $3 WHERE id = $1', [id, nombre, precio]);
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
    const { rows } = await pool.query('SELECT m.est, m.saldo, c.moneda FROM manillas m, config c WHERE m.cod = $1 AND c.id = 1', [cod]);
    if (!rows[0] || rows[0].est === 'Disponible') throw new Fallo(404, 'No encontramos una manilla activa con ese código.');
    res.json({ cod, estado: rows[0].est, saldo: aUnidades(rows[0].saldo), moneda: rows[0].moneda });
  }));

  // ---------- datos de demostración ----------
  app.post('/api/demo', puede('configurar'), h(async (req, res) => {
    const r = await tx(async (c) => {
      const usado = await c.query('SELECT (SELECT COUNT(*) FROM manillas) + (SELECT COUNT(*) FROM movimientos) + (SELECT COUNT(*) FROM puntos) AS n');
      if (Number(usado.rows[0].n) > 0) throw new Fallo(409, 'Los datos de demostración solo se cargan en un sistema vacío. Usa "Borrar todos los datos" primero.');
      const puntos = { 'Barra': [['Cerveza', 25], ['Gaseosa', 12], ['Agua', 8], ['Trago de la casa', 35]],
        'Comidas': [['Hamburguesa', 45], ['Salchipapa', 30], ['Empanada', 10], ['Porción de pizza', 22]],
        'Tienda': [['Gorra', 60], ['Polera', 90], ['Llavero', 15]] };
      const prod = {};
      for (const [p, lista] of Object.entries(puntos)) {
        await c.query('INSERT INTO puntos (nombre) VALUES ($1)', [p]);
        prod[p] = [];
        for (const [n, pr] of lista) {
          const x = await c.query('INSERT INTO productos (punto, nombre, precio) VALUES ($1,$2,$3) RETURNING id', [p, n, pr * 100]);
          prod[p].push({ id: Number(x.rows[0].id), nombre: n, precio: pr * 100 });
        }
      }
      for (const m of ['Efectivo', 'QR', 'Tarjeta']) await c.query('INSERT INTO metodos (nombre) VALUES ($1)', [m]);
      for (const t of ['General', 'VIP']) await c.query('INSERT INTO tipos (nombre) VALUES ($1)', [t]);
      const cods = Array.from({ length: 60 }, (_, i) => pad(i + 1));
      await c.query('INSERT INTO manillas (cod) SELECT unnest($1::text[])', [cods]);
      const nombres = ['Ana Rojas', 'Luis Vargas', 'María Quispe', 'Jorge Flores', 'Sofía Mamani', 'Diego Choque', 'Valeria Rivero', 'Carlos Gutiérrez', 'Lucía Paz', 'Andrés Soliz'];
      // generador determinista para que la demo sea igual cada vez
      let seed = 7; const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
      const pick = (a) => a[Math.floor(rnd() * a.length)];
      // Los movimientos se reparten en las últimas 16 horas (nunca en el futuro).
      const base = Date.now() - 16 * 3600000;
      const ops = ['Caja 1', 'Punto 1'];
      let movs = 0;
      for (let i = 0; i < 36; i++) {
        const cod = cods[i];
        const cli = i < nombres.length ? nombres[i] : '';
        await c.query("UPDATE manillas SET est='Activa', cli=$2, tipo=$3 WHERE cod=$1", [cod, cli, i % 6 === 0 ? 'VIP' : 'General']);
        let t = new Date(base + Math.floor(rnd() * 9 * 3600000));
        const carga = pick([100, 150, 200, 300]) * 100;
        let saldo = carga;
        await c.query("INSERT INTO movimientos (t,tipo,cod,monto,punto,op,met) VALUES ($1,'Recarga',$2,$3,'Caja',$4,$5)", [t, cod, carga, ops[0], pick(['Efectivo', 'Efectivo', 'QR', 'Tarjeta'])]);
        movs++;
        const nCobros = 1 + Math.floor(rnd() * 4);
        for (let k = 0; k < nCobros; k++) {
          const p = pick(Object.keys(prod));
          const it = pick(prod[p]); const cant = 1 + Math.floor(rnd() * 2);
          const monto = it.precio * cant;
          if (monto > saldo) break;
          saldo -= monto;
          t = new Date(t.getTime() + (10 + Math.floor(rnd() * 80)) * 60000);
          await c.query("INSERT INTO movimientos (t,tipo,cod,monto,punto,op,detalle) VALUES ($1,'Cobro',$2,$3,$4,$5,$6)",
            [t, cod, -monto, p, ops[1], JSON.stringify([{ id: it.id, nombre: it.nombre, cant, precio: it.precio / 100 }])]);
          movs++;
        }
        await c.query('UPDATE manillas SET saldo=$2 WHERE cod=$1', [cod, saldo]);
      }
      await auditar(req.u.nombre, 'Cargó datos de demostración', `${cods.length} manillas, ${movs} movimientos`, c);
      return { manillas: cods.length, activas: 36, movimientos: movs };
    });
    res.status(201).json(r);
  }));

  // ---------- pantalla ----------
  app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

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
