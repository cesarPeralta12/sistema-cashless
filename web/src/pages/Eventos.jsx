import { useEffect, useState } from 'react';
import { CalendarPlus, CalendarRange } from 'lucide-react';
import { get } from '../api.js';
import { useApp } from '../store.jsx';
import { FilaVacia, Head } from '../ui.jsx';
import { NuevoEvento, SelloIpass, useCambiarEvento } from '../Evento.jsx';
import { ConexionIpass, EventoConfig } from './Config.jsx';
import { fechaHora } from '../util.js';

// Eventos: los propios y los que llegan de iPass. Se elige con cuál trabajar y se configura el que está en uso.
const primeraFecha = (e) => {
  const f = (e.ipass?.funciones || []).filter((x) => !x.cancelada && x.inicio);
  return f.length ? `${f.length} fecha(s) desde ${new Date(f[0].inicio).toLocaleDateString('es-BO', { day: 'numeric', month: 'short', year: 'numeric' })}` : null;
};

export default function Eventos() {
  const { D, yo, money, setModal } = useApp();
  const cambiar = useCambiarEvento();
  const [L, setL] = useState(null), [filtro, setFiltro] = useState('');
  const firma = (D.eventos || []).map((e) => e.id + ':' + (e.ipass?.sync || '') + (e.fin || '')).join(',');
  useEffect(() => { get('eventos').then(setL).catch(() => setL([])); }, [firma, D.evento?.id]);
  const admin = yo.rol === 'admin';
  const V = (L || []).filter((e) => !filtro || (filtro === 'ipass' ? e.ipass : filtro === 'propios' ? !e.ipass : filtro === 'abiertos' ? !e.fin : e.fin));

  return (
    <>
      <Head titulo="Eventos" sub="Eventos propios y eventos de iPass con cashless. Todo (manillas, cobros, reportes) se maneja dentro de cada evento.">
        <button className="btn primary" onClick={() => setModal(<NuevoEvento />)}><CalendarPlus />Nuevo evento</button>
      </Head>
      <div className="grid g2" style={{ marginBottom: 16, alignItems: 'start' }}>
        {admin && <ConexionIpass />}
      </div>
      <section className="panel flush" style={{ marginBottom: 16 }}>
        <div className="ph">
          <h3><CalendarRange size={17} style={{ verticalAlign: -3, marginRight: 6 }} />Todos los eventos</h3>
          <select value={filtro} onChange={(e) => setFiltro(e.target.value)} aria-label="Filtrar eventos" style={{ width: 'auto' }}>
            <option value="">Todos</option><option value="ipass">De iPass</option><option value="propios">Propios</option>
            <option value="abiertos">Abiertos</option><option value="cerrados">Cerrados</option>
          </select>
        </div>
        <div className="tbl">
          <table>
            <thead><tr><th>Evento</th><th>Origen</th><th>Estado</th><th className="num">Manillas</th><th className="num">Recargas</th><th className="num">Ventas netas</th><th className="num">Saldo</th><th /></tr></thead>
            <tbody>
              {!L ? <FilaVacia cols={8} titulo="Cargando…" /> : V.length ? V.map((e) => (
                <tr key={e.id}>
                  <td style={{ minWidth: 240 }}><strong>{e.nombre}</strong><br /><small className="muted">{[e.lugar, primeraFecha(e)].filter(Boolean).join(' · ') || '—'}</small></td>
                  <td style={{ whiteSpace: 'nowrap' }}>{e.ipass ? <SelloIpass ev={e} /> : <span className="pill">Propio</span>}</td>
                  <td>{e.fin ? <span className="pill warn">Cerrado {fechaHora(e.fin)}</span> : <span className="pill ok">Abierto</span>}</td>
                  <td className="num">{e.manillas.toLocaleString('es-BO')}</td>
                  <td className="num">{money(e.rec)}</td><td className="num"><strong>{money(e.ventas)}</strong></td><td className="num">{money(e.saldo)}</td>
                  <td>{e.id === D.evento?.id ? <span className="pill acc">En uso</span> : <button className="btn sm" onClick={() => cambiar(e.id)}>Trabajar en este</button>}</td>
                </tr>
              )) : <FilaVacia cols={8} titulo={filtro ? 'Ningún evento con ese filtro' : 'Sin eventos todavía'} />}
            </tbody>
          </table>
        </div>
      </section>
      {admin && D.evento && (
        <>
          <h3 style={{ margin: '8px 0 12px' }}>Evento en uso: {D.evento.nombre}</h3>
          <EventoConfig key={D.evento.id} />
        </>
      )}
    </>
  );
}
