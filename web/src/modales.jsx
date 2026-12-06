import { useState } from 'react';
import { ArrowLeftRight, Ban, Gift, Printer, SlidersHorizontal, Unlock, UserCog } from 'lucide-react';
import { get, post, put } from './api.js';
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

// Formulario de una acción sobre la manilla (titular, reasignar, ajuste, crédito). Al terminar vuelve a la ficha.
function AccionManilla({ f, tipo }) {
  const { D, accion, setModal, money } = useApp();
  const volver = useFicha();
  const [v, setV] = useState(tipo === 'titular' ? { cli: f.cli || '', doc: f.doc || '', tel: f.tel || '' } : { cli: '', doc: '', tel: '', tipo: f.tipo || '', monto: '', motivo: '', signo: '+' });
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const C = {
    titular: ['Datos del titular', 'Corrige el nombre, documento o teléfono de la misma persona.', 'Guardar',
      () => put(`manillas/${f.cod}/titular`, v), 'Datos del titular guardados'],
    reasignar: ['Reasignar a otra persona', `La manilla pasa a otra persona con su saldo (${money(f.saldo)}). Queda registrado quién era el titular anterior.`, 'Reasignar',
      () => post(`manillas/${f.cod}/reasignar`, v), 'Manilla reasignada'],
    ajuste: ['Ajuste de saldo', 'Corrige el saldo con un motivo. Queda como movimiento «Ajuste» con tu nombre, fecha y hora.', 'Aplicar ajuste',
      () => post(`manillas/${f.cod}/ajuste`, { monto: (v.signo === '-' ? -1 : 1) * Number(v.monto), motivo: v.motivo }), (r) => `Ajuste aplicado · saldo ${money(r.saldo)}`],
    credito: ['Crédito incluido', 'Saldo de cortesía: se gasta primero y no se devuelve en dinero.', 'Dar crédito',
      () => post(`manillas/${f.cod}/credito`, { monto: v.monto, motivo: v.motivo }), (r) => `Crédito entregado · saldo ${money(r.saldo)}`],
  }[tipo];
  const ok = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { await accion(C[3], { ok: C[4], silencio: true }); await volver(f.cod); }
    catch (z) { setErr(z.message); setBusy(false); }
  };
  const persona = tipo === 'titular' || tipo === 'reasignar';
  return (
    <form className="dialog sm" onSubmit={ok}>
      <header><div><h4>{C[0]} · #{f.cod}</h4><div className="muted">{C[1]}</div></div></header>
      <div className="body form">
        {persona && <>
          <div><label htmlFor="am-n">Nombre{tipo === 'reasignar' ? ' de la nueva persona' : ''}</label><input id="am-n" value={v.cli} onChange={set('cli')} maxLength={80} autoFocus /></div>
          <div className="row">
            <div><label htmlFor="am-d">Documento</label><input id="am-d" value={v.doc} onChange={set('doc')} maxLength={30} placeholder="Opcional" /></div>
            <div><label htmlFor="am-t">Teléfono</label><input id="am-t" value={v.tel} onChange={set('tel')} maxLength={30} inputMode="tel" placeholder="Opcional" /></div>
          </div>
          {tipo === 'reasignar' && D.tipos.length > 0 && <div><label htmlFor="am-tp">Tipo de cliente</label><select id="am-tp" value={v.tipo} onChange={set('tipo')}>{D.tipos.map((t) => <option key={t}>{t}</option>)}</select></div>}
        </>}
        {!persona && (
          <div className="row">
            {tipo === 'ajuste' && <div style={{ flex: '0 1 130px' }}><label htmlFor="am-s">Tipo</label><select id="am-s" value={v.signo} onChange={set('signo')}><option value="+">Sumar</option><option value="-">Restar</option></select></div>}
            <div><label htmlFor="am-m">Monto</label><input id="am-m" type="number" min="0.01" step="0.01" value={v.monto} onChange={set('monto')} autoFocus /></div>
          </div>
        )}
        {tipo !== 'titular' && <div><label htmlFor="am-mo">Motivo (obligatorio)</label><input id="am-mo" value={v.motivo} onChange={set('motivo')} maxLength={120} placeholder={tipo === 'ajuste' ? 'Ej.: recarga cobrada en efectivo y no registrada' : tipo === 'credito' ? 'Ej.: cortesía por demora en barra' : 'Ej.: se la regaló a un familiar'} /></div>}
        {tipo === 'ajuste' && v.monto > 0 && <div className="msg info">Saldo actual {money(f.saldo)} → {money(Math.round((f.saldo + (v.signo === '-' ? -1 : 1) * v.monto) * 100) / 100)}</div>}
        {err && <div className="msg err">{err}</div>}
      </div>
      <footer><button type="button" className="btn" onClick={() => volver(f.cod)}>Volver</button><button className="btn primary" disabled={busy}>{C[2]}</button></footer>
    </form>
  );
}

