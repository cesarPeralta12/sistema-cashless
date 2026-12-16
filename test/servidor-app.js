// Servidor de prueba para las pruebas de la app (app-flutter/test/sin_internet_test.dart). Vacía la base que se le indique.
// Uso: DATABASE_URL=postgres://.../cashless_test node test/servidor-app.js
const { crearPool, prepararBase } = require('../db');
const { crearApp } = require('../app');
const { hashClave } = require('../auth');
const url = process.env.DATABASE_URL || '';
if (!/_test(\?|$)/.test(url)) { console.error('La base debe terminar en _test: esta prueba la vacía.'); process.exit(1); }
(async () => {
  const pool = crearPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await prepararBase(pool);
  await pool.query("UPDATE usuarios SET clave_hash = $1 WHERE id = 'u1'", [hashClave('admin-prueba-123')]);
  await pool.query("UPDATE usuarios SET clave_hash = $1 WHERE id = 'u3'", [hashClave('3333')]);
  await pool.query("UPDATE usuarios SET clave_hash = $1 WHERE id = 'u4'", [hashClave('4444')]);
  crearApp(pool).listen(3999, '127.0.0.1', () => console.log('LISTO 3999'));
})();
