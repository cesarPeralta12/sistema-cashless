import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { get, onElegirEvento, onSesionExpirada, post } from './api.js';
import { fmtNum } from './util.js';

const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

const VACIO = { puntos: [], usuarios: [], tipos: [], tiposInfo: [], metodos: [], manillas: {}, movs: [], productos: [], turnos: [], moneda: 'Bs', pol: { devolver: true, mantener: true, cerrar: true }, resumen: null, miTurno: null, marca: null, limCobro: 0, incidencias: 0, evento: null, eventos: [], cargado: false };

// Aplica nombre, color y logo del cliente a toda la pantalla.
export function aplicarMarca(m) {
  if (!m) return;
  document.title = m.nombre || 'Sistema Cashless';
  const r = document.documentElement;
  if (m.color && m.color.toLowerCase() !== '#2457d6') { r.dataset.brand = ''; r.style.setProperty('--brand', m.color); }
  else { delete r.dataset.brand; r.style.removeProperty('--brand'); }
}

export function AppProvider({ children }) {
  const [yo, setYo] = useState(undefined); // undefined = comprobando, null = sin sesión
  const [D, setD] = useState(VACIO);
  const [aviso, setAviso] = useState('');
  const [toasts, setToasts] = useState([]);
  const [modal, setModal] = useState(null);
  const ocupado = useRef(false); // pausa la actualización automática (p. ej. durante un cobro)

  const toast = useCallback((texto, err) => {
    const id = Math.random();
    setToasts((t) => [...t, { id, texto, err }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 2800);
  }, []);

  const cargar = useCallback(async () => {
    const d = await get('estado');
    setD({ ...VACIO, ...d, cargado: true });
    aplicarMarca(d.marca);
    return d;
  }, []);

  // Ejecuta una acción en el servidor, recarga los datos y avisa el resultado.
  const accion = useCallback(async (fn, { ok, silencio } = {}) => {
    try {
      const r = await fn();
      await cargar().catch(() => {});
      if (ok) toast(typeof ok === 'function' ? ok(r) : ok);
      return r ?? true;
    } catch (e) {
      if (!silencio) toast(e.message, true);
      throw e;
    }
  }, [cargar, toast]);

  const entrar = useCallback(async (u) => { setYo(u); setAviso(''); await cargar(); }, [cargar]);
  const salir = useCallback(async (msg) => {
    try { await post('logout'); } catch { /* igual se cierra */ }
    setYo(null); setD(VACIO); setModal(null); setAviso(msg || '');
  }, []);

  useEffect(() => {
    onElegirEvento(() => { cargar().catch(() => {}); });
    onSesionExpirada((msg) => { setYo(null); setModal(null); setAviso(msg || 'Tu sesión expiró. Vuelve a iniciar sesión.'); });
    (async () => {
      try { const u = await get('yo'); setYo(u); await cargar(); }
      catch { setYo(null); }
    })();
  }, [cargar]);

  // Mantener los datos al día cuando otros usuarios operan (cada 10 s, con la pestaña visible).
  useEffect(() => {
    if (!yo) return;
    const t = setInterval(() => {
      const enCampo = document.activeElement?.matches?.('input,select,textarea');
      if (!document.hidden && !ocupado.current && !enCampo && !modal) cargar().catch(() => {});
    }, 10000);
    return () => clearInterval(t);
  }, [yo, modal, cargar]);

  const money = useCallback((n) => `${D.moneda} ${fmtNum(n || 0)}`, [D.moneda]);

  return (
    <Ctx.Provider value={{ yo, D, cargar, accion, toast, modal, setModal, money, entrar, salir, aviso, ocupado }}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={'toast' + (t.err ? ' err' : '')}>{t.texto}</div>)}
      </div>
      {modal && (
        <div className="modal" onMouseDown={(e) => { if (e.target === e.currentTarget) setModal(null); }}>
          {modal}
        </div>
      )}
    </Ctx.Provider>
  );
}