const PUEDE = { manillas: ['admin', 'caja', 'supervisor'], ajustar: ['admin', 'supervisor'] };

function Ficha({ f }) {
  const { D, yo, money, accion, setModal } = useApp();
  const volver = useFicha();
  const anu = new Set(f.movs.filter((m) => m.anula).map((m) => m.anula));
  const rec = f.movs.filter((m) => m.tipo === 'Recarga').reduce((a, m) => a + m.monto, 0);
  const gas = f.movs.filter((m) => m.tipo === 'Cobro' && !anu.has(m.id)).reduce((a, m) => a - m.monto, 0);
  const abierto = !D.evento?.fin;
  const gestiona = abierto && PUEDE.manillas.includes(yo.rol), ajusta = abierto && PUEDE.ajustar.includes(yo.rol);
  const hacer = (fn, ok) => accion(fn, { ok }).then(() => volver(f.cod)).catch(() => {});
  const abrir = (tipo) => setModal(<AccionManilla f={f} tipo={tipo} />);
  const datos = [f.doc && 'Doc. ' + f.doc, f.tel && 'Tel. ' + f.tel, f.tipo, f.entrada && 'Entrada iPass ' + f.entrada].filter(Boolean).join(' · ');
  return (
    <Dialogo titulo={`Manilla #${f.cod}`} sub={(f.cli || 'Sin nombre') + (datos ? ' · ' + datos : '')} extra={<Estado e={f.est} />}>
      <div className="mini3">
        <div><span>Saldo actual</span><b>{money(f.saldo)}</b>{f.cortesia > 0 && <small className="muted">{money(f.cortesia)} es crédito incluido</small>}</div>
        <div><span>Total recargado</span><b>{money(rec)}</b></div>
        <div><span>Total gastado</span><b>{money(gas)}</b></div>
      </div>
      {f.clave && <p className="muted" style={{ margin: '4px 0 4px', fontSize: 13 }}>Clave de consulta de saldo del cliente: <b className="mono">{f.clave}</b>{f.chip && <> · Chip NFC <span className="mono">{f.chip}</span></>}</p>}
      {(gestiona || ajusta) && f.est !== 'Disponible' && (
        <div className="fila-acc">
          {gestiona && <button className="btn sm" onClick={() => abrir('titular')}><UserCog />Datos del titular</button>}
          {gestiona && f.est === 'Activa' && <button className="btn sm" onClick={() => abrir('reasignar')}><ArrowLeftRight />Reasignar</button>}
          {gestiona && f.est === 'Activa' && <button className="btn sm danger" onClick={() => hacer(() => post(`manillas/${f.cod}/bloquear`), `Manilla #${f.cod} bloqueada`)}><Ban />Bloquear</button>}
          {gestiona && f.est === 'Bloqueada' && <button className="btn sm" onClick={() => hacer(() => post(`manillas/${f.cod}/desbloquear`), `Manilla #${f.cod} desbloqueada`)}><Unlock />Desbloquear</button>}
          {ajusta && <button className="btn sm" onClick={() => abrir('ajuste')}><SlidersHorizontal />Ajuste de saldo</button>}
          {ajusta && f.est === 'Activa' && <button className="btn sm" onClick={() => abrir('credito')}><Gift />Crédito incluido</button>}
        </div>
      )}
      <div className="tbl">
        <table>
          <thead><tr><th>Fecha</th><th>Movimiento</th><th>Punto</th><th>Operador</th><th className="num">Monto</th></tr></thead>
          <tbody>
            {f.movs.length ? f.movs.map((m) => (
              <tr key={m.id}>
                <td>{fechaHora(m.t)}</td>
                <td>{m.tipo}{anu.has(m.id) && <> <span className="pill warn">Anulado</span></>}{m.met && ' · ' + m.met}
                  {m.detalle && <><br /><small>{m.detalle.map((d) => d.cant + ' × ' + d.nombre).join(', ')}</small></>}
                  {m.motivo && <><br /><small>{m.motivo}</small></>}
                  {m.cort !== 0 && m.tipo !== 'Crédito' && <><br /><small className="muted">{money(Math.abs(m.cort))} de crédito incluido</small></>}</td>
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
