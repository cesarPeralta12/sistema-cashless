import { useRef, useState } from 'react';
import { Clock, Receipt, Wallet } from 'lucide-react';
import { post } from '../api.js';
import { useApp } from '../store.jsx';
import { FilaVacia, Head, Msg, Panel, useMsg } from '../ui.jsx';
import { CodLink, useComprobante } from '../modales.jsx';
import { hora, misPuntos, norm, uid } from '../util.js';

function Turno() {
  const { D, yo, money } = useApp();
  const [ini, setIni] = useState(''), [dec, setDec] = useState('');
  const [m, setM, correr] = useMsg();
  const t = D.miTurno;
  if (!t) {
    return (
      <Panel titulo="Mi turno de caja" icono={Clock} sub={yo.rol === 'caja' ? 'Abre tu turno para poder recargar y devolver saldo.' : 'Opcional para el Administrador: abre un turno para rendir el efectivo que recibas.'}>
        <form className="row" onSubmit={async (e) => { e.preventDefault(); if (await correr(() => post('turno/abrir', { inicial: ini }), '✓ Turno abierto')) setIni(''); }}>
          <div><label htmlFor="tu-ini">Efectivo inicial en caja</label><input id="tu-ini" type="number" min="0" step="0.01" value={ini} onChange={(e) => setIni(e.target.value)} placeholder="0" /></div>
          <button className="btn primary">Abrir turno</button>
        </form>
        <div style={{ marginTop: 10 }}><Msg m={m} /></div>
      </Panel>
    );
  }
  const cerrar = async (e) => {
    e.preventDefault();
    const r = await correr(() => post('turno/cerrar', { declarado: dec }));
    if (r) {
      const d = r.diferencia;
      setM({ texto: `Turno cerrado. Esperado ${money(r.esperado)} · Contado ${money(r.declarado)} · ${d === 0 ? 'Cuadra exacto' : d > 0 ? 'Sobra ' + money(d) : 'Falta ' + money(-d)}`, err: d !== 0 });
      setDec('');
    }
  };
  return (
    <Panel titulo={`Mi turno de caja · abierto desde las ${hora(t.abierto)}`} icono={Clock}>
      <div className="kpis sm" style={{ marginTop: 12 }}>
        {[['Efectivo inicial', t.inicial], ['Recargas en efectivo', t.recargasEfectivo], ['Por otros medios', t.recargasOtros], ['Devoluciones', t.devoluciones], ['Efectivo esperado', t.esperadoActual]]
          .map(([a, b]) => <div className="kpi" key={a}><span>{a}</span><b>{money(b)}</b></div>)}
      </div>
      <form className="row" onSubmit={cerrar}>
        <div><label htmlFor="tu-dec">Efectivo contado al cerrar</label><input id="tu-dec" type="number" min="0" step="0.01" value={dec} onChange={(e) => setDec(e.target.value)} placeholder="0" /></div>
        <button className="btn danger">Cerrar turno</button>
      </form>
      <div style={{ marginTop: 10 }}><Msg m={m} /></div>
    </Panel>
  );
}

