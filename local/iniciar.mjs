// Servidor cashless en el local del evento: base de datos y sistema en esta misma computadora.
// Los celulares se conectan por el Wi-Fi del local, aunque no haya internet. Guía: docs/servidor-local.md
import EmbeddedPostgres from 'embedded-postgres';
import { createInterface } from 'node:readline/promises';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = dirname(fileURLToPath(import.meta.url)), datos = join(aqui, 'datos');
const PUERTO = Number(process.env.PORT) || 3000, PUERTO_DB = Number(process.env.PUERTO_DB) || 54330;
mkdirSync(datos, { recursive: true });
const archivoClave = join(datos, 'clave-base.txt');
if (!existsSync(archivoClave)) writeFileSync(archivoClave, randomBytes(24).toString('hex'));
const clave = readFileSync(archivoClave, 'utf8').trim();
const nueva = !existsSync(join(datos, 'base', 'PG_VERSION'));

if (nueva && !process.env.ADMIN_PASSWORD) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  while (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD.length < 8) {
    process.env.ADMIN_PASSWORD = await rl.question('Primera vez. Escribe la contraseña del Administrador (mínimo 8 caracteres): ');
  }
  rl.close();
}

const pg = new EmbeddedPostgres({ databaseDir: join(datos, 'base'), user: 'cashless', password: clave, port: PUERTO_DB, persistent: true,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: (e) => e && console.error(String(e)) });
if (nueva) await pg.initialise();
await pg.start();
if (nueva) await pg.createDatabase('cashless');

let cerrando = false;
const cerrar = async () => { if (cerrando) return; cerrando = true; console.log('\nCerrando la base de datos...'); await pg.stop(); process.exit(0); };
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, cerrar);

process.env.DATABASE_URL = `postgres://cashless:${clave}@127.0.0.1:${PUERTO_DB}/cashless`;
process.env.PORT = String(PUERTO);
createRequire(import.meta.url)('../server.js');

const ips = Object.values(networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address);
console.log('\n==============================================');
console.log(' SERVIDOR CASHLESS DEL LOCAL');
console.log(`  En esta computadora:  http://localhost:${PUERTO}`);
for (const ip of ips) console.log(`  En los celulares:     http://${ip}:${PUERTO}`);
console.log(' No cierres esta ventana. Para apagar: Ctrl + C');
console.log('==============================================\n');
