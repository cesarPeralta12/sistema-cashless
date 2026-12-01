// API del sistema cashless.
// El servidor es la única fuente de verdad del saldo: cada operación de dinero
// corre en una transacción y valida estado y saldo en la base de datos.
const express = require('express');
const path = require('path');

// Qué perfil puede hacer cada acción (la misma tabla que se ve en Configuración).
const PERMISOS = {
  ver_resumen:  ['admin', 'supervisor', 'contador'],
  manillas:     ['admin', 'caja', 'supervisor'],
  recargar:     ['admin', 'caja'],
  cobrar:       ['admin', 'punto'],
  cerrar:       ['admin', 'caja', 'supervisor'],
  reportes:     ['admin', 'supervisor', 'contador'],
  configurar:   ['admin'],
};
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

  // Usuario que opera. Por ahora se identifica con la cabecera X-Usuario
  // (el inicio de sesión con contraseña es el siguiente paso).
  async function usuario(req) {
    const id = req.get('X-Usuario');
    if (!id) throw new Fallo(401, 'Falta el usuario que opera.');
    const { rows } = await pool.query('SELECT id, nombre, rol FROM usuarios WHERE id = $1', [id]);
    if (!rows[0]) throw new Fallo(401, 'Usuario no encontrado.');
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

  // ---------- lectura ----------
  app.get('/api/salud', h(async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  }));

  app.get('/api/usuarios', h(async (_req, res) => {
    const { rows } = await pool.query('SELECT id, nombre, rol FROM usuarios ORDER BY creado, id');
    res.json(rows);
  }));

  app.get('/api/estado', h(async (req, res) => {
    await usuario(req);
    const [cfg, us, pt, tp, mt, ma, mv] = await Promise.all([
      pool.query('SELECT * FROM config WHERE id = 1'),
      pool.query('SELECT id, nombre, rol FROM usuarios ORDER BY creado, id'),
      pool.query('SELECT nombre FROM puntos ORDER BY creado'),
      pool.query('SELECT nombre FROM tipos ORDER BY creado'),
      pool.query('SELECT nombre FROM metodos ORDER BY creado'),
      pool.query('SELECT cod, est, cli, tipo, saldo FROM manillas ORDER BY cod'),
      pool.query('SELECT id, t, tipo, cod, monto, punto, op, met FROM movimientos ORDER BY id DESC LIMIT 2000'),
    ]);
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
      movs: mv.rows.reverse().map((m) => ({ ...m, id: Number(m.id), t: new Date(m.t).getTime(), monto: aUnidades(m.monto) })),
    });
  }));

  // ---------- configuración ----------
  for (const [ruta, tabla, campo] of [['puntos', 'puntos', 'El nombre del punto'], ['tipos', 'tipos', 'El tipo'], ['metodos', 'metodos', 'El método']]) {
    app.post(`/api/${ruta}`, puede('configurar'), h(async (req, res) => {
      const nombre = texto(req.body.nombre, campo, 40);
      const r = await pool.query(`INSERT INTO ${tabla} (nombre) VALUES ($1) ON CONFLICT DO NOTHING`, [nombre]);
      if (!r.rowCount) throw new Fallo(409, 'Ya existe.');
      res.status(201).json({ ok: true });
    }));
    app.delete(`/api/${ruta}/:nombre`, puede('configurar'), h(async (req, res) => {
      await pool.query(`DELETE FROM ${tabla} WHERE nombre = $1`, [req.params.nombre]);
      res.json({ ok: true });
    }));
  }

  app.post('/api/usuarios', puede('configurar'), h(async (req, res) => {
    const nombre = texto(req.body.nombre, 'El nombre', 40);
    if (!ROLES.includes(req.body.rol)) throw new Fallo(400, 'Perfil no válido.');
    const id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await pool.query('INSERT INTO usuarios (id, nombre, rol) VALUES ($1, $2, $3)', [id, nombre, req.body.rol]);
    res.status(201).json({ id });
  }));
  app.delete('/api/usuarios/:id', puede('configurar'), h(async (req, res) => {
    if (req.params.id === 'u1') throw new Fallo(400, 'El administrador principal no se puede quitar.');
    await pool.query('DELETE FROM usuarios WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  }));

  app.put('/api/config', puede('configurar'), h(async (req, res) => {
    const b = req.body || {};
    if (b.moneda !== undefined) await pool.query('UPDATE config SET moneda = $1 WHERE id = 1', [texto(b.moneda, 'La moneda', 5)]);
    if (b.pol) {
      for (const k of ['devolver', 'mantener', 'cerrar']) {
        if (typeof b.pol[k] === 'boolean') await pool.query(`UPDATE config SET pol_${k} = $1 WHERE id = 1`, [b.pol[k]]);
      }
    }
    res.json({ ok: true });
  }));

  app.post('/api/reset', puede('configurar'), h(async (_req, res) => {
    await tx(async (c) => {
      await c.query('TRUNCATE movimientos, manillas, puntos, tipos, metodos RESTART IDENTITY');
      await c.query("DELETE FROM usuarios WHERE id NOT IN ('u1','u2','u3','u4','u5')");
      await c.query("UPDATE config SET moneda='Bs', pol_devolver=TRUE, pol_mantener=TRUE, pol_cerrar=TRUE WHERE id = 1");
    });
    res.json({ ok: true });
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
      const m = await manillaPara(c, cod);
      if (m.est !== 'Activa') throw new Fallo(409, `La manilla #${cod} no está activa (${m.est.toLowerCase()}).`);
      const u = await c.query('UPDATE manillas SET saldo = saldo + $2 WHERE cod=$1 RETURNING saldo', [cod, monto]);
      await c.query("INSERT INTO movimientos (tipo,cod,monto,punto,op,met) VALUES ('Recarga',$1,$2,'Caja',$3,$4)", [cod, monto, req.u.nombre, metodo]);
      return { antes: aUnidades(m.saldo), saldo: aUnidades(u.rows[0].saldo) };
    });
    res.status(201).json({ cod, ...r });
  }));

  app.post('/api/cobros', puede('cobrar'), h(async (req, res) => {
    const cod = normCod(req.body.cod), monto = aCentavos(req.body.monto);
    const punto = texto(req.body.punto, 'El punto de venta', 40);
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
      await c.query("INSERT INTO movimientos (tipo,cod,monto,punto,op,idem) VALUES ('Cobro',$1,$2,$3,$4,$5)", [cod, -monto, punto, req.u.nombre, idem]);
      return { antes: aUnidades(m.saldo), saldo: aUnidades(u.rows[0].saldo) };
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
        if (s > 0) await c.query("INSERT INTO movimientos (tipo,cod,monto,punto,op) VALUES ('Devolución',$1,$2,'Caja',$3)", [cod, -s, req.u.nombre]);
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
