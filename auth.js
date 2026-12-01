// Contraseñas, PIN y sesiones.
const crypto = require('crypto');

const ROLES_PIN = ['caja', 'punto']; // estos perfiles entran con PIN
const MAX_INTENTOS = 5;
const MINUTOS_BLOQUEO = 15;
const HORAS_SESION = 12;
const COOKIE = 'sid';

function hashClave(clave) {
  const sal = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(clave, sal, 64).toString('hex');
  return `${sal}:${h}`;
}
function verificarClave(clave, guardado) {
  if (!guardado) return false;
  const [sal, h] = guardado.split(':');
  const calc = crypto.scryptSync(String(clave), sal, 64);
  const ref = Buffer.from(h, 'hex');
  return ref.length === calc.length && crypto.timingSafeEqual(ref, calc);
}
// Devuelve un mensaje de error o null si la clave es válida para el perfil.
function validarClave(rol, clave) {
  clave = String(clave ?? '');
  if (ROLES_PIN.includes(rol)) {
    return /^\d{4,6}$/.test(clave) ? null : 'El PIN debe tener de 4 a 6 números.';
  }
  return clave.length >= 8 ? null : 'La contraseña debe tener al menos 8 caracteres.';
}
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
const nuevoToken = () => crypto.randomBytes(32).toString('base64url');

function leerCookie(req, nombre) {
  const c = req.headers.cookie || '';
  for (const parte of c.split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === nombre) return decodeURIComponent(v.join('='));
  }
  return null;
}
function ponerCookie(req, res, valor, maxAgeSeg) {
  const seguro = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(valor)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeg}${seguro}`);
}

module.exports = { ROLES_PIN, MAX_INTENTOS, MINUTOS_BLOQUEO, HORAS_SESION, COOKIE, hashClave, verificarClave, validarClave, hashToken, nuevoToken, leerCookie, ponerCookie };
