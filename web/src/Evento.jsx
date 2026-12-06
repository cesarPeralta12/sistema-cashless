import { useState } from 'react';
import { CalendarCheck, CalendarPlus, CalendarX, Link2, Lock, MapPin, RotateCcw } from 'lucide-react';
import { post } from './api.js';
import { useApp } from './store.jsx';
import { Confirmar } from './modales.jsx';
import { fechaHora } from './util.js';

// Todo el sistema trabaja dentro de un evento: manillas, puntos, productos, recargas, cobros y reportes.
const PUEDE_EVENTOS = ['admin', 'supervisor'];
const VENCE_TXT = { no: 'el saldo no vence', cortesia: 'vence el crédito incluido', todo: 'vence todo el saldo' };

// Eventos que vienen de la ticketera iPass (docs/integracion-ipass.md).
const ESTADO_IPASS = { DRAFT: 'Borrador', PENDING_REVIEW: 'En revisión', PUBLISHED: 'Publicado', CANCELLED: 'Cancelado' };
const fechaCorta = (iso) => new Date(iso).toLocaleString('es-BO', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export function SelloIpass({ ev }) {
  if (!ev?.ipass) return null;
  const i = ev.ipass;
  return (
    <span className={'pill ' + (i.activo ? 'ok' : 'warn')} title={`Evento de iPass · ${ESTADO_IPASS[i.estado] || i.estado}${i.activo ? '' : ' · ya no usa cashless'}`}>
      <Link2 size={12} style={{ verticalAlign: -2, marginRight: 4 }} />iPass{i.org ? ' · ' + i.org : ''}{i.activo ? '' : ' · ' + (i.estado === 'CANCELLED' ? 'cancelado' : 'sin cashless')}
    </span>
  );
}
export function FuncionesIpass({ ev }) {
  const F = ev?.ipass?.funciones || [];
  if (!F.length) return <span className="muted">Sin funciones cargadas en iPass.</span>;
  return (
    <ul className="lista-fn">
      {F.map((f) => (
        <li key={f.id} className={f.cancelada ? 'tachado' : ''}>
          <b>{f.inicio ? fechaCorta(f.inicio) : 'Sin fecha'}</b>
          <span className="muted">{[f.recinto, f.ciudad].filter(Boolean).join(' · ')}{f.cancelada ? ' · cancelada' : ''}</span>
        </li>
      ))}
    </ul>
  );
}
export { ESTADO_IPASS };

// Cambia el evento con el que trabaja la sesión.
export function useCambiarEvento() {
  const { cargar, toast } = useApp();
  return async (id) => {
    try {
      const r = await post('sesion/evento', { id: Number(id) });
      await cargar();
      toast('Trabajando en ' + r.evento.nombre);
    } catch (e) { toast(e.message, true); }
  };
}

// Selector compacto (menú lateral y barra superior).
export function SelectorEvento({ compacto }) {
  const { D } = useApp();
  const cambiar = useCambiarEvento();
  if (!D.evento) return null;
  const L = D.eventos || [];
  if (L.length < 2) {
    return <div className={'ev-sel' + (compacto ? ' compacto' : '')} title="Evento en uso"><CalendarCheck /><span>{D.evento.nombre}</span></div>;
  }
  return (
    <label className={'ev-sel' + (compacto ? ' compacto' : '')} title="Cambiar de evento">
      <CalendarCheck />
      <select value={D.evento.id} onChange={(e) => cambiar(e.target.value)} aria-label="Evento en uso">
        {L.map((e) => <option key={e.id} value={e.id}>{e.nombre}{e.ipass ? ' · iPass' : ''}{e.fin ? ' (cerrado)' : ''}</option>)}
      </select>
    </label>
  );
}

// Formulario para crear un evento (opcionalmente copiando la configuración de otro).
export function NuevoEvento() {
  const { D, cargar, setModal, toast } = useApp();
  const [f, setF] = useState({ nombre: '', lugar: '', moneda: D.evento?.moneda || 'Bs', copiarDe: D.evento ? String(D.evento.id) : '' });
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const crear = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const ev = await post('eventos', { ...f, copiarDe: f.copiarDe ? Number(f.copiarDe) : null });
      await cargar();
      setModal(null);
      toast(`Evento «${ev.nombre}» creado. Ya estás trabajando en él.`);
    } catch (z) { setErr(z.message); }
    setBusy(false);
  };
  return (
    <form className="dialog sm" onSubmit={crear}>
      <header><h4>Nuevo evento</h4></header>
      <div className="body form">
        <p className="muted" style={{ margin: 0 }}>Cada evento tiene sus propias manillas, puntos, productos, recargas, cobros, cierres y reportes, independientes de la ticketera.</p>
        <div><label htmlFor="ne-n">Nombre del evento</label><input id="ne-n" value={f.nombre} onChange={set('nombre')} placeholder="Ej.: Festival de verano 2027" maxLength={60} autoFocus /></div>
        <div className="row">
          <div><label htmlFor="ne-l">Lugar (opcional)</label><input id="ne-l" value={f.lugar} onChange={set('lugar')} placeholder="Ej.: Sucre" maxLength={80} /></div>
          <div style={{ flex: '0 1 100px' }}><label htmlFor="ne-m">Moneda</label><input id="ne-m" value={f.moneda} onChange={set('moneda')} maxLength={5} /></div>
        </div>
        {(D.eventos || []).length > 0 && (
          <div><label htmlFor="ne-c">Copiar configuración de</label>
            <select id="ne-c" value={f.copiarDe} onChange={set('copiarDe')}>
              <option value="">No copiar: empezar vacío</option>
              {D.eventos.map((e) => <option key={e.id} value={e.id}>{e.nombre}</option>)}
            </select>
            <small className="muted">Copia puntos, productos, tipos de cliente, métodos de recarga, reglas y operadores. No copia manillas ni movimientos.</small></div>
        )}
        {err && <div className="msg err">{err}</div>}
      </div>
      <footer><button type="button" className="btn" onClick={() => setModal(null)}>Cancelar</button><button className="btn primary" disabled={busy || !f.nombre.trim()}>Crear evento</button></footer>
    </form>
  );
}

