import { useEffect, useRef, useState } from 'react';
import { CalendarRange, FileDown, Printer, ShieldCheck } from 'lucide-react';
import { get, post } from '../api.js';
import { useApp } from '../store.jsx';
import { FilaVacia, Head } from '../ui.jsx';
import { CodLink, Confirmar } from '../modales.jsx';
import { fechaHora } from '../util.js';

function Movimientos({ filtro }) {
  const { D, yo, money, accion, setModal, toast } = useApp();
  const [f, setF] = useState({ fecha: '', punto: '', op: '', tipo: '', evento: '', ...filtro });
  const [evs, setEvs] = useState([]);
  useEffect(() => { get('eventos').then(setEvs).catch(() => {}); }, []);
  const [R, setR] = useState(null);
  const n = useRef(0);
  const firma = D.resumen?.n; // vuelve a consultar cuando hay movimientos nuevos

  useEffect(() => {
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    const yoN = ++n.current;
    get('movimientos?' + q).then((r) => { if (yoN === n.current) setR(r); }).catch(() => {});
  }, [f, firma]);

  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const L = R?.movs || [];
  const sum = (t) => (R?.sumas[t] || { total: 0 }).total;
  const puedeAnular = ['admin', 'supervisor'].includes(yo.rol);

  const csv = () => {
    if (!L.length) return toast('No hay movimientos para exportar', true);
    const q = (v) => { v = String(v ?? ''); return /[";\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    const filas = [['Fecha', 'Hora', 'Tipo', 'Método', 'Motivo', 'Manilla', 'Punto', 'Operador', 'Monto']].concat(L.map((m) => {
      const d = new Date(m.t);
      return [d.toLocaleDateString('es-BO'), d.toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit' }), m.tipo, m.met || '', m.motivo || '', m.cod, m.punto, m.op, String(m.monto).replace('.', ',')];
    }));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + filas.map((x) => x.map(q).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = 'movimientos-' + (f.fecha || new Date().toISOString().slice(0, 10)) + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
    toast('Exportados ' + L.length + ' movimientos');
  };
  const anular = (m) => setModal(
    <Confirmar titulo="Anular cobro" texto={`Cobro de ${money(-m.monto)} · manilla #${m.cod} · ${m.punto}. El saldo vuelve a la manilla.`}
      campo={{ label: 'Motivo (obligatorio)', placeholder: 'Ej.: monto digitado mal' }} boton="Anular y devolver saldo" peligro
      onSi={async (motivo) => {
        await accion(() => post(`movimientos/${m.id}/anular`, { motivo }), { ok: (r) => `Cobro anulado · ${money(r.devuelto)} devuelto`, silencio: true });
        setF({ ...f });
      }} />,
  );

  return (
    <>
      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="row">
          {evs.length > 0 && <div><label htmlFor="r-e">Evento</label><select id="r-e" value={f.evento} onChange={set('evento')}><option value="">Todos</option>{evs.map((e) => <option key={e.id} value={e.id}>{e.nombre}{e.fin ? '' : ' (abierto)'}</option>)}</select></div>}
          <div><label htmlFor="r-f">Fecha</label><input id="r-f" type="date" value={f.fecha} onChange={set('fecha')} /></div>
          <div><label htmlFor="r-p">Punto</label><select id="r-p" value={f.punto} onChange={set('punto')}><option value="">Todos</option>{(D.resumen?.puntosMov || []).map((x) => <option key={x}>{x}</option>)}</select></div>
          <div><label htmlFor="r-o">Operador</label><select id="r-o" value={f.op} onChange={set('op')}><option value="">Todos</option>{(D.resumen?.ops || []).map((x) => <option key={x}>{x}</option>)}</select></div>
          <div><label htmlFor="r-t">Tipo</label><select id="r-t" value={f.tipo} onChange={set('tipo')}><option value="">Todos</option>{['Recarga', 'Cobro', 'Anulación', 'Devolución', 'Traspaso'].map((x) => <option key={x}>{x}</option>)}</select></div>
          <div style={{ flex: '0 0 auto', display: 'flex', gap: 8 }}>
            <button className="btn" onClick={csv}><FileDown />Excel (CSV)</button>
            <a className="btn" href={'/jornada.html' + (f.fecha ? '?fecha=' + f.fecha : '')} target="_blank" rel="noreferrer"><Printer />Cierre de jornada</a>
          </div>
        </div>
      </div>
      <div className="kpis">
        {[['Movimientos', (R?.total || 0).toLocaleString('es-BO')], ['Recargas', money(sum('Recarga'))], ['Cobros', money(sum('Cobro'))], ['Anulaciones', money(sum('Anulación'))], ['Devoluciones', money(sum('Devolución'))]]
          .map(([a, b]) => <div className="kpi" key={a}><span>{a}</span><b>{b}</b></div>)}
      </div>
      <section className="panel flush">
        <div className="ph"><h3>Movimientos</h3>{L.length > 300 && <span className="muted">Mostrando 300 de {R.total.toLocaleString('es-BO')} · el CSV incluye hasta 3.000</span>}</div>
        <div className="tbl">
          <table>
            <thead><tr><th>Fecha y hora</th><th>Tipo</th><th>Manilla</th><th>Punto</th><th>Operador</th><th className="num">Monto</th><th /></tr></thead>
            <tbody>
              {!R ? <FilaVacia cols={7} titulo="Cargando…" />
                : L.length ? L.slice(0, 300).map((m) => (
                  <tr key={m.id}>
                    <td>{fechaHora(m.t)}</td>
                    <td>{m.tipo}{m.met && ' · ' + m.met}{m.motivo && <small> · {m.motivo}</small>}</td>
                    <td><CodLink cod={m.cod} /></td><td>{m.punto}</td><td>{m.op}</td>
                    <td className={'num ' + (m.monto > 0 ? 'plus' : 'minus')}>{m.monto > 0 ? '+ ' : '− '}{money(Math.abs(m.monto))}</td>
                    <td>{m.tipo === 'Cobro' && (m.anulado ? <span className="pill warn">Anulado</span> : puedeAnular && <button className="btn sm danger" onClick={() => anular(m)}>Anular</button>)}</td>
                  </tr>
                )) : <FilaVacia cols={7} titulo="Sin movimientos" texto="Las recargas, cobros y devoluciones aparecerán aquí." />}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function Turnos() {
  const { D, money } = useApp();
  const T = D.turnos || [];
  const f = (x) => (x ? fechaHora(x) : '—');
  return (
    <section className="panel flush">
      <div className="ph"><h3>Turnos de caja</h3></div>
      <div className="tbl">
        <table>
          <thead><tr><th>Cajero</th><th>Apertura</th><th>Cierre</th><th className="num">Inicial</th><th className="num">Esperado</th><th className="num">Contado</th><th className="num">Diferencia</th></tr></thead>
          <tbody>
            {T.length ? T.map((t) => { const d = t.diferencia; return (
              <tr key={t.id}>
                <td>{t.usuario}</td><td>{f(t.abierto)}</td><td>{t.cerrado ? f(t.cerrado) : <span className="pill ok">Abierto</span>}</td>
                <td className="num">{money(t.inicial)}</td><td className="num">{t.esperado == null ? '—' : money(t.esperado)}</td>
                <td className="num">{t.declarado == null ? '—' : money(t.declarado)}</td>
                <td className="num">{d == null ? '—' : <span className={'pill ' + (d === 0 ? 'ok' : 'bad')}>{d === 0 ? 'Cuadra' : d > 0 ? 'Sobra ' + money(d) : 'Falta ' + money(-d)}</span>}</td>
              </tr>); }) : <FilaVacia cols={7} titulo="Sin turnos todavía" texto="Los cajeros abren y cierran su turno desde Recargas." />}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Eventos({ verMovs }) {
  const { money, D } = useApp();
  const [L, setL] = useState(null);
  const firma = D.resumen?.n;
  useEffect(() => { get('eventos').then(setL).catch(() => setL([])); }, [firma, D.evento?.id]);
  return (
    <section className="panel flush">
      <div className="ph"><h3><CalendarRange size={17} style={{ verticalAlign: -3, marginRight: 6 }} />Eventos</h3><span className="muted">Abre y cierra eventos desde Inicio</span></div>
      <div className="tbl">
        <table>
          <thead><tr><th>Evento</th><th>Inicio</th><th>Cierre</th><th className="num">Manillas</th><th className="num">Recargas</th><th className="num">Ventas netas</th><th className="num">Cobros</th><th className="num">Devoluciones</th><th /></tr></thead>
          <tbody>
            {!L ? <FilaVacia cols={9} titulo="Cargando…" /> : L.length ? L.map((e) => (
              <tr key={e.id}>
                <td><strong>{e.nombre}</strong></td><td>{fechaHora(e.inicio)}</td>
                <td>{e.fin ? fechaHora(e.fin) : <span className="pill ok">Abierto</span>}</td>
                <td className="num">{e.manillas.toLocaleString('es-BO')}</td>
                <td className="num">{money(e.rec)}</td><td className="num"><strong>{money(e.ventas)}</strong></td>
                <td className="num">{e.nCobros.toLocaleString('es-BO')}</td><td className="num">{money(e.dev)}</td>
                <td><button className="btn sm" onClick={() => verMovs(e.id)}>Ver movimientos</button></td>
              </tr>
            )) : <FilaVacia cols={9} titulo="Sin eventos todavía" texto="Un administrador o supervisor abre el evento desde Inicio; todo lo que se mueve queda asociado a él." />}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Auditoria() {
  const [L, setL] = useState(null);
  useEffect(() => { get('auditoria').then(setL).catch(() => setL([])); }, []);
  return (
    <section className="panel flush">
      <div className="ph"><h3><ShieldCheck size={17} style={{ verticalAlign: -3, marginRight: 6 }} />Registro de auditoría</h3><span className="muted">Cambios de configuración y acciones sensibles</span></div>
      <div className="tbl">
        <table>
          <thead><tr><th>Fecha y hora</th><th>Usuario</th><th>Acción</th><th>Detalle</th></tr></thead>
          <tbody>
            {!L ? <FilaVacia cols={4} titulo="Cargando…" /> : L.length ? L.slice(0, 200).map((a) => (
              <tr key={a.id}><td>{fechaHora(a.t)}</td><td>{a.usuario}</td><td>{a.accion}</td><td style={{ whiteSpace: 'normal', minWidth: 220 }}>{a.detalle}</td></tr>
            )) : <FilaVacia cols={4} titulo="Sin registros todavía" />}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const TABS = [['mov', 'Movimientos', Movimientos], ['ev', 'Eventos', Eventos], ['turnos', 'Turnos de caja', Turnos], ['aud', 'Auditoría', Auditoria]];
export default function Reportes() {
  const [t, setT] = useState('mov');
  const [filtro, setFiltro] = useState(null);
  const P = TABS.find((x) => x[0] === t)[2];
  const verMovs = (id) => { setFiltro({ evento: String(id) }); setT('mov'); };
  return (
    <>
      <Head titulo="Reportes" sub="Movimientos, eventos, turnos de caja y auditoría. Todo calculado sobre el historial completo." />
      <div className="subnav" role="tablist">
        {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={t === k} onClick={() => { setFiltro(null); setT(k); }}>{l}</button>)}
      </div>
      <P key={JSON.stringify(filtro)} filtro={filtro} verMovs={verMovs} />
    </>
  );
}
