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
ALTER TABLE movimientos ADD COLUMN IF NOT EXISTS evento_id BIGINT REFERENCES eventos(id);
CREATE INDEX IF NOT EXISTS movimientos_evento ON movimientos (evento_id);
DROP TRIGGER IF EXISTS movimientos_evento ON movimientos;
DROP FUNCTION IF EXISTS movimiento_evento();

-- Stock por producto (NULL = sin control de stock)
ALTER TABLE productos ADD COLUMN IF NOT EXISTS stock INT CHECK (stock >= 0);

-- Libro de movimientos inmutable: solo se agregan filas (una corrección es otro movimiento).
CREATE OR REPLACE FUNCTION movimientos_inmutable() RETURNS trigger AS $f$
BEGIN
  -- Única excepción: el administrador elimina una manilla (marcado solo dentro de esa transacción).
  IF TG_OP = 'DELETE' AND current_setting('cashless.eliminar_manilla', true) = 'si' THEN RETURN OLD; END IF;
  -- Marcar que el chip ya refleja un movimiento no cambia dinero: es lo único que se puede actualizar.
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) - 'chip' = to_jsonb(OLD) - 'chip' THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'El libro de movimientos no se puede modificar ni borrar';
END $f$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS movimientos_inmutable ON movimientos;
CREATE TRIGGER movimientos_inmutable BEFORE UPDATE OR DELETE ON movimientos FOR EACH ROW EXECUTE FUNCTION movimientos_inmutable();

-- Secreto del negocio para la clave de consulta de saldo impresa en cada manilla
ALTER TABLE config ADD COLUMN IF NOT EXISTS secreto TEXT;
UPDATE config SET secreto = md5(random()::text || clock_timestamp()::text) || md5(random()::text || clock_timestamp()::text) WHERE secreto IS NULL;

-- Chip NFC vinculado a cada manilla (número de serie del chip, en hexadecimal)
ALTER TABLE manillas ADD COLUMN IF NOT EXISTS chip TEXT;

CREATE TABLE IF NOT EXISTS sesiones (
  token_hash TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira     TIMESTAMPTZ NOT NULL
);

