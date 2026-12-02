import { useEffect, useState } from 'react';
import { Eye, EyeOff, Inbox } from 'lucide-react';
import { useApp } from './store.jsx';

export const Icono = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="7" width="18" height="10" rx="5" /><path d="M8 12h.01M12 12h4" />
  </svg>
);

export function Logo({ marca, className = '' }) {
  const img = marca?.logo;
  return <span className={'logo ' + (img ? 'img ' : '') + className}>{img ? <img alt="" src={'/' + img} /> : <Icono />}</span>;
}

export function Head({ titulo, sub, children }) {
  return (
    <div className="head">
      <div><h1>{titulo}</h1>{sub && <p>{sub}</p>}</div>
      {children && <div className="acts">{children}</div>}
    </div>
  );
}

export function Panel({ titulo, icono: I, sub, children, className = '' }) {
  return (
    <section className={'panel ' + className}>
      {titulo && <h3>{I && <I />}{titulo}</h3>}
      {sub && <p className="sub">{sub}</p>}
      {children}
    </section>
  );
}

export function Kpi({ label, valor, icono: I, color }) {
  return (
    <div className="kpi" style={color ? { '--kc': color } : undefined}>
      <span>{I && <i><I /></i>}{label}</span>
      <b title={String(valor)}>{valor}</b>
    </div>
  );
}

export const Estado = ({ e }) => <span className={'pill ' + ({ Activa: 'ok', Bloqueada: 'bad', Cerrada: 'warn' }[e] || '')}>{e}</span>;

export const Vacio = ({ titulo, texto, icono: I = Inbox }) => (
  <div className="empty"><I /><b>{titulo}</b>{texto}</div>
);
export const FilaVacia = ({ cols, ...p }) => <tr><td colSpan={cols}><Vacio {...p} /></td></tr>;

export const Msg = ({ m }) => (m ? <div className={'msg' + (m.err ? ' err' : m.info ? ' info' : '')}>{m.texto}</div> : null);

// Formulario con mensaje propio: ejecuta la acción y muestra el resultado debajo.
export function useMsg() {
  const [m, setM] = useState(null);
  const { accion } = useApp();
  const correr = async (fn, ok) => {
    setM(null);
    try {
      const r = await accion(fn, { silencio: true });
      if (ok) setM({ texto: typeof ok === 'function' ? ok(r) : ok });
      return r;
    } catch (e) { setM({ texto: e.message, err: true }); return null; }
  };
  return [m, setM, correr];
}

export function Clave({ id, value, onChange, pin, autoFocus, nuevo }) {
  const [ver, setVer] = useState(false);
  return (
    <div className="pw">
      <input id={id} type={ver ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus}
        inputMode={pin ? 'numeric' : 'text'} autoComplete={nuevo ? 'new-password' : pin ? 'one-time-code' : 'current-password'} />
      <button type="button" onClick={() => setVer(!ver)} aria-label={ver ? 'Ocultar' : 'Mostrar'} aria-pressed={ver}>{ver ? <EyeOff /> : <Eye />}</button>
    </div>
  );
}

export function Dialogo({ titulo, sub, children, pie, chico, extra }) {
  const { setModal } = useApp();
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') setModal(null); };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [setModal]);
  return (
    <div className={'dialog' + (chico ? ' sm' : '')} role="dialog" aria-label={titulo}>
      <header><div><h4>{titulo}</h4>{sub && <div className="muted">{sub}</div>}</div>{extra}</header>
      <div className="body">{children}</div>
      <footer>{pie ?? <button className="btn primary" onClick={() => setModal(null)}>Cerrar</button>}</footer>
    </div>
  );
}
