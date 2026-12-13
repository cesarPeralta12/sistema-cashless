import { Link } from 'react-router-dom';
import { Activity, ArrowDownCircle, ArrowUpCircle, BarChart3, CheckCircle2, Clock, CreditCard, PackageX, PiggyBank, Scale, Trophy } from 'lucide-react';
import EventoBar from '../Evento.jsx';
import { useApp } from '../store.jsx';
import { Head, Kpi, Panel, Vacio } from '../ui.jsx';
import { STOCK_BAJO, r2 } from '../util.js';

export default function Inicio() {
  const { D, yo, money } = useApp();
  const M = Object.values(D.manillas);
  const R = D.resumen || { rec: 0, cob: 0, dev: 0, aju: 0, cre: 0, ven: 0, cortesia: 0, saldo: 0, n: 0, porPunto: [], horas: Array(24).fill(0), nCobros24: 0, total24: 0, top: [] };
  const pasos = [
    ['Crea tus puntos de consumo', 'Dónde se va a cobrar.', D.puntos.length > 0, 'config'],
    ['Agrega métodos de recarga', 'Efectivo, QR, tarjeta…', D.metodos.length > 0, 'config'],
    ['Registra manillas', 'Carga los códigos de tus manillas.', M.length > 0, 'manillas'],
    ['Activa y recarga', 'Asigna una manilla y carga saldo.', R.rec > 0, 'manillas'],
  ];
  const hechos = pasos.filter((p) => p[2]).length;
  const h = new Date().getHours();
  const saludo = (h < 12 ? 'Buenos días' : h < 19 ? 'Buenas tardes' : 'Buenas noches') + ', ' + (yo.nombre || '').split(' ')[0];
  const hoy = new Date().toLocaleDateString('es-BO', { weekday: 'long', day: 'numeric', month: 'long' });

  const pp = [...R.porPunto].sort((a, b) => b.total - a.total);
  const mx = Math.max(1, ...pp.map((x) => x.total));
  const dif = r2(R.rec + (R.cre || 0) + (R.aju || 0) - R.cob - R.dev - (R.ven || 0) - R.saldo);
  const H = R.horas, n24 = R.nCobros24;
  const pico = H.indexOf(Math.max(...H));
  const act = H.map((v, i) => (v > 0 ? i : -1)).filter((i) => i >= 0);
  const desde = act.length ? Math.max(0, Math.min(...act) - 1) : 8, hasta = act.length ? Math.min(23, Math.max(...act) + 1) : 20;
  const mh = Math.max(1, ...H);
  const bajos = D.productos.filter((x) => x.stock != null && x.stock <= (x.stockMin ?? STOCK_BAJO)).sort((a, b) => a.stock - b.stock);

  return (
    <>
      <Head titulo={saludo} sub={hoy.charAt(0).toUpperCase() + hoy.slice(1)}>
        {['admin', 'supervisor', 'contador'].includes(yo.rol) && <a className="btn" href="/jornada.html" target="_blank" rel="noreferrer"><BarChart3 />Cierre de jornada</a>}
      </Head>

      <EventoBar />

      {yo.rol === 'admin' && (D.puertas || []).length > 0 && (D.tiposInfo || []).some((t) => !(t.puertas || []).length) && (
        <div className="msg err" style={{ marginBottom: 16 }}>
          Hay tipos de cliente sin puerta asignada: {(D.tiposInfo || []).filter((t) => !(t.puertas || []).length).map((t) => t.nombre).join(', ')}. Asígnalas en Configuración → Puertas y accesos.
        </div>
      )}

      {bajos.length > 0 && (
        <Panel titulo={`Stock bajo · ${bajos.length} producto${bajos.length === 1 ? '' : 's'}`} icono={PackageX} sub="Repón o ajusta el stock en Configuración → Puntos y productos." className="stock-alerta">
          <div className="chips">{bajos.map((x) => <span key={x.id} className={'pill ' + (x.stock === 0 ? 'bad' : 'warn')}>{x.nombre} · {x.punto} · {x.stock === 0 ? 'agotado' : 'quedan ' + x.stock}</span>)}</div>
        </Panel>
      )}
      {bajos.length > 0 && <div style={{ height: 16 }} />}

      {yo.rol === 'admin' && hechos < 4 && (
        <Panel titulo="Configuración inicial" sub={`${hechos} de 4 pasos completados`} className="" >
          <div className="progress"><i style={{ width: `${(hechos / 4) * 100}%` }} /></div>
          <div className="steps">
            {pasos.map(([t, s, ok, v], i) => (
              <div key={t} className={'step' + (ok ? ' done' : '')}>
                <span className="n">{ok ? <CheckCircle2 size={14} /> : i + 1}</span>
                <div><strong>{t}</strong><p>{s}</p>{!ok && <Link className="btn sm" to={'/' + v}>Ir</Link>}</div>
              </div>
            ))}
          </div>
        </Panel>
      )}
      {yo.rol === 'admin' && hechos < 4 && <div style={{ height: 16 }} />}

      <div className="kpis">
        <Kpi label="Manillas registradas" valor={M.length.toLocaleString('es-BO')} icono={CreditCard} color="#2457d6" />
        <Kpi label="Manillas activas" valor={M.filter((m) => m.est === 'Activa').length.toLocaleString('es-BO')} icono={Activity} color="#138a4a" />
        <Kpi label="Recargas" valor={money(R.rec)} icono={ArrowUpCircle} color="#d98a00" />
        <Kpi label="Consumos" valor={money(R.cob)} icono={ArrowDownCircle} color="#c8352b" />
        <Kpi label="Saldo en manillas" valor={money(R.saldo)} icono={PiggyBank} color="#7c5cff" />
        <Kpi label="Transacciones" valor={(R.n || 0).toLocaleString('es-BO')} icono={BarChart3} color="#0e9fb5" />
      </div>

      <div className="grid g-side" style={{ marginBottom: 16 }}>
        <Panel titulo="Ventas por hora (últimas 24 h)" icono={Clock}>
          <div className="mini3" style={{ marginTop: 12 }}>
            <div><span>Cobros</span><b>{n24.toLocaleString('es-BO')}</b></div>
            <div><span>Ticket promedio</span><b>{money(n24 ? r2(R.total24 / n24) : 0)}</b></div>
            <div><span>Hora pico</span><b>{n24 ? String(pico).padStart(2, '0') + ':00' : '—'}</b></div>
          </div>
          {n24 ? (
            <div className="hours" style={{ marginBottom: 20 }}>
              {Array.from({ length: hasta - desde + 1 }, (_, k) => desde + k).map((i) => (
                <div key={i} className={'hb' + (H[i] ? '' : ' cero')} title={`${String(i).padStart(2, '0')}:00 · ${money(H[i])}`}>
                  <i style={{ height: `${(H[i] / mh) * 100}%` }} />
                  {(i - desde) % 2 === 0 && <em>{i}h</em>}
                </div>
              ))}
            </div>
          ) : <Vacio titulo="Sin cobros en las últimas 24 horas" texto="El gráfico se llena con cada venta." />}
        </Panel>
        <Panel titulo="Productos más vendidos" icono={Trophy}>
          {R.top.length ? (
            <div className="top5">
              {R.top.map((x, i) => <div key={x.nombre}><span className="n">{i + 1}</span><strong>{x.nombre} <em>× {x.n}</em></strong><em>{money(x.total)}</em></div>)}
            </div>
          ) : <Vacio titulo="Sin productos vendidos" texto="Carga productos en Configuración para ver el ranking." />}
        </Panel>
      </div>

      <div className="grid g2">
        <Panel titulo="Ventas por punto de consumo" icono={BarChart3}>
          {pp.length ? (
            <div className="bars" style={{ marginTop: 14 }}>
              {pp.map((x) => <div className="bar" key={x.punto}><span>{x.punto}</span><div className="track"><i style={{ width: `${(x.total / mx) * 100}%` }} /></div><em>{money(x.total)}</em></div>)}
            </div>
          ) : <Vacio titulo="Sin ventas todavía" texto="Aparecerán aquí cuando se cobre en un punto." />}
        </Panel>
        <Panel titulo="Control de caja" icono={Scale} sub="Lo recargado, el crédito incluido y los ajustes deben cuadrar con lo consumido, devuelto, vencido y el saldo pendiente.">
          <table><tbody>
            <tr><td>Recargas recibidas</td><td className="num">{money(R.rec)}</td></tr>
            <tr><td>Consumos realizados (menos anulaciones)</td><td className="num">{money(R.cob)}</td></tr>
            {R.cre > 0 && <tr><td>Crédito incluido entregado</td><td className="num">{money(R.cre)}</td></tr>}
            {R.aju !== 0 && <tr><td>Ajustes de saldo (neto)</td><td className="num">{money(R.aju)}</td></tr>}
            <tr><td>Saldo devuelto</td><td className="num">{money(R.dev)}</td></tr>
            {R.ven > 0 && <tr><td>Saldo vencido</td><td className="num">{money(R.ven)}</td></tr>}
            <tr><td>Saldo pendiente en manillas{R.cortesia > 0 ? ` (${money(R.cortesia)} es crédito incluido)` : ''}</td><td className="num">{money(R.saldo)}</td></tr>
            <tr><td><strong>Diferencia</strong></td><td className="num"><span className={'pill ' + (dif === 0 ? 'ok' : 'bad')}>{dif === 0 ? 'Cuadra · ' : ''}{money(dif)}</span></td></tr>
          </tbody></table>
        </Panel>
      </div>
    </>
  );
}
