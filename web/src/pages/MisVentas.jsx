import { useEffect, useState } from 'react';
import { RefreshCw, ShoppingCart, Receipt, Store } from 'lucide-react';
import { get } from '../api.js';
import { useApp } from '../store.jsx';
import { FilaVacia, Head, Kpi, Panel } from '../ui.jsx';
import { hora } from '../util.js';

// Registro de ventas en vivo del Punto de consumo: se actualiza solo cada 8 segundos.
export default function MisVentas() {
  const { yo, D, money } = useApp();
  const [V, setV] = useState(null), [err, setErr] = useState(''), [pausa, setPausa] = useState(false);
  useEffect(() => {
    let vivo = true;
    const leer = () => get('mis-ventas').then((r) => { if (vivo) { setV(r); setErr(''); } }).catch((e) => vivo && setErr(e.message));
    leer();
    const t = pausa ? null : setInterval(leer, 8000);
    return () => { vivo = false; clearInterval(t); };
  }, [pausa, D.evento?.id]);

  if (!V) return <><Head titulo="Mis ventas" /><div className="panel"><p className="muted">{err || 'Cargando…'}</p></div></>;
  const variosPuntos = (V.puntos || []).length > 1;

  return (
    <>
      <Head titulo="Mis ventas" sub={`${D.evento?.nombre || ''} · se actualiza cada 8 segundos${V.ahora ? ' · última lectura ' + hora(V.ahora) : ''}`}>
        <button className="btn" onClick={() => setPausa(!pausa)}><RefreshCw />{pausa ? 'Reanudar' : 'Pausar'}</button>
      </Head>
      {err && <div className="msg err" style={{ marginBottom: 12 }}>Sin conexión: {err}. Se reintenta solo.</div>}
      <div className="kpis">
        <Kpi label="Vendido" valor={money(V.totalVendido)} icono={ShoppingCart} />
        <Kpi label="N.º de ventas" valor={V.n} icono={Receipt} />
      </div>
      {variosPuntos && (
        <Panel titulo="Por punto">
          <table><thead><tr><th>Punto</th><th className="num">Ventas</th><th className="num">Vendido</th></tr></thead>
            <tbody>{V.puntos.map((p) => <tr key={p.punto}><td><Store size={14} style={{ verticalAlign: '-2px', marginRight: 6 }} />{p.punto}</td><td className="num">{p.n}</td><td className="num">{money(p.vendido)}</td></tr>)}</tbody>
          </table>
        </Panel>
      )}
      <Panel titulo="Ventas en vivo">
        <table>
          <thead><tr><th>Hora</th><th>Manilla</th><th>Productos</th>{variosPuntos && <th>Punto</th>}<th className="num">Monto</th></tr></thead>
          <tbody>
            {V.movs.length === 0
              ? <FilaVacia cols={variosPuntos ? 5 : 4} texto="Todavía no hay ventas." />
              : V.movs.map((m) => (
                <tr key={m.id} style={m.anulado ? { opacity: 0.5, textDecoration: 'line-through' } : null}>
                  <td className="num">{hora(m.t)}</td>
                  <td className="mono">#{m.cod}</td>
                  <td style={{ whiteSpace: 'normal' }}>{m.detalle?.length ? m.detalle.map((d) => `${d.cant} × ${d.nombre}`).join(', ') : '—'}{m.anulado ? ' (anulada)' : ''}</td>
                  {variosPuntos && <td>{m.punto}</td>}
                  <td className="num">{money(Math.abs(m.monto))}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </Panel>
    </>
  );
}