// Una fila por cajero: el Administrador abre o cierra el turno de ese cajero.
function FilaTurno({ u, turno }) {
  const { money } = useApp();
  const [val, setVal] = useState('');
  const [m, , correr] = useMsg();
  const abierto = turno && !turno.cerrado;
  const enviar = async (e) => {
    e.preventDefault();
    if (abierto) {
      if (await correr(() => post('turno/cerrar-ajeno', { usuarioId: u.id, declarado: val }), '✓ Turno cerrado')) setVal('');
    } else {
      if (await correr(() => post('turno/abrir-ajeno', { usuarioId: u.id, inicial: val }), '✓ Turno abierto')) setVal('');
    }
  };
  return (
    <div className="stack" style={{ gap: 6, padding: '10px 0', borderTop: '1px solid var(--linea, #ffffff14)' }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <b>{u.nombre}</b>
        <span className="mut" style={{ fontSize: 13 }}>
          {abierto ? `Abierto desde ${hora(turno.abierto)} · inicial ${money(turno.inicial)}` : 'Sin turno'}
        </span>
      </div>
      <form className="row" onSubmit={enviar}>
        <div style={{ flex: 1 }}>
          <input type="number" min="0" step="0.01" value={val} onChange={(e) => setVal(e.target.value)}
            placeholder={abierto ? 'Efectivo contado al cerrar' : 'Efectivo inicial'} />
        </div>
        <button className={`btn ${abierto ? 'danger' : 'primary'}`}>{abierto ? 'Cerrar turno' : 'Abrir turno'}</button>
      </form>
      <Msg m={m} />
    </div>
  );
}

// Panel del Administrador: ver y controlar el turno de cada cajero.
function TurnosCajeros() {
  const { D } = useApp();
  const cajeros = D.usuarios.filter((u) => u.rol === 'caja');
  if (!cajeros.length) return null;
  const turnoDe = (id) => D.turnos.find((t) => t.usuario_id === id && !t.cerrado);
  return (
    <Panel titulo="Turnos de los cajeros" icono={Clock} sub="Abre el turno de un cajero con su capital, o ciérralo declarando el efectivo contado. El cajero también puede abrirlo desde la app.">
      {cajeros.map((u) => <FilaTurno key={u.id} u={u} turno={turnoDe(u.id)} />)}
    </Panel>
  );
}

export default function Recargas() {
  const { D, yo, money, toast } = useApp();
  const ver = useComprobante();
  const [cod, setCod] = useState(''), [monto, setMonto] = useState(''), [met, setMet] = useState('');
  const [m, setM, correr] = useMsg();
  const [ult, setUlt] = useState(null);
  // Identificador de la recarga: se conserva mientras no cambien los datos, así un reintento no carga dos veces.
  const idem = useRef({ clave: '', id: '' });
  const metodo = D.metodos.includes(met) ? met : D.metodos[0] || '';
  const PR = misPuntos(D, yo, 'recarga');
  const [pSel, setPSel] = useState('');
  const puntoR = PR.includes(pSel) ? pSel : PR[0] || '';
  const R = D.movs.filter((x) => x.tipo === 'Recarga').slice(-10).reverse();
  const rapidos = [50, 100, 200, 500];

  const recargar = async (e) => {
    e.preventDefault();
    if (!D.metodos.length) return setM({ texto: 'Primero agrega un método de recarga en Configuración.', err: true });
    setUlt(null);
    const clave = [norm(cod), monto, metodo].join('|');
    if (idem.current.clave !== clave) idem.current = { clave, id: uid() };
    const r = await correr(() => post('recargas', { cod: norm(cod), monto, metodo, idem: idem.current.id, ...(puntoR ? { punto: puntoR } : {}) }), (r) => `✓ Recarga registrada · #${r.cod} · ${money(r.antes)} → ${money(r.saldo)}`);
    if (r) { idem.current = { clave: '', id: '' }; setMonto(''); setUlt(r); toast('Recarga de ' + money(r.saldo - r.antes) + ' registrada'); }
  };

  return (
    <>
      <Head titulo="Recargas" sub="Carga saldo a las manillas y controla tu caja." />
      <div className="grid g-side">
        <div className="stack">
          <Panel titulo="Nueva recarga" icono={Wallet}>
            <form className="form" onSubmit={recargar} style={{ marginTop: 12 }}>
              <div className="row">
                <div><label htmlFor="rc-cod">Manilla</label><input id="rc-cod" className="mono" value={cod} onChange={(e) => setCod(e.target.value)} placeholder="000001" autoComplete="off" inputMode="numeric" /></div>
                <div><label htmlFor="rc-met">Método</label>
                  <select id="rc-met" value={metodo} onChange={(e) => setMet(e.target.value)}>
                    {D.metodos.length ? D.metodos.map((x) => <option key={x}>{x}</option>) : <option value="">Sin métodos</option>}
                  </select></div>
              </div>
              {PR.length > 0 && (
                <div><label htmlFor="rc-pt">Punto de recarga</label>
                  <select id="rc-pt" value={puntoR} onChange={(e) => setPSel(e.target.value)}>{PR.map((x) => <option key={x}>{x}</option>)}</select></div>
              )}
              <div>
                <label htmlFor="rc-monto">Monto ({D.moneda})</label>
                <input id="rc-monto" type="number" min="0.01" step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} placeholder="0" style={{ fontSize: 20, fontWeight: 700 }} />
                <div className="chips" style={{ marginTop: 8 }}>
                  {rapidos.map((v) => <button type="button" key={v} className="btn sm" onClick={() => setMonto(String(v))}>{money(v)}</button>)}
                </div>
              </div>
              <button className="btn primary lg" disabled={!cod.trim() || !(+monto > 0)}>Recargar {+monto > 0 ? money(+monto) : ''}</button>
              <Msg m={m} />
              {ult && <button type="button" className="btn" onClick={() => ver({ tipo: 'Recarga', id: ult.id, t: ult.t, cod: ult.cod, monto: ult.monto, saldo: ult.saldo, metodo: ult.metodo, op: yo.nombre })}><Receipt />Ver comprobante</button>}
            </form>
          </Panel>
          {['admin', 'caja'].includes(yo.rol) && <Turno />}
          {yo.rol === 'admin' && <TurnosCajeros />}
        </div>
        <section className="panel flush">
          <div className="ph"><h3>Últimas recargas</h3></div>
          <div className="tbl">
            <table>
              <thead><tr><th>Hora</th><th>Manilla</th><th>Método</th><th className="num">Monto</th></tr></thead>
              <tbody>
                {R.length ? R.map((x) => <tr key={x.id}><td>{hora(x.t)}</td><td><CodLink cod={x.cod} /></td><td>{x.met || '—'}</td><td className="num plus">+ {money(x.monto)}</td></tr>)
                  : <FilaVacia cols={4} titulo="Sin recargas todavía" />}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}
