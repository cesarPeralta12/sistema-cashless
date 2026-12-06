// Conexión con el servidor. Toda la información vive en el servidor (/api).
let alExpirar = () => {};
export const onSesionExpirada = (fn) => { alExpirar = fn; };
let alElegir = () => {};
// El servidor pide elegir evento (p. ej. se quitó el acceso al evento en uso).
export const onElegirEvento = (fn) => { alElegir = fn; };

export async function api(method, path, body) {
  let r;
  try {
    r = await fetch('/api/' + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    // e.red: no sabemos si la operación llegó al servidor; se reintenta con el mismo identificador.
    throw Object.assign(new Error('Sin conexión con el servidor. Revisa tu internet e inténtalo de nuevo.'), { red: true });
  }
  // Si no llega JSON, el servidor no está respondiendo (p. ej. un despliegue mal configurado).
  if (!(r.headers.get('content-type') || '').includes('application/json')) {
    throw Object.assign(new Error('El servidor no está respondiendo. Inténtalo de nuevo en un momento.'), { red: true });
  }
  let j = {};
  try { j = await r.json(); } catch { /* sin cuerpo */ }
  if (r.status === 401 && path !== 'login' && path !== 'yo') alExpirar(j.error);
  if (!r.ok) {
    const e = new Error(j.error || `Error del servidor (${r.status}).`);
    e.status = r.status;
    if (j.elegirEvento) { e.elegirEvento = true; alElegir(); }
    throw e;
  }
  return j;
}

export const get = (p) => api('GET', p);
export const post = (p, b) => api('POST', p, b);
export const put = (p, b) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);
