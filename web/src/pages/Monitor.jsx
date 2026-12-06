import { useEffect, useState } from 'react';
import { Activity, ArrowDownCircle, ArrowUpCircle, PiggyBank, RefreshCw, Store, Users, Zap } from 'lucide-react';
import { get } from '../api.js';
import { useApp } from '../store.jsx';
import { FilaVacia, Head, Kpi, Panel } from '../ui.jsx';
import { hora } from '../util.js';

// Monitor en vivo del evento: se actualiza solo cada 10 segundos.
const hace = (t, ahora) => {
  if (!t) return '—';
  const s = Math.max(0, Math.round((ahora - t) / 1000));
  return s < 60 ? 'hace ' + s + ' s' : s < 3600 ? 'hace ' + Math.round(s / 60) + ' min' : 'hace ' + Math.round(s / 3600) + ' h';
};

export default function Monitor() {
  const { D, money } = useApp();
  const [M, setM] = useState(null), [err, setErr] = useState(''), [pausa, setPausa] = useState(false);
  useEffect(() => {
    let vivo = true;
    const leer = () => get('monitor').then((r) => { if (vivo) { setM(r); setErr(''); } }).catch((e) => vivo && setErr(e.message));
    leer();
    const t = pausa ? null : setInterval(leer, 10000);
    return () => { vivo = false; clearInterval(t); };
  }, [pausa, D.evento?.id]);

  if (!M) return <><Head titulo="Monitor" /><div className="panel"><p className="muted">{err || 'Cargando…'}</p></div></>;
  const T = M.total, maxH = Math.max(1, ...M.horas.map((h) => Math.max(h.rec, h.ventas)));
  const maxP = Math.max(1, ...M.puntos.map((p) => p.ventas));
  const activo = (t) => t && M.ahora - t < 10 * 60 * 1000;

  return (
    <>
      <Head titulo="Monitor en vivo" sub={`${D.evento?.nombre} · se actualiza cada 10 segundos · última lectura ${hora(M.ahora)}`}>
        <button className="btn" onClick={() => setPausa(!pausa)}><RefreshCw />{pausa ? 'Reanudar' : 'Pausar'}</button>
      </Head>
      {err && <div className="msg err" style={{ marginBottom: 12 }}>Sin conexión: {err}. Se reintenta solo.</div>}
      <div className="kpis">
        <Kpi label="Recargas" valor={money(T.rec)} icono={ArrowUpCircle} color="var(--ok)" />
        <Kpi label="Ventas netas" valor={money(T.ventas)} icono={ArrowDownCircle} />
        <Kpi label="Saldo en manillas" valor={money(T.saldo)} icono={PiggyBank} />
        <Kpi label="Últimos 15 min" valor={money(M.ritmo.ventas)} icono={Zap} />
      </div>
      <p className="muted" style={{ margin: '-4px 0 14px' }}>{T.nRec.toLocaleString('es-BO')} recargas · {T.nCob.toLocaleString('es-BO')} cobros · {M.ritmo.n} cobros en los últimos 15 min · {T.activas.toLocaleString('es-BO')} manillas activas · devoluciones {money(T.dev)}</p>

      <div className="grid g2" style={{ marginBottom: 16 }}>
        <Panel titulo="Por hora (últimas 24 h)" icono={Activity} sub="Verde: recargas · azul: ventas.">
          {M.horas.length ? (
            <div className="barras-h">
              {M.horas.map((h) => (
                <div key={h.h} className="bh" title={`${h.h.slice(11)}:00 · recargas ${money(h.rec)} · ventas ${money(h.ventas)}`}>
                  <div className="bh-col"><span className="r" style={{ height: (h.rec / maxH) * 100 + '%' }} /><span className="v" style={{ height: (h.ventas / maxH) * 100 + '%' }} /></div>
                  <small>{h.h.slice(11)}</small>
                </div>
              ))}
            </div>
          ) : <p className="muted">Sin movimientos en las últimas 24 horas.</p>}
        </Panel>
        <Panel titulo="Puntos" icono={Store} sub="Verde: con movimiento en los últimos 10 minutos.">
          {M.puntos.length ? (
            <div className="stack" style={{ gap: 8 }}>
              {M.puntos.map((p) => (
                <div key={p.punto} className="fila-bar">
                  <div className="fb-t"><span className={'dot-est' + (activo(p.ultimo) ? ' on' : '')} /><b>{p.punto}</b><span className="muted">{p.n} cobros · {hace(p.ultimo, M.ahora)}</span><b className="num">{money(p.ventas || p.rec)}</b></div>
                  {p.ventas > 0 && <div className="fb-b"><span style={{ width: (p.ventas / maxP) * 100 + '%' }} /></div>}
                </div>
              ))}
            </div>
          ) : <p className="muted">Todavía no hay movimientos.</p>}
        </Panel>
      </div>

      <div className="grid g2">
        <section className="panel flush">
          <div className="ph"><h3><Users size={17} style={{ verticalAlign: -3, marginRight: 6 }} />Operadores</h3></div>
          <div className="tbl"><table>
            <thead><tr><th>Operador</th><th className="num">Recargas</th><th className="num">Ventas</th><th className="num">Operaciones</th><th>Última</th></tr></thead>
            <tbody>{M.operadores.length ? M.operadores.map((o) => (
              <tr key={o.op}><td><span className={'dot-est' + (activo(o.ultimo) ? ' on' : '')} />{o.op}</td><td className="num">{money(o.rec)}</td><td className="num">{money(o.ventas)}</td><td className="num">{o.n}</td><td className="muted">{hace(o.ultimo, M.ahora)}</td></tr>
            )) : <FilaVacia cols={5} titulo="Sin actividad" />}</tbody>
          </table></div>
        </section>
        <section className="panel flush">
          <div className="ph"><h3>Últimos movimientos</h3></div>
          <div className="tbl"><table>
            <thead><tr><th>Hora</th><th>Tipo</th><th>Manilla</th><th>Punto</th><th className="num">Monto</th></tr></thead>
            <tbody>{M.ultimos.length ? M.ultimos.map((m) => (
              <tr key={m.id}><td className="muted">{hora(m.t)}</td><td>{m.tipo}</td><td className="mono">{m.cod}</td><td>{m.punto}</td><td className={'num ' + (m.monto < 0 ? '' : 'pos')}>{money(m.monto)}</td></tr>
            )) : <FilaVacia cols={5} titulo="Sin movimientos" />}</tbody>
          </table></div>
        </section>
      </div>
    </>
  );
}
