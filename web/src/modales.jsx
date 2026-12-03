import { useState } from 'react';
import { Printer } from 'lucide-react';
import { get } from './api.js';
import { useApp } from './store.jsx';
import { Dialogo, Estado, FilaVacia } from './ui.jsx';
import { fechaHora } from './util.js';

function Comprobante({ x }) {
  const { D, money, setModal } = useApp();
  const f = new Date(x.t || Date.now());
  const cobro = x.tipo === 'Cobro';
  return (
    <div className="dialog sm recibo" role="dialog" aria-label="Comprobante">
      <div className="body">
        <h4>{D.marca?.nombre || 'Sistema Cashless'}</h4>
        <p className="c">Comprobante de {x.tipo.toLowerCase()} · N.º {x.id}</p>
        <div className="ln"><span>Fecha</span><span>{f.toLocaleDateString('es-BO')} {f.toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit' })}</span></div>
        <div className="ln"><span>Manilla</span><span>#{x.cod}</span></div>
        <div className="ln"><span>{cobro ? 'Punto' : 'Método'}</span><span>{cobro ? x.punto : x.metodo}</span></div>
        <div className="ln"><span>Atendió</span><span>{x.op}</span></div>
        {x.detalle?.length > 0 && <><hr />{x.detalle.map((d, i) => <div className="ln" key={i}><span>{d.cant} × {d.nombre}</span><span>{money(d.precio * d.cant)}</span></div>)}</>}
        <hr />
        <div className="ln tot"><span>{cobro ? 'Total cobrado' : 'Monto recargado'}</span><span>{money(x.monto)}</span></div>
        <div className="ln"><span>Saldo actual</span><span>{money(x.saldo)}</span></div>
        <hr /><p className="c" style={{ margin: 0 }}>Gracias por su visita</p>
      </div>
      <footer>
        <button className="btn" onClick={() => window.print()}><Printer />Imprimir</button>
        <button className="btn primary" onClick={() => setModal(null)}>Cerrar</button>
      </footer>
    </div>
  );
}
export const useComprobante = () => { const { setModal } = useApp(); return (x) => setModal(<Comprobante x={x} />); };

function Ficha({ f }) {
  const { money } = useApp();
  const anu = new Set(f.movs.filter((m) => m.anula).map((m) => m.anula));
  const rec = f.movs.filter((m) => m.tipo === 'Recarga').reduce((a, m) => a + m.monto, 0);
  const gas = f.movs.filter((m) => m.tipo === 'Cobro' && !anu.has(m.id)).reduce((a, m) => a - m.monto, 0);
  return (
    <Dialogo titulo={`Manilla #${f.cod}`} sub={(f.cli || 'Sin nombre') + (f.tipo ? ' · ' + f.tipo : '')} extra={<Estado e={f.est} />}>
      <div className="mini3">
        <div><span>Saldo actual</span><b>{money(f.saldo)}</b></div>
        <div><span>Total recargado</span><b>{money(rec)}</b></div>
        <div><span>Total gastado</span><b>{money(gas)}</b></div>
      </div>
      {f.clave && <p className="muted" style={{ margin: '4px 0 10px', fontSize: 13 }}>Clave de consulta de saldo del cliente: <b className="mono">{f.clave}</b></p>}
      <div className="tbl">
        <table>
          <thead><tr><th>Fecha</th><th>Movimiento</th><th>Punto</th><th>Operador</th><th className="num">Monto</th></tr></thead>
          <tbody>
            {f.movs.length ? f.movs.map((m) => (
              <tr key={m.id}>
                <td>{fechaHora(m.t)}</td>
                <td>{m.tipo}{anu.has(m.id) && <> <span className="pill warn">Anulado</span></>}{m.met && ' · ' + m.met}
                  {m.detalle && <><br /><small>{m.detalle.map((d) => d.cant + ' × ' + d.nombre).join(', ')}</small></>}
                  {m.motivo && <><br /><small>{m.motivo}</small></>}</td>
                <td>{m.punto}</td><td>{m.op}</td>
                <td className={'num ' + (m.monto > 0 ? 'plus' : 'minus')}>{m.monto > 0 ? '+ ' : '− '}{money(Math.abs(m.monto))}</td>
              </tr>
            )) : <FilaVacia cols={5} titulo="Sin movimientos" />}
          </tbody>
        </table>
      </div>
    </Dialogo>
  );
}

export function useFicha() {
  const { setModal, toast } = useApp();
  return async (cod) => {
    try { setModal(<Ficha f={await get('manillas/' + encodeURIComponent(cod))} />); }
    catch (e) { toast(e.message, true); }
  };
}

export function CodLink({ cod }) {
  const ficha = useFicha();
  return <button className="codlink" onClick={() => ficha(cod)}>#{cod}</button>;
}

// Confirmación genérica con un campo opcional.
export function Confirmar({ titulo, texto, boton, peligro, campo, onSi }) {
  const { setModal } = useApp();
  const [v, setV] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const si = async (e) => {
    e?.preventDefault();
    setBusy(true); setErr('');
    try { await onSi(v); setModal(null); } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  return (
    <form className="dialog sm" onSubmit={si}>
      <header><h4>{titulo}</h4></header>
      <div className="body form">
        {texto && <p style={{ margin: 0 }}>{texto}</p>}
        {campo && <div><label htmlFor="cf-v">{campo.label}</label><input id="cf-v" autoFocus value={v} onChange={(e) => setV(e.target.value)} placeholder={campo.placeholder} type={campo.type || 'text'} maxLength={120} autoComplete="off" /></div>}
        {err && <div className="msg err">{err}</div>}
      </div>
      <footer>
        <button type="button" className="btn" onClick={() => setModal(null)}>Cancelar</button>
        <button className={'btn ' + (peligro ? 'danger solid' : 'primary')} disabled={busy}>{boton}</button>
      </footer>
    </form>
  );
}
