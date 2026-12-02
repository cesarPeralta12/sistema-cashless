import { CalendarCheck, CalendarPlus, CalendarX } from 'lucide-react';
import { post } from './api.js';
import { useApp } from './store.jsx';
import { Confirmar } from './modales.jsx';
import { fechaHora } from './util.js';

// Evento en curso (una noche, una fecha del festival…): todo lo que se mueve queda asociado a él.
export default function EventoBar() {
  const { D, yo, accion, setModal } = useApp();
  const ev = D.evento;
  const puede = ['admin', 'supervisor'].includes(yo.rol);

  const abrir = () => setModal(
    <Confirmar titulo="Abrir evento" texto="Las recargas, cobros y devoluciones quedarán asociadas a este evento hasta que lo cierres."
      campo={{ label: 'Nombre del evento', placeholder: 'Ej.: Viernes 5 de diciembre' }} boton="Abrir evento"
      onSi={(nombre) => accion(() => post('eventos', { nombre }), { ok: 'Evento abierto', silencio: true })} />,
  );
  const cerrar = () => setModal(
    <Confirmar titulo={`Cerrar ${ev.nombre}`} texto="Los movimientos siguientes ya no se sumarán a este evento. Su resumen queda en Reportes → Eventos." boton="Cerrar evento" peligro
      onSi={() => accion(() => post('eventos/cerrar'), { ok: 'Evento cerrado', silencio: true })} />,
  );

  if (!ev) {
    if (!puede) return null;
    return (
      <div className="evento-bar cerrado">
        <span className="dot" />
        <div><b>Sin evento abierto</b><small>Abre un evento para tener reportes separados por noche o por fecha.</small></div>
        <button className="btn primary" onClick={abrir}><CalendarPlus />Abrir evento</button>
      </div>
    );
  }
  return (
    <div className="evento-bar">
      <span className="dot" />
      <div><b><CalendarCheck size={15} style={{ verticalAlign: -2, marginRight: 6 }} />{ev.nombre}</b><small>Abierto {fechaHora(ev.inicio)} por {ev.abrio}</small></div>
      {puede && <button className="btn" onClick={cerrar}><CalendarX />Cerrar evento</button>}
    </div>
  );
}