// Barra del evento en Inicio: datos, estado y acciones.
export default function EventoBar() {
  const { D, yo, accion, setModal, money } = useApp();
  const ev = D.evento;
  if (!ev) return null;
  const puede = PUEDE_EVENTOS.includes(yo.rol);
  const saldo = D.resumen?.saldo || 0;

  const cerrar = () => setModal(
    <Confirmar titulo={`Cerrar ${ev.nombre}`} boton="Cerrar evento" peligro
      texto={`Ya no se podrán recargar, cobrar ni devolver saldo en este evento. Su resumen queda en Reportes. Política de vencimiento: ${VENCE_TXT[ev.vence] || VENCE_TXT.no}${ev.vence !== 'no' && !ev.vencido && saldo > 0 ? ` (hoy hay ${money(saldo)} en manillas)` : ''}.`}
      onSi={() => accion(() => post(`eventos/${ev.id}/cerrar`), { ok: (r) => 'Evento cerrado' + (r.vencido ? ` · venció ${money(r.vencido.total)} en ${r.vencido.n} manillas` : ''), silencio: true })} />,
  );
  const reabrir = () => setModal(
    <Confirmar titulo={`Reabrir ${ev.nombre}`} texto="El evento vuelve a aceptar operaciones." boton="Reabrir evento"
      onSi={() => accion(() => post(`eventos/${ev.id}/reabrir`), { ok: 'Evento reabierto', silencio: true })} />,
  );

  return (
    <div className={'evento-bar' + (ev.fin ? ' cerrado' : '')}>
      <span className="dot" />
      <div>
        <b>{ev.fin ? <Lock size={15} style={{ verticalAlign: -2, marginRight: 6 }} /> : <CalendarCheck size={15} style={{ verticalAlign: -2, marginRight: 6 }} />}{ev.nombre} <SelloIpass ev={ev} /></b>
        <small>
          {ev.lugar && <><MapPin size={12} style={{ verticalAlign: -1 }} /> {ev.lugar} · </>}
          {ev.fin ? `Cerrado ${fechaHora(ev.fin)} por ${ev.cerro} · solo consulta` : `Abierto ${fechaHora(ev.inicio)} por ${ev.abrio}`} · {ev.moneda}
          {ev.ipass?.funciones?.length > 0 && <> · {ev.ipass.funciones.filter((f) => !f.cancelada).length} función(es) desde {fechaCorta(ev.ipass.funciones.find((f) => !f.cancelada)?.inicio || ev.ipass.funciones[0].inicio)}</>}
        </small>
      </div>
      {puede && <button className="btn" onClick={() => setModal(<NuevoEvento />)}><CalendarPlus />Nuevo evento</button>}
      {puede && !ev.fin && <button className="btn" onClick={cerrar}><CalendarX />Cerrar evento</button>}
      {yo.rol === 'admin' && ev.fin && <button className="btn" onClick={reabrir}><RotateCcw />Reabrir</button>}
    </div>
  );
}

// Pantalla cuando la sesión todavía no tiene evento (varios abiertos o ninguno asignado).
export function ElegirEvento() {
  const { D, yo, setModal, salir } = useApp();
  const cambiar = useCambiarEvento();
  const L = D.eventos || [];
  return (
    <div className="splash" style={{ padding: 20 }}>
      <div className="dialog" style={{ maxWidth: 520, width: '100%' }}>
        <header><div><h4>Elige el evento</h4><div className="muted">Hola {yo.nombre}. Todo lo que hagas quedará en el evento que elijas.</div></div></header>
        <div className="body">
          {L.length ? (
            <div className="stack" style={{ gap: 8 }}>
              {L.map((e) => (
                <button key={e.id} className="btn block" style={{ justifyContent: 'space-between' }} onClick={() => cambiar(e.id)}>
                  <span><strong>{e.nombre}</strong>{e.lugar ? ' · ' + e.lugar : ''} <SelloIpass ev={e} /></span>
                  <span className={'pill ' + (e.fin ? 'warn' : 'ok')}>{e.fin ? 'Cerrado' : 'Abierto'}</span>
                </button>
              ))}
            </div>
          ) : <p className="muted" style={{ margin: 0 }}>No tienes eventos asignados. Pide a un administrador que te asigne a uno.</p>}
        </div>
        <footer>
          <button className="btn" onClick={() => salir()}>Cerrar sesión</button>
          {PUEDE_EVENTOS.includes(yo.rol) && <button className="btn primary" onClick={() => setModal(<NuevoEvento />)}><CalendarPlus />Nuevo evento</button>}
        </footer>
      </div>
    </div>
  );
}
