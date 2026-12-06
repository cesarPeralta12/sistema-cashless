import { useEffect, useRef, useState } from 'react';
import { CalendarRange, FileDown, Printer, ShieldCheck } from 'lucide-react';
import { get, post } from '../api.js';
import { useApp } from '../store.jsx';
import { FilaVacia, Head } from '../ui.jsx';
import { CodLink, Confirmar } from '../modales.jsx';
import { useCambiarEvento } from '../Evento.jsx';
import { fechaHora } from '../util.js';

function Movimientos({ filtro }) {
  const { D, yo, money, accion, setModal, toast } = useApp();
  const [f, setF] = useState({ fecha: '', punto: '', op: '', tipo: '', ...filtro });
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
    a.download = 'movimientos-' + (D.evento?.nombre || 'evento').replace(/[^\w-]+/g, '_') + '-' + (f.fecha || new Date().toISOString().slice(0, 10)) + '.csv';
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
          <div><label htmlFor="r-f">Fecha</label><input id="r-f" type="date" value={f.fecha} onChange={set('fecha')} /></div>
          <div><label htmlFor="r-p">Punto</label><select id="r-p" value={f.punto} onChange={set('punto')}><option value="">Todos</option>{(D.resumen?.puntosMov || []).map((x) => <option key={x}>{x}</option>)}</select></div>
          <div><label htmlFor="r-o">Operador</label><select id="r-o" value={f.op} onChange={set('op')}><option value="">Todos</option>{(D.resumen?.ops || []).map((x) => <option key={x}>{x}</option>)}</select></div>
          <div><label htmlFor="r-t">Tipo</label><select id="r-t" value={f.tipo} onChange={set('tipo')}><option value="">Todos</option>{['Recarga', 'Cobro', 'Anulación', 'Devolución', 'Traspaso', 'Ajuste', 'Crédito', 'Vencimiento'].map((x) => <option key={x}>{x}</option>)}</select></div>
          <div style={{ flex: '0 0 auto', display: 'flex', gap: 8 }}>
            <a className="btn primary" href={'/api/reporte.xlsx' + (f.fecha ? '?fecha=' + f.fecha : '')} title="Resumen, movimientos, medios de pago, productos, puntos, operadores, devoluciones y conciliación"><FileDown />Excel completo</a>
            <button className="btn" onClick={csv}>CSV</button>
            <a className="btn" href={'/jornada.html' + (f.fecha ? '?fecha=' + f.fecha : '')} target="_blank" rel="noreferrer"><Printer />Cierre de jornada</a>
          </div>
        </div>
      </div>
      <div className="kpis">
        {[['Movimientos', (R?.total || 0).toLocaleString('es-BO')], ['Recargas', money(sum('Recarga'))], ['Cobros', money(sum('Cobro'))], ['Anulaciones', money(sum('Anulación'))], ['Devoluciones', money(sum('Devolución'))], ['Ajustes', money(sum('Ajuste'))], ['Crédito incluido', money(sum('Crédito'))], ['Vencido', money(sum('Vencimiento'))]]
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

function Eventos() {
  const { money, D } = useApp();
  const cambiar = useCambiarEvento();
  const [L, setL] = useState(null);
  const firma = D.resumen?.n;
  useEffect(() => { get('eventos').then(setL).catch(() => setL([])); }, [firma, D.evento?.id]);
  return (
    <section className="panel flush">
      <div className="ph"><h3><CalendarRange size={17} style={{ verticalAlign: -3, marginRight: 6 }} />Eventos</h3><span className="muted">Crea y cierra eventos desde Inicio. Cada evento tiene sus reportes propios.</span></div>
      <div className="tbl">
        <table>
          <thead><tr><th>Evento</th><th>Inicio</th><th>Cierre</th><th className="num">Manillas</th><th className="num">Recargas</th><th className="num">Ventas netas</th><th className="num">Cobros</th><th className="num">Devoluciones</th><th className="num">Saldo</th><th /></tr></thead>
          <tbody>
            {!L ? <FilaVacia cols={10} titulo="Cargando…" /> : L.length ? L.map((e) => (
              <tr key={e.id}>
                <td><strong>{e.nombre}</strong>{e.lugar && <><br /><small className="muted">{e.lugar}</small></>}</td><td>{fechaHora(e.inicio)}</td>
                <td>{e.fin ? fechaHora(e.fin) : <span className="pill ok">Abierto</span>}</td>
                <td className="num">{e.manillas.toLocaleString('es-BO')}</td>
                <td className="num">{money(e.rec)}</td><td className="num"><strong>{money(e.ventas)}</strong></td>
                <td className="num">{e.nCobros.toLocaleString('es-BO')}</td><td className="num">{money(e.dev)}</td><td className="num">{money(e.saldo)}</td>
                <td>{e.id === D.evento?.id ? <span className="pill acc">En uso</span> : <button className="btn sm" onClick={() => cambiar(e.id)}>Trabajar en este</button>}</td>
              </tr>
            )) : <FilaVacia cols={10} titulo="Sin eventos todavía" />}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// Conciliación: cada manilla debe tener un saldo igual a la suma de sus movimientos.
function Conciliacion() {
  const { D, money } = useApp();
  const [C, setC] = useState(null), [n, setN] = useState(0);
  useEffect(() => { setC(null); get('conciliacion').then(setC).catch((e) => setC({ error: e.message })); }, [n, D.evento?.id]);
  if (!C) return <div className="panel"><p className="muted">Revisando manilla por manilla…</p></div>;
  if (C.error) return <div className="panel"><div className="msg err">{C.error}</div></div>;
  return (
    <div className="stack">
      <div className={'panel concil ' + (C.ok ? 'ok' : 'bad')}>
        <ShieldCheck size={28} />
        <div>
          <b>{C.ok ? 'Todo cuadra' : `${C.diferencias.length} manilla(s) no cuadran`}</b>
          <span className="muted">{C.revisadas.toLocaleString('es-BO')} manillas revisadas ({C.conMovimientos.toLocaleString('es-BO')} con movimientos) · saldo total {money(C.saldoTotal)} · suma de movimientos {money(C.sumaMovimientos)}</span>
        </div>
        <button className="btn" onClick={() => setN(n + 1)}>Volver a revisar</button>
      </div>
      {!C.ok && (
        <section className="panel flush">
          <div className="ph"><h3>Diferencias</h3><span className="muted">Revisa sus movimientos en la ficha. Una diferencia indica un cambio fuera del sistema.</span></div>
          <div className="tbl"><table>
            <thead><tr><th>Manilla</th><th>Estado</th><th>Titular</th><th className="num">Saldo</th><th className="num">Suma de movimientos</th><th className="num">Diferencia</th><th className="num">Crédito incl. / suma</th></tr></thead>
            <tbody>{C.diferencias.map((d) => (
              <tr key={d.cod}><td><CodLink cod={d.cod} /></td><td>{d.est}</td><td>{d.cli || '—'}</td><td className="num">{money(d.saldo)}</td><td className="num">{money(d.suma)}</td>
                <td className="num"><span className="pill bad">{money(d.dif)}</span></td><td className="num">{money(d.cortesia)} / {money(d.sumaCort)}</td></tr>
            ))}</tbody>
          </table></div>
          {C.sinManilla.length > 0 && <p className="muted" style={{ padding: '0 20px 14px' }}>Movimientos de códigos que ya no existen: {C.sinManilla.join(', ')}</p>}
        </section>
      )}
    </div>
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

const TABS = [['mov', 'Movimientos', Movimientos], ['conc', 'Conciliación', Conciliacion], ['ev', 'Eventos', Eventos], ['turnos', 'Turnos de caja', Turnos], ['aud', 'Auditoría', Auditoria]];
export default function Reportes() {
  const { D } = useApp();
  const [t, setT] = useState('mov');
  const [filtro, setFiltro] = useState(null);
  const P = TABS.find((x) => x[0] === t)[2];
  return (
    <>
      <Head titulo="Reportes" sub={`Movimientos, turnos de caja y auditoría de ${D.evento?.nombre || 'este evento'}. Todo calculado sobre el historial completo.`} />
      <div className="subnav" role="tablist">
        {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={t === k} onClick={() => { setFiltro(null); setT(k); }}>{l}</button>)}
      </div>
      <P key={JSON.stringify(filtro) + (D.evento?.id || '')} filtro={filtro} />
    </>
  );
}
