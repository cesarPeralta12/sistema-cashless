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
  crearApp(pool).listen(PORT, () => console.log(`Sistema cashless escuchando en el puerto ${PORT}`));
})().catch((e) => {
  console.error('No se pudo iniciar:', e.message);
  process.exit(1);
});
