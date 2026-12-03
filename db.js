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
-- Anulaciones y turnos de caja
ALTER TABLE movimientos DROP CONSTRAINT IF EXISTS movimientos_tipo_check;
ALTER TABLE movimientos ADD CONSTRAINT movimientos_tipo_check CHECK (tipo IN ('Recarga','Cobro','Devolución','Traspaso','Anulación'));
ALTER TABLE movimientos ADD COLUMN IF NOT EXISTS anula BIGINT REFERENCES movimientos(id);
ALTER TABLE movimientos ADD COLUMN IF NOT EXISTS motivo TEXT;
ALTER TABLE movimientos ADD COLUMN IF NOT EXISTS turno_id BIGINT;
CREATE UNIQUE INDEX IF NOT EXISTS movimientos_anula_unico ON movimientos (anula) WHERE anula IS NOT NULL;
CREATE TABLE IF NOT EXISTS turnos (
  id         BIGSERIAL PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  usuario    TEXT NOT NULL,
  abierto    TIMESTAMPTZ NOT NULL DEFAULT now(),
  cerrado    TIMESTAMPTZ,
  inicial    BIGINT NOT NULL DEFAULT 0 CHECK (inicial >= 0),
  esperado   BIGINT,
  declarado  BIGINT
);
CREATE UNIQUE INDEX IF NOT EXISTS turnos_uno_abierto ON turnos (usuario_id) WHERE cerrado IS NULL;

-- Productos por punto de venta y detalle de cada cobro
CREATE TABLE IF NOT EXISTS productos (
  id     BIGSERIAL PRIMARY KEY,
  punto  TEXT NOT NULL REFERENCES puntos(nombre) ON DELETE CASCADE,
  nombre TEXT NOT NULL,
  precio BIGINT NOT NULL CHECK (precio > 0),
  creado TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (punto, nombre)
);
ALTER TABLE movimientos ADD COLUMN IF NOT EXISTS detalle JSONB;
-- Renombrar un punto actualiza sus productos
ALTER TABLE productos DROP CONSTRAINT IF EXISTS productos_punto_fkey;
ALTER TABLE productos ADD CONSTRAINT productos_punto_fkey FOREIGN KEY (punto) REFERENCES puntos(nombre) ON DELETE CASCADE ON UPDATE CASCADE;

-- Registro de auditoría: quién cambió qué
CREATE TABLE IF NOT EXISTS auditoria (
  id      BIGSERIAL PRIMARY KEY,
  t       TIMESTAMPTZ NOT NULL DEFAULT now(),
  usuario TEXT NOT NULL,
  accion  TEXT NOT NULL,
  detalle TEXT
);
CREATE INDEX IF NOT EXISTS auditoria_t ON auditoria (t);

-- Marca del cliente (nombre, lema, color y logo) y zona horaria de la jornada
ALTER TABLE config ADD COLUMN IF NOT EXISTS marca_nombre TEXT NOT NULL DEFAULT 'Sistema Cashless';
ALTER TABLE config ADD COLUMN IF NOT EXISTS marca_lema   TEXT NOT NULL DEFAULT 'Pagos sin contacto con manillas';
ALTER TABLE config ADD COLUMN IF NOT EXISTS marca_color  TEXT NOT NULL DEFAULT '#2457d6';
ALTER TABLE config ADD COLUMN IF NOT EXISTS marca_logo   TEXT;
ALTER TABLE config ADD COLUMN IF NOT EXISTS zona TEXT NOT NULL DEFAULT 'America/La_Paz';
-- Límites: monto máximo por cobro (0 = sin límite), tope diario y restricción por tipo de cliente
ALTER TABLE config ADD COLUMN IF NOT EXISTS lim_cobro BIGINT NOT NULL DEFAULT 0;
ALTER TABLE tipos ADD COLUMN IF NOT EXISTS tope_diario BIGINT NOT NULL DEFAULT 0;
ALTER TABLE tipos ADD COLUMN IF NOT EXISTS restringido BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE productos ADD COLUMN IF NOT EXISTS restringido BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS movimientos_cod_t ON movimientos (cod, t);

-- Eventos (jornadas): cada movimiento queda asociado al evento abierto en ese momento.
CREATE TABLE IF NOT EXISTS eventos (
  id      BIGSERIAL PRIMARY KEY,
  nombre  TEXT NOT NULL,
  inicio  TIMESTAMPTZ NOT NULL DEFAULT now(),
  fin     TIMESTAMPTZ,
  abrio   TEXT NOT NULL,
  cerro   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS eventos_uno_abierto ON eventos ((true)) WHERE fin IS NULL;
ALTER TABLE movimientos ADD COLUMN IF NOT EXISTS evento_id BIGINT REFERENCES eventos(id);
CREATE INDEX IF NOT EXISTS movimientos_evento ON movimientos (evento_id);
CREATE OR REPLACE FUNCTION movimiento_evento() RETURNS trigger AS $f$
BEGIN
  IF NEW.evento_id IS NULL THEN
    SELECT id INTO NEW.evento_id FROM eventos WHERE fin IS NULL;
  END IF;
  RETURN NEW;
END $f$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS movimientos_evento ON movimientos;
CREATE TRIGGER movimientos_evento BEFORE INSERT ON movimientos FOR EACH ROW EXECUTE FUNCTION movimiento_evento();

-- Stock por producto (NULL = sin control de stock)
ALTER TABLE productos ADD COLUMN IF NOT EXISTS stock INT CHECK (stock >= 0);

-- Libro de movimientos inmutable: solo se agregan filas (una corrección es otro movimiento).
CREATE OR REPLACE FUNCTION movimientos_inmutable() RETURNS trigger AS $f$
BEGIN
  RAISE EXCEPTION 'El libro de movimientos no se puede modificar ni borrar';
END $f$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS movimientos_inmutable ON movimientos;
CREATE TRIGGER movimientos_inmutable BEFORE UPDATE OR DELETE ON movimientos FOR EACH ROW EXECUTE FUNCTION movimientos_inmutable();

-- Secreto del negocio para la clave de consulta de saldo impresa en cada manilla
ALTER TABLE config ADD COLUMN IF NOT EXISTS secreto TEXT;
UPDATE config SET secreto = md5(random()::text || clock_timestamp()::text) || md5(random()::text || clock_timestamp()::text) WHERE secreto IS NULL;

-- Chip NFC vinculado a cada manilla (número de serie del chip, en hexadecimal)
ALTER TABLE manillas ADD COLUMN IF NOT EXISTS chip TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS manillas_chip ON manillas (chip) WHERE chip IS NOT NULL;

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