-- ===== Eventos independientes =====
-- Cada evento es un espacio propio: manillas, puntos, productos, tipos, métodos, turnos y movimientos.
-- La primera vez, todo lo que ya existía pasa a un solo evento (el abierto o el más reciente).
DO $mig$
DECLARE ev BIGINT; viejos TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'manillas' AND column_name = 'evento_id') THEN RETURN; END IF;
  DROP INDEX IF EXISTS eventos_uno_abierto;
  SELECT id INTO ev FROM eventos ORDER BY (fin IS NULL) DESC, id DESC LIMIT 1;
  IF ev IS NULL THEN
    INSERT INTO eventos (nombre, abrio) VALUES ('Evento inicial', 'Sistema') RETURNING id INTO ev;
  END IF;
  SELECT string_agg(nombre, ', ' ORDER BY id) INTO viejos FROM eventos WHERE id <> ev;
  ALTER TABLE movimientos DISABLE TRIGGER movimientos_inmutable;
  UPDATE movimientos SET evento_id = ev WHERE evento_id IS DISTINCT FROM ev;
  ALTER TABLE movimientos ENABLE TRIGGER movimientos_inmutable;
  DELETE FROM eventos WHERE id <> ev;
  UPDATE eventos SET fin = NULL, cerro = NULL WHERE id = ev;
  IF viejos IS NOT NULL THEN
    INSERT INTO auditoria (usuario, accion, detalle) VALUES ('Sistema', 'Unió jornadas en un evento', left('Jornadas anteriores: ' || viejos, 300));
  END IF;

  ALTER TABLE productos DROP CONSTRAINT IF EXISTS productos_punto_fkey;
  ALTER TABLE productos DROP CONSTRAINT IF EXISTS productos_punto_nombre_key;
  DROP INDEX IF EXISTS manillas_chip;

  ALTER TABLE manillas  ADD COLUMN evento_id BIGINT REFERENCES eventos(id);
  ALTER TABLE puntos    ADD COLUMN evento_id BIGINT REFERENCES eventos(id);
  ALTER TABLE tipos     ADD COLUMN evento_id BIGINT REFERENCES eventos(id);
  ALTER TABLE metodos   ADD COLUMN evento_id BIGINT REFERENCES eventos(id);
  ALTER TABLE productos ADD COLUMN evento_id BIGINT REFERENCES eventos(id);
  ALTER TABLE turnos    ADD COLUMN evento_id BIGINT REFERENCES eventos(id);
  UPDATE manillas SET evento_id = ev; UPDATE puntos SET evento_id = ev; UPDATE tipos SET evento_id = ev;
  UPDATE metodos SET evento_id = ev; UPDATE productos SET evento_id = ev; UPDATE turnos SET evento_id = ev;
  ALTER TABLE manillas  ALTER COLUMN evento_id SET NOT NULL;
  ALTER TABLE puntos    ALTER COLUMN evento_id SET NOT NULL;
  ALTER TABLE tipos     ALTER COLUMN evento_id SET NOT NULL;
  ALTER TABLE metodos   ALTER COLUMN evento_id SET NOT NULL;
  ALTER TABLE productos ALTER COLUMN evento_id SET NOT NULL;
  ALTER TABLE turnos    ALTER COLUMN evento_id SET NOT NULL;
  ALTER TABLE movimientos ALTER COLUMN evento_id SET NOT NULL;

  ALTER TABLE manillas DROP CONSTRAINT manillas_pkey;
  ALTER TABLE manillas ADD PRIMARY KEY (evento_id, cod);
  ALTER TABLE puntos DROP CONSTRAINT puntos_pkey;
  ALTER TABLE puntos ADD PRIMARY KEY (evento_id, nombre);
  ALTER TABLE tipos DROP CONSTRAINT tipos_pkey;
  ALTER TABLE tipos ADD PRIMARY KEY (evento_id, nombre);
  ALTER TABLE metodos DROP CONSTRAINT metodos_pkey;
  ALTER TABLE metodos ADD PRIMARY KEY (evento_id, nombre);
  ALTER TABLE productos ADD CONSTRAINT productos_evento_punto_nombre UNIQUE (evento_id, punto, nombre);
  ALTER TABLE productos ADD CONSTRAINT productos_punto_fkey FOREIGN KEY (evento_id, punto) REFERENCES puntos(evento_id, nombre) ON DELETE CASCADE ON UPDATE CASCADE;

  -- Configuración propia de cada evento (antes era general).
  ALTER TABLE eventos ADD COLUMN moneda TEXT NOT NULL DEFAULT 'Bs';
  ALTER TABLE eventos ADD COLUMN lim_cobro BIGINT NOT NULL DEFAULT 0;
  ALTER TABLE eventos ADD COLUMN pol_devolver BOOLEAN NOT NULL DEFAULT TRUE;
  ALTER TABLE eventos ADD COLUMN pol_mantener BOOLEAN NOT NULL DEFAULT TRUE;
  ALTER TABLE eventos ADD COLUMN pol_cerrar BOOLEAN NOT NULL DEFAULT TRUE;
  ALTER TABLE eventos ADD COLUMN secreto TEXT;
  UPDATE eventos e SET moneda = c.moneda, lim_cobro = c.lim_cobro, pol_devolver = c.pol_devolver, pol_mantener = c.pol_mantener,
    pol_cerrar = c.pol_cerrar, secreto = c.secreto FROM config c WHERE c.id = 1 AND e.id = ev;
END $mig$;

-- Secreto propio por evento: la clave impresa en una etiqueta solo sirve para su evento.
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS secreto TEXT;
UPDATE eventos SET secreto = md5(random()::text || clock_timestamp()::text || id) || md5(clock_timestamp()::text || random()::text) WHERE secreto IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS manillas_chip_evento ON manillas (evento_id, chip) WHERE chip IS NOT NULL;
CREATE INDEX IF NOT EXISTS movimientos_evento_cod ON movimientos (evento_id, cod, id);
CREATE INDEX IF NOT EXISTS turnos_evento ON turnos (evento_id);

-- Operadores asignados a cada evento (el administrador ve todos).
CREATE TABLE IF NOT EXISTS usuarios_eventos (
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  evento_id  BIGINT NOT NULL REFERENCES eventos(id) ON DELETE CASCADE,
  PRIMARY KEY (usuario_id, evento_id)
);
INSERT INTO usuarios_eventos (usuario_id, evento_id)
  SELECT u.id, e.id FROM usuarios u, eventos e WHERE NOT EXISTS (SELECT 1 FROM usuarios_eventos) ON CONFLICT DO NOTHING;
-- Evento elegido en cada sesión.
ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS evento_id BIGINT REFERENCES eventos(id) ON DELETE SET NULL;
ALTER TABLE auditoria ADD COLUMN IF NOT EXISTS evento_id BIGINT;

