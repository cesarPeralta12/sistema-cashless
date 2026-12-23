import { useState } from 'react';
import { Search } from 'lucide-react';
import { post } from '../api.js';
import { useApp } from '../store.jsx';
import { Estado, Head, Msg, Panel } from '../ui.jsx';
import { norm } from '../util.js';

const POL = [['devolver', 'Devolver saldo'], ['mantener', 'Mantener saldo'], ['cerrar', 'Cerrar manilla']];

export default function Cierre() {
  const { D, money, accion } = useApp();
  const [cod, setCod] = useState('');
  const [k, setK] = useState('');
  const [m, setM] = useState(null);
  const man = k ? D.manillas[k] : null;
  const propio = man ? Math.round((man.saldo - (man.cortesia || 0)) * 100) / 100 : 0;

  const hacer = async (a) => {
    setM(null);
    try {
      const r = await accion(() => post(`cierre/${encodeURIComponent(k)}`, { accion: a }), { ok: (r) => r.mensaje, silencio: true });
      setM({ texto: '✓ ' + r.mensaje }); setK(''); setCod('');
    } catch (e) { setM({ texto: e.message, err: true }); }
  };

  return (
    <>
      <Head titulo="Cierre de cuenta" sub="Cuando el cliente se va: devuelve su saldo, guárdalo o cierra la manilla." />
      <div className="grid g2">
        <Panel titulo="Buscar manilla">
          <form className="row" onSubmit={(e) => { e.preventDefault(); setM(null); setK(norm(cod)); }} style={{ marginTop: 12 }}>
            <div><label htmlFor="ci-cod">Código de la manilla</label><input id="ci-cod" className="mono" value={cod} onChange={(e) => setCod(e.target.value)} placeholder="000001" autoComplete="off" inputMode="numeric" /></div>
            <button className="btn primary" disabled={!cod.trim()}><Search />Buscar</button>
          </form>
          <div className="chips" style={{ marginTop: 16 }}>
            {POL.map(([p, l]) => <span key={p} className={'pill ' + (D.pol[p] ? 'ok' : '')}>{l}{D.pol[p] ? '' : ' (desactivado)'}</span>)}
          </div>
          <div style={{ marginTop: 14 }}><Msg m={m} /></div>
        </Panel>
        {k && (
          <Panel titulo={`Manilla #${k}`}>
            {!man || (man.est !== 'Activa' && !(man.est === 'Cerrada' && man.saldo > 0))
              ? <div className="msg err" style={{ marginTop: 10 }}>{man ? `La manilla #${k} está ${man.est.toLowerCase()}.` : 'Esa manilla no está registrada.'}</div>
              : <>
                <table style={{ margin: '10px 0 16px' }}><tbody>
                  <tr><td>Cliente</td><td className="num">{man.cli || '—'}</td></tr>
                  <tr><td>Tipo</td><td className="num">{man.tipo || '—'}</td></tr>
                  <tr><td>Estado</td><td className="num"><Estado e={man.est} /></td></tr>
                  <tr><td><strong>Saldo restante</strong></td><td className="num"><strong style={{ fontSize: 18 }}>{money(man.saldo)}</strong></td></tr>
                  {man.cortesia > 0 && <tr><td>De eso, crédito incluido (no se devuelve)</td><td className="num">{money(man.cortesia)}</td></tr>}
                </tbody></table>
                <div className="stack" style={{ gap: 8 }}>
                  {D.pol.devolver && propio > 0 && <button className="btn primary lg" onClick={() => hacer('devolver')}>Devolver {money(propio)} y liberar</button>}
                  {D.pol.devolver && propio > 0 && man.est === 'Activa' && <button className="btn" onClick={() => hacer('devolver-sin-liberar')}>Devolver {money(propio)} (sin liberar)</button>}
                  {man.saldo < 0 && <div className="msg err">Saldo negativo: falta subir una recarga hecha sin internet. Conecta los celulares de las cajas antes de cerrar esta cuenta.</div>}
                  {D.pol.devolver && propio <= 0 && man.saldo >= 0 && <button className="btn primary" onClick={() => hacer('devolver')}>Liberar manilla (sin saldo)</button>}
                  {man.est === 'Activa' && D.pol.mantener && <button className="btn" onClick={() => hacer('mantener')}>Mantener saldo para otra visita</button>}
                  {man.est === 'Activa' && D.pol.cerrar && <button className="btn danger" onClick={() => hacer('cerrar')}>Cerrar manilla</button>}
                  {!D.pol.devolver && !D.pol.mantener && !D.pol.cerrar && <span className="muted">No hay opciones habilitadas en Configuración.</span>}
                </div>
              </>}
          </Panel>
        )}
      </div>
    </>
  );
}
