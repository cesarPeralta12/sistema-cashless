// Conexión a PostgreSQL y creación de tablas.
// Los montos se guardan en centavos (enteros) para evitar errores de decimales.
const { Pool } = require('pg');

function crearPool(url) {
  if (!url) throw new Error('Falta la variable DATABASE_URL');
  const ssl = /sslmode=require/.test(url) ? { rejectUnauthorized: false } : false;
  return new Pool({ connectionString: url, ssl });
}

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS config (
  id      INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  moneda  TEXT NOT NULL DEFAULT 'Bs',
  pol_devolver BOOLEAN NOT NULL DEFAULT TRUE,
  pol_mantener BOOLEAN NOT NULL DEFAULT TRUE,
  pol_cerrar   BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO config (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS usuarios (
  id     TEXT PRIMARY KEY,
  nombre TEXT NOT NULL,
  rol    TEXT NOT NULL CHECK (rol IN ('admin','supervisor','caja','punto','contador')),
  creado TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO usuarios (id, nombre, rol) VALUES
  ('u1','Administrador','admin'),
  ('u2','Supervisor','supervisor'),
  ('u3','Caja 1','caja'),
  ('u4','Punto 1','punto'),
  ('u5','Contador','contador')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS puntos  (nombre TEXT PRIMARY KEY, creado TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS tipos   (nombre TEXT PRIMARY KEY, creado TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS metodos (nombre TEXT PRIMARY KEY, creado TIMESTAMPTZ NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS manillas (
  cod    TEXT PRIMARY KEY,
  est    TEXT NOT NULL DEFAULT 'Disponible' CHECK (est IN ('Disponible','Activa','Bloqueada','Cerrada')),
  cli    TEXT NOT NULL DEFAULT '',
  tipo   TEXT NOT NULL DEFAULT '',
  saldo  BIGINT NOT NULL DEFAULT 0 CHECK (saldo >= 0)
);

CREATE TABLE IF NOT EXISTS movimientos (
  id     BIGSERIAL PRIMARY KEY,
  t      TIMESTAMPTZ NOT NULL DEFAULT now(),
  tipo   TEXT NOT NULL CHECK (tipo IN ('Recarga','Cobro','Devolución','Traspaso')),
  cod    TEXT NOT NULL,
  monto  BIGINT NOT NULL,
  punto  TEXT NOT NULL,
  op     TEXT NOT NULL,
  met    TEXT,
  idem   TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS movimientos_t ON movimientos (t);

-- Inicio de sesión
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS clave_hash TEXT;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS intentos INT NOT NULL DEFAULT 0;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS bloqueado_hasta TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS sesiones (
  token_hash TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira     TIMESTAMPTZ NOT NULL
);
`;

async function prepararBase(pool) {
  await pool.query(ESQUEMA);
}

module.exports = { crearPool, prepararBase };