-- ===== Monedero: titular, créditos incluidos y nuevos movimientos =====
ALTER TABLE manillas ADD COLUMN IF NOT EXISTS doc TEXT NOT NULL DEFAULT '';
ALTER TABLE manillas ADD COLUMN IF NOT EXISTS tel TEXT NOT NULL DEFAULT '';
-- Parte del saldo que es crédito incluido (cortesía): se gasta primero y no se devuelve en dinero.
ALTER TABLE manillas ADD COLUMN IF NOT EXISTS cortesia BIGINT NOT NULL DEFAULT 0;
-- Cuánto de cada movimiento fue crédito incluido (para anular, devolver y conciliar con exactitud).
ALTER TABLE movimientos ADD COLUMN IF NOT EXISTS cort BIGINT NOT NULL DEFAULT 0;
ALTER TABLE movimientos DROP CONSTRAINT IF EXISTS movimientos_tipo_check;
ALTER TABLE movimientos ADD CONSTRAINT movimientos_tipo_check CHECK (tipo IN ('Recarga','Cobro','Devolución','Traspaso','Anulación','Ajuste','Crédito','Vencimiento'));
-- Crédito incluido que recibe automáticamente cada tipo de cliente al activar su manilla.
ALTER TABLE tipos ADD COLUMN IF NOT EXISTS credito BIGINT NOT NULL DEFAULT 0;
-- Vencimiento del saldo: 'no' (nunca), 'cortesia' (solo el crédito incluido) o 'todo'; al cerrar el evento o en una fecha.
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS vence TEXT NOT NULL DEFAULT 'no';
ALTER TABLE eventos DROP CONSTRAINT IF EXISTS eventos_vence_check;
ALTER TABLE eventos ADD CONSTRAINT eventos_vence_check CHECK (vence IN ('no','cortesia','todo'));
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS vence_en TIMESTAMPTZ;
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS vencido TIMESTAMPTZ;
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS lugar TEXT NOT NULL DEFAULT '';
-- Integración con iPass (docs/integracion-ipass.md): evento que viene de la ticketera.
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS ipass_id TEXT;
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS ipass_org TEXT;
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS ipass_estado TEXT;
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS ipass_activo BOOLEAN;
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS ipass_sync TIMESTAMPTZ;
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS funciones JSONB NOT NULL DEFAULT '[]';
CREATE UNIQUE INDEX IF NOT EXISTS eventos_ipass ON eventos (ipass_id) WHERE ipass_id IS NOT NULL;
-- Entrada de iPass canjeada por la manilla: una entrada, una manilla por evento.
ALTER TABLE manillas ADD COLUMN IF NOT EXISTS entrada TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS manillas_entrada ON manillas (evento_id, entrada) WHERE entrada IS NOT NULL;
-- Puntos del evento: tipo (venta, recarga, devolución, canje o control), ubicación, estado y operadores.
ALTER TABLE puntos ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT 'venta';
ALTER TABLE puntos DROP CONSTRAINT IF EXISTS puntos_tipo_check;
ALTER TABLE puntos ADD CONSTRAINT puntos_tipo_check CHECK (tipo IN ('venta','recarga','devolucion','canje','control'));
ALTER TABLE puntos ADD COLUMN IF NOT EXISTS ubicacion TEXT NOT NULL DEFAULT '';
ALTER TABLE puntos ADD COLUMN IF NOT EXISTS abierto BOOLEAN NOT NULL DEFAULT TRUE;
CREATE TABLE IF NOT EXISTS puntos_usuarios (
  evento_id  BIGINT NOT NULL,
  punto      TEXT NOT NULL,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  PRIMARY KEY (evento_id, punto, usuario_id),
  FOREIGN KEY (evento_id, punto) REFERENCES puntos(evento_id, nombre) ON DELETE CASCADE ON UPDATE CASCADE
);
-- Tipo de cliente que viene de un tipo de entrada de iPass: id en iPass y si sigue existiendo allá.
ALTER TABLE tipos ADD COLUMN IF NOT EXISTS ipass_id TEXT;
ALTER TABLE tipos ADD COLUMN IF NOT EXISTS ipass_activo BOOLEAN;
CREATE UNIQUE INDEX IF NOT EXISTS tipos_ipass ON tipos (evento_id, ipass_id) WHERE ipass_id IS NOT NULL;
-- Stock mínimo: por debajo, el producto aparece en alertas.
ALTER TABLE productos ADD COLUMN IF NOT EXISTS stock_min INTEGER;
-- Datos opcionales del operador (carga masiva desde Excel): documento, teléfono y equipo asignado.
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS doc TEXT NOT NULL DEFAULT '';
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS tel TEXT NOT NULL DEFAULT '';
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS equipo TEXT NOT NULL DEFAULT '';
-- Manillas cargadas desde Excel: archivo o caja de la que vienen.
ALTER TABLE manillas ADD COLUMN IF NOT EXISTS lote TEXT NOT NULL DEFAULT '';
-- Chip: movimientos que el chip ya conoce (hechos con la manilla en la mano) y última baja (borrada, bloqueada o cerrada en el panel).
ALTER TABLE movimientos ADD COLUMN IF NOT EXISTS chip BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE manillas ADD COLUMN IF NOT EXISTS baja_t TIMESTAMPTZ;
-- Última entrega a una persona (activación, canje o reasignación): separa lo que hizo cada titular.
ALTER TABLE manillas ADD COLUMN IF NOT EXISTS titular_t TIMESTAMPTZ;
-- Contador más alto visto en el chip (detecta copias viejas), hora de la última grabación y último movimiento que el chip ya refleja.
ALTER TABLE manillas ADD COLUMN IF NOT EXISTS chip_cont INT NOT NULL DEFAULT 0;
ALTER TABLE manillas ADD COLUMN IF NOT EXISTS chip_t TIMESTAMPTZ;
ALTER TABLE manillas ADD COLUMN IF NOT EXISTS chip_mov BIGINT NOT NULL DEFAULT 0;
-- El saldo del servidor puede quedar en negativo un momento: un cobro sin internet que sube antes que la recarga que lo pagó.
ALTER TABLE manillas DROP CONSTRAINT IF EXISTS manillas_saldo_check;
ALTER TABLE manillas DROP CONSTRAINT IF EXISTS manillas_cortesia_check;
ALTER TABLE manillas ADD CONSTRAINT manillas_cortesia_check CHECK (cortesia >= 0 AND cortesia <= GREATEST(saldo, 0));
-- Límites del modo sin internet (0 = sin límite), cobro solo con la manilla en la mano y evento de prueba (permite borrar movimientos).
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS off_cobro BIGINT NOT NULL DEFAULT 0;
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS off_total BIGINT NOT NULL DEFAULT 0;
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS off_horas INT NOT NULL DEFAULT 0;
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS solo_manilla BOOLEAN NOT NULL DEFAULT FALSE;
-- Los eventos que ya existían quedan como de prueba; los nuevos nacen reales.
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS prueba BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE eventos ALTER COLUMN prueba SET DEFAULT FALSE;
-- Operaciones hechas sin internet que necesitan revisión: registradas fuera de regla, o que no se pudieron registrar.
CREATE TABLE IF NOT EXISTS incidencias (
  id         BIGSERIAL PRIMARY KEY,
  evento_id  BIGINT NOT NULL REFERENCES eventos(id) ON DELETE CASCADE,
  t          TIMESTAMPTZ NOT NULL DEFAULT now(),
  hecho_t    TIMESTAMPTZ,
  idem       TEXT,
  ruta       TEXT NOT NULL,
  registrada BOOLEAN NOT NULL,
  cod        TEXT,
  monto      BIGINT NOT NULL DEFAULT 0,
  punto      TEXT NOT NULL DEFAULT '',
  usuario_id TEXT,
  op         TEXT NOT NULL DEFAULT '',
  equipo     TEXT NOT NULL DEFAULT '',
  motivo     TEXT NOT NULL,
  datos      JSONB,
  revisado_t TIMESTAMPTZ,
  reviso     TEXT,
  nota       TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS incidencias_idem ON incidencias (evento_id, idem, registrada) WHERE idem IS NOT NULL;
CREATE INDEX IF NOT EXISTS incidencias_pend ON incidencias (evento_id) WHERE revisado_t IS NULL;
-- Puertas de ingreso del evento y, por tipo de cliente, por qué puertas entra y cuántos ingresos tiene (0 = sin límite).
CREATE TABLE IF NOT EXISTS puertas (
  evento_id BIGINT NOT NULL REFERENCES eventos(id) ON DELETE CASCADE,
  nombre    TEXT NOT NULL,
  creado    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (evento_id, nombre)
);
ALTER TABLE tipos ADD COLUMN IF NOT EXISTS puertas TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE tipos ADD COLUMN IF NOT EXISTS ingresos INT NOT NULL DEFAULT 0 CHECK (ingresos >= 0);
-- Días en que vale cada tipo (fechas AAAA-MM-DD); vacío = todos los días del evento.
ALTER TABLE tipos ADD COLUMN IF NOT EXISTS dias TEXT[] NOT NULL DEFAULT '{}';
-- Entradas de una ticketera externa o propias (Excel): se canjean por manilla en eventos sin iPass.
CREATE TABLE IF NOT EXISTS entradas (
  evento_id BIGINT NOT NULL REFERENCES eventos(id) ON DELETE CASCADE,
  codigo    TEXT NOT NULL,
  tipo      TEXT NOT NULL DEFAULT '',
  titular   TEXT NOT NULL DEFAULT '',
  lote      TEXT NOT NULL DEFAULT '',
  creado    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (evento_id, codigo)
);
`;

async function prepararBase(pool) {
  await pool.query(ESQUEMA);
}

module.exports = { crearPool, prepararBase };
