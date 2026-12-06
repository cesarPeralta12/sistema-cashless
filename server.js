// Punto de entrada: prepara la base de datos y levanta el servidor.
const { crearPool, prepararBase } = require('./db');
const { crearApp } = require('./app');

const PORT = Number(process.env.PORT) || 3000;

(async () => {
  const pool = crearPool(process.env.DATABASE_URL);
  for (let intento = 1; ; intento++) {
    try {
      await prepararBase(pool);
      break;
    } catch (e) {
      if (intento >= 10) throw e;
      console.log(`Base de datos no disponible (intento ${intento}), reintentando...`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  // Contraseña inicial del administrador (variable ADMIN_PASSWORD en Coolify).
  // Solo se aplica si el administrador todavía no tiene contraseña.
  const { hashClave, validarClave } = require('./auth');
  const ap = process.env.ADMIN_PASSWORD;
  if (ap) {
    const err = validarClave('admin', ap);
    if (err) console.log('ADMIN_PASSWORD no válida: ' + err);
    else {
      const r = await pool.query('UPDATE usuarios SET clave_hash = $1 WHERE id = $2 AND clave_hash IS NULL', [hashClave(ap), 'u1']);
      if (r.rowCount) console.log('Contraseña inicial del administrador configurada.');
    }
  } else {
    const { rows } = await pool.query("SELECT 1 FROM usuarios WHERE id = 'u1' AND clave_hash IS NULL");
    if (rows[0]) console.log('Aviso: el administrador no tiene contraseña. Define la variable ADMIN_PASSWORD y reinicia.');
  }

  crearApp(pool, { tareas: true, ipass: { url: process.env.IPASS_URL, secreto: process.env.IPASS_SECRET } }).listen(PORT, () => console.log(`Sistema cashless escuchando en el puerto ${PORT}`));
})().catch((e) => {
  console.error('No se pudo iniciar:', e.message);
  process.exit(1);
});
