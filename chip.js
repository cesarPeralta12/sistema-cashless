// Bloque firmado que guarda el chip de la manilla (el mismo formato que usa la app: app-flutter/lib/chip.dart).
// Versión 3 (51 bytes): versión 1 · evento 4 · código 8 · saldo 4 · estado 1 · contador 2 · hora 4 · último movimiento 4 ·
// reglas 1 (bit 0: restringido) · tope diario 4 · gastado hoy 4 · día 2 · gastado sin internet 4 · firma 8.
const crypto = require('crypto');

const ESTADOS = ['Disponible', 'Activa', 'Bloqueada', 'Cerrada'];
const CUERPO = 43, FIRMA = 8, LARGO = CUERPO + FIRMA;
const CUERPOS = { 1: 24, 2: 28, 3: CUERPO };

const claveChip = (secreto) => crypto.createHmac('sha256', secreto).update('chip|v1').digest();
const firmar = (cuerpo, clave, uid) => crypto.createHmac('sha256', clave).update(cuerpo).update(uid, 'ascii').digest().subarray(0, FIRMA);

/** Datos del bloque, o null si la firma no coincide (modificado, copiado de otro chip o de otro evento). */
function leerBloque(hex, clave, uid) {
  const b = Buffer.from(String(hex || ''), 'hex');
  const n = CUERPOS[b[0]];
  if (!n || b.length !== n + FIRMA) return null;
  const cuerpo = b.subarray(0, n);
  if (!crypto.timingSafeEqual(firmar(cuerpo, clave, uid), b.subarray(n))) return null;
  const d = {
    ver: b[0], evento: b.readUInt32BE(1), cod: cuerpo.toString('ascii', 5, 13).trim(), saldo: b.readInt32BE(13),
    est: ESTADOS[b[17]] || 'Disponible', cont: b.readUInt16BE(18), t: b.readUInt32BE(20), mov: b[0] === 3 ? b.readUInt32BE(24) : -1,
  };
  if (b[0] === 3) Object.assign(d, { restringido: (b[28] & 1) === 1, tope: b.readUInt32BE(29), gastado: b.readUInt32BE(33), dia: b.readUInt16BE(37), sinRed: b.readUInt32BE(39) });
  return d;
}

/** Evento que dice llevar el bloque, sin comprobar la firma: sirve para reconocer manillas usadas en otro evento. */
function eventoDeBloque(hex) {
  const b = Buffer.from(String(hex || ''), 'hex');
  return CUERPOS[b[0]] && b.length === CUERPOS[b[0]] + FIRMA ? b.readUInt32BE(1) : null;
}

/** Arma un bloque firmado (versión 3). El servidor no escribe chips: se usa en las pruebas. */
function armarBloque(d, clave, uid) {
  const b = Buffer.alloc(CUERPO);
  b[0] = 3; b.writeUInt32BE(d.evento, 1); b.write(String(d.cod).padEnd(8).slice(0, 8), 5, 'ascii'); b.writeInt32BE(d.saldo, 13);
  b[17] = ESTADOS.indexOf(d.est); b.writeUInt16BE(d.cont, 18); b.writeUInt32BE(d.t, 20); b.writeUInt32BE(d.mov || 0, 24);
  b[28] = d.restringido ? 1 : 0; b.writeUInt32BE(d.tope || 0, 29); b.writeUInt32BE(d.gastado || 0, 33); b.writeUInt16BE(d.dia || 0, 37); b.writeUInt32BE(d.sinRed || 0, 39);
  return Buffer.concat([b, firmar(b, clave, uid)]).toString('hex');
}

/** ¿El contador «a» es más viejo que «b»? (16 bits, da la vuelta) */
const masViejo = (a, b) => a < b && b - a < 30000;

module.exports = { claveChip, leerBloque, eventoDeBloque, armarBloque, masViejo, LARGO };
