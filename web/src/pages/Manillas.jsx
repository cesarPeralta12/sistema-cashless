import { useState } from 'react';
import { Ban, Link2, Printer, RefreshCw, Search, Tag, Ticket, Unlock, UserPlus } from 'lucide-react';
import { post } from '../api.js';
import { useApp } from '../store.jsx';
import { Estado, FilaVacia, Head, Msg, Panel, useMsg } from '../ui.jsx';
import { CodLink, Confirmar } from '../modales.jsx';
import { norm } from '../util.js';

export default function Manillas() {
  const { D, money, accion, setModal, toast } = useApp();
  const [desde, setDesde] = useState(''), [cant, setCant] = useState('');
  const [mReg, , regCorrer] = useMsg();
  const [cod, setCod] = useState(''), [cli, setCli] = useState(''), [doc, setDoc] = useState(''), [tel, setTel] = useState(''), [tipo, setTipo] = useState('');
  const [mAs, , asCorrer] = useMsg();
  const [modo, setModo] = useState('canje'), [entrada, setEntrada] = useState('');
  const conIpass = !!D.evento?.ipass;
  const canjeando = conIpass && modo === 'canje';
  const [q, setQ] = useState(''), [est, setEst] = useState('');
  const [eD, setED] = useState(''), [eH, setEH] = useState('');

  const todas = Object.values(D.manillas);
  const ql = q.toLowerCase();
  const L = todas.filter((m) => (!est || m.est === est) && (!q || m.cod.includes(q) || (m.cli || '').toLowerCase().includes(ql) || (m.doc || '').toLowerCase().includes(ql) || (m.tel || '').includes(q)));
  const tipoSel = D.tipos.includes(tipo) ? tipo : D.tipos[0] || '';
  const cuenta = (e) => todas.filter((m) => m.est === e).length;

  const registrar = async (e) => {
    e.preventDefault();
    await regCorrer(() => post('manillas/registrar', { desde, cantidad: cant }), (r) => `✓ ${r.creadas} manillas registradas (#${r.desde} a #${r.hasta}).`);
  };
  const activar = async (e) => {
    e.preventDefault();
    const k = norm(cod);
    const r = await asCorrer(() => post(`manillas/${encodeURIComponent(k)}/activar`, { cli: cli.trim(), doc: doc.trim(), tel: tel.trim(), tipo: tipoSel }), (r) => `✓ Manilla #${k} activada${cli.trim() ? ' para ' + cli.trim() : ''}${r.cortesia > 0 ? ` con ${money(r.cortesia)} de crédito incluido` : ''}.`);
    if (r) { setCod(''); setCli(''); setDoc(''); setTel(''); }
  };
  // Canje: iPass confirma la entrada y devuelve el titular y su tipo de entrada.
  const canjear = async (e) => {
    e.preventDefault();
    const k = norm(cod);
    const r = await asCorrer(() => post(`manillas/${encodeURIComponent(k)}/canjear`, { entrada: entrada.trim() }),
      (r) => `✓ Entrada ${r.entrada} canjeada: manilla #${k} para ${r.cli || 'el titular'}${r.tipo ? ' (' + r.tipo + ')' : r.tipoEntrada ? ` (entrada ${r.tipoEntrada}, sin tipo de cliente con ese nombre)` : ''}${r.cortesia > 0 ? ` con ${money(r.cortesia)} de crédito incluido` : ''}.`);
    if (r) { setCod(''); setEntrada(''); }
  };
  const etiquetas = (e) => {
    e.preventDefault();
    const d = Math.floor(+eD), h = Math.floor(+eH);
    if (!(d >= 1) || !(h >= d) || h - d > 499) return toast('Indica un rango válido (máximo 500 etiquetas).', true);
    window.open(`/etiquetas.html?desde=${d}&hasta=${h}`, '_blank');
  };
  const reponer = (m) => setModal(
    <Confirmar titulo={`Reponer manilla perdida #${m.cod}`} texto={`Se traspasan ${money(m.saldo)} y los datos del titular a una manilla nueva; la perdida queda cerrada.`}
      campo={{ label: 'Nueva manilla (disponible)', placeholder: '000002' }} boton="Traspasar saldo"
      onSi={async (v) => { const n = norm(v); await accion(() => post(`manillas/${m.cod}/reponer`, { nueva: n }), { ok: `Saldo traspasado a #${n}`, silencio: true }); }} />,
  );

  return (
    <>
      <Head titulo="Manillas" sub="Registra, activa y administra las manillas de tus clientes." />
      <div className="kpis">
        {[['Registradas', todas.length], ['Activas', cuenta('Activa')], ['Disponibles', cuenta('Disponible')], ['Bloqueadas', cuenta('Bloqueada')]]
          .map(([a, b]) => <div className="kpi" key={a}><span>{a}</span><b>{b.toLocaleString('es-BO')}</b></div>)}
      </div>
      <div className="grid g3" style={{ marginBottom: 16 }}>
        <Panel titulo={canjeando ? 'Canjear entrada iPass' : 'Activar manilla'} icono={canjeando ? Ticket : UserPlus}
          sub={canjeando ? 'Lee el QR de la entrada: iPass la confirma y la manilla queda a nombre del titular.' : 'Asigna una manilla disponible a un cliente.'}>
          {conIpass && (
            <div className="seg" role="tablist" style={{ marginBottom: 12 }}>
              <button type="button" role="tab" aria-selected={modo === 'canje'} onClick={() => setModo('canje')}><Link2 />Con entrada iPass</button>
              <button type="button" role="tab" aria-selected={modo === 'manual'} onClick={() => setModo('manual')}><UserPlus />Sin entrada</button>
            </div>
          )}
          {canjeando ? (
            <form className="form" onSubmit={canjear}>
              <div><label htmlFor="cj-e">Entrada (QR o código)</label><input id="cj-e" className="mono" value={entrada} onChange={(e) => setEntrada(e.target.value)} placeholder="Lee el QR o escribe AB12C-D34EF" autoComplete="off" autoFocus /></div>
              <div><label htmlFor="cj-cod">Manilla que se entrega</label><input id="cj-cod" className="mono" value={cod} onChange={(e) => setCod(e.target.value)} placeholder="000001" autoComplete="off" inputMode="numeric" /></div>
              <button className="btn primary" disabled={!cod.trim() || !entrada.trim()}><Ticket />Canjear</button>
              <Msg m={mAs} />
            </form>
          ) : (
          <form className="form" onSubmit={activar}>
            <div className="row">
              <div><label htmlFor="as-cod">Código</label><input id="as-cod" className="mono" value={cod} onChange={(e) => setCod(e.target.value)} placeholder="000001" autoComplete="off" inputMode="numeric" /></div>
              <div><label htmlFor="as-tipo">Tipo de cliente</label>
                <select id="as-tipo" value={tipoSel} onChange={(e) => setTipo(e.target.value)}>
                  {D.tipos.length ? D.tipos.map((t) => <option key={t}>{t}</option>) : <option value="">Sin tipo</option>}
                </select></div>
            </div>
            <div><label htmlFor="as-cli">Nombre del cliente (opcional)</label><input id="as-cli" value={cli} onChange={(e) => setCli(e.target.value)} autoComplete="off" maxLength={80} /></div>
            <div className="row">
              <div><label htmlFor="as-doc">Documento (opcional)</label><input id="as-doc" value={doc} onChange={(e) => setDoc(e.target.value)} autoComplete="off" maxLength={30} /></div>
              <div><label htmlFor="as-tel">Teléfono (opcional)</label><input id="as-tel" value={tel} onChange={(e) => setTel(e.target.value)} autoComplete="off" inputMode="tel" maxLength={30} /></div>
            </div>
            <button className="btn primary" disabled={!cod.trim()}>Activar</button>
            <Msg m={mAs} />
          </form>
          )}
        </Panel>
        <Panel titulo="Registrar manillas" icono={Tag} sub="Carga un rango de códigos nuevos al sistema.">
          <form className="form" onSubmit={registrar}>
            <div className="row">
              <div><label htmlFor="reg-d">Desde el código</label><input id="reg-d" type="number" min="1" value={desde} onChange={(e) => setDesde(e.target.value)} placeholder="1" /></div>
              <div><label htmlFor="reg-c">Cantidad</label><input id="reg-c" type="number" min="1" max="5000" value={cant} onChange={(e) => setCant(e.target.value)} placeholder="100" /></div>
            </div>
            <button className="btn primary" disabled={!desde || !cant}>Registrar</button>
            <Msg m={mReg} />
          </form>
        </Panel>
        <Panel titulo="Etiquetas con QR" icono={Printer} sub="Imprime etiquetas para pegar en las manillas (máx. 500).">
          <form className="form" onSubmit={etiquetas}>
            <div className="row">
              <div><label htmlFor="et-d">Desde</label><input id="et-d" type="number" min="1" value={eD} onChange={(e) => setED(e.target.value)} placeholder="1" /></div>
              <div><label htmlFor="et-h">Hasta</label><input id="et-h" type="number" min="1" value={eH} onChange={(e) => setEH(e.target.value)} placeholder="60" /></div>
            </div>
            <button className="btn">Generar etiquetas</button>
          </form>
        </Panel>
      </div>

      <section className="panel flush">
        <div className="ph">
          <h3>Listado de manillas</h3>
          <div className="row" style={{ flex: '0 1 460px' }}>
            <div style={{ position: 'relative' }}>
              <Search style={{ position: 'absolute', left: 10, top: 11, width: 17, color: 'var(--muted)' }} />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar código, cliente, documento o teléfono" style={{ paddingLeft: 34 }} aria-label="Buscar" />
            </div>
            <div style={{ flex: '0 1 150px' }}>
              <select value={est} onChange={(e) => setEst(e.target.value)} aria-label="Estado">
                <option value="">Todos los estados</option>
                {['Activa', 'Disponible', 'Bloqueada', 'Cerrada'].map((x) => <option key={x}>{x}</option>)}
              </select>
            </div>
          </div>
        </div>
        <div className="tbl">
          <table>
            <thead><tr><th>Manilla</th><th>Cliente</th><th>Tipo</th><th className="num">Saldo</th><th>Estado</th><th /></tr></thead>
            <tbody>
              {!todas.length ? <FilaVacia cols={6} titulo="No hay manillas registradas" texto="Registra un rango de códigos para empezar." />
                : !L.length ? <FilaVacia cols={6} titulo="Sin resultados" />
                  : L.slice(0, 100).map((m) => (
                    <tr key={m.cod}>
                      <td><CodLink cod={m.cod} /></td><td>{m.cli || '—'}{m.doc && <><br /><small className="muted">{m.doc}</small></>}</td><td>{m.tipo || '—'}</td>
                      <td className="num">{money(m.saldo)}{m.cortesia > 0 && <><br /><small className="muted">{money(m.cortesia)} crédito</small></>}</td><td><Estado e={m.est} /></td>
                      <td><div className="acts">
                        {m.est === 'Activa' && <button className="btn sm danger" onClick={() => accion(() => post(`manillas/${m.cod}/bloquear`), { ok: `Manilla #${m.cod} bloqueada` }).catch(() => {})}><Ban />Bloquear</button>}
                        {m.est === 'Bloqueada' && <button className="btn sm" onClick={() => accion(() => post(`manillas/${m.cod}/desbloquear`), { ok: `Manilla #${m.cod} desbloqueada` }).catch(() => {})}><Unlock />Desbloquear</button>}
                        {m.est === 'Bloqueada' && <button className="btn sm" onClick={() => reponer(m)}><RefreshCw />Reponer</button>}
                        {m.est === 'Cerrada' && <button className="btn sm" onClick={() => accion(() => post(`manillas/${m.cod}/liberar`), { ok: `Manilla #${m.cod} disponible` }).catch(() => {})}>Liberar</button>}
                      </div></td>
                    </tr>
                  ))}
              {L.length > 100 && <tr><td colSpan={6}><div className="empty">Mostrando 100 de {L.length}. Usa el buscador.</div></td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
