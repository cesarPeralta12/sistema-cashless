import { useState } from 'react';
import { Ban, FileUp, Link2, RefreshCw, Search, Ticket, Trash2, Unlock, UserPlus } from 'lucide-react';
import { del, post } from '../api.js';
import { useApp } from '../store.jsx';
import { Estado, FilaVacia, Head, Msg, Panel, useMsg } from '../ui.jsx';
import { CodLink, Confirmar } from '../modales.jsx';
import { norm } from '../util.js';

export default function Manillas() {
  const { D, yo, money, accion, setModal } = useApp();
  // Eliminar (solo administrador): avisa si la manilla tiene saldo o ya se usó, porque se borran también sus movimientos.
  const eliminar = (m) => setModal(<EliminarManilla m={m} />);
  const [cod, setCod] = useState(''), [cli, setCli] = useState(''), [doc, setDoc] = useState(''), [tel, setTel] = useState(''), [tipo, setTipo] = useState('');
  const [mAs, , asCorrer] = useMsg();
  const [modo, setModo] = useState('canje'), [entrada, setEntrada] = useState('');
  const conIpass = !!D.evento?.ipass;
  // Canje con entrada: por iPass o contra la lista de entradas cargada por Excel (ticketera externa o propias).
  const hayEntradas = conIpass || (D.entradas?.total || 0) > 0;
  const canjeando = hayEntradas && modo === 'canje';
  const [q, setQ] = useState(''), [est, setEst] = useState('');

  const todas = Object.values(D.manillas);
  const ql = q.toLowerCase();
  const L = todas.filter((m) => (!est || m.est === est) && (!q || m.cod.includes(q) || (m.cli || '').toLowerCase().includes(ql) || (m.doc || '').toLowerCase().includes(ql) || (m.tel || '').includes(q)));
  // Vacío = se usa el tipo que la manilla trae del Excel.
  const tipoSel = D.tipos.includes(tipo) ? tipo : '';
  const cuenta = (e) => todas.filter((m) => m.est === e).length;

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
      <div className="grid g2" style={{ marginBottom: 16 }}>
        <Panel titulo={canjeando ? (conIpass ? 'Canjear entrada iPass' : 'Canjear entrada') : 'Activar manilla'} icono={canjeando ? Ticket : UserPlus}
          sub={canjeando ? (conIpass ? 'Lee el QR de la entrada: iPass la confirma y la manilla queda a nombre del titular.' : 'Lee el QR de la entrada: se valida contra la lista cargada y se usa una sola vez.') : 'Asigna una manilla disponible a un cliente.'}>
          {hayEntradas && (
            <div className="seg" role="tablist" style={{ marginBottom: 12 }}>
              <button type="button" role="tab" aria-selected={modo === 'canje'} onClick={() => setModo('canje')}><Link2 />{conIpass ? 'Con entrada iPass' : 'Con entrada'}</button>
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
                  <option value="">El de la manilla</option>
                  {D.tipos.map((t) => <option key={t}>{t}</option>)}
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
        {/* Columna derecha: las cargas por Excel, una debajo de otra. */}
        <div className="stack" style={{ gap: 16 }}>
          <Panel titulo="Cargar manillas desde Excel" icono={FileUp} sub="Un archivo por caja: código impreso, chip y tipo. Cada archivo se suma a lo ya cargado.">
            <div className="form">
              <div className="muted">Descarga la <a href="/api/plantilla-manillas">plantilla</a>, súbela y revisa la vista previa: se cargan todas o ninguna.</div>
              <button type="button" className="btn primary" onClick={() => setModal(<ImportarExcel {...MANILLAS} />)}><FileUp />Subir Excel de manillas</button>
            </div>
          </Panel>
          {!conIpass && (
            <Panel titulo="Entradas para canjear" icono={Ticket} sub="Evento sin iPass: entradas de otra ticketera o propias, para canjearlas por manilla.">
              <div className="form">
                {D.entradas?.total > 0 && <div className="msg info">{D.entradas.total.toLocaleString('es-BO')} entradas cargadas · {D.entradas.canjeadas.toLocaleString('es-BO')} canjeadas.</div>}
                <div className="muted">Descarga la <a href="/api/plantilla-entradas">plantilla</a> (Código, Tipo y Titular). Cada archivo se suma.</div>
                <button type="button" className="btn" onClick={() => setModal(<ImportarExcel {...ENTRADAS} />)}><FileUp />Subir Excel de entradas</button>
              </div>
            </Panel>
          )}
        </div>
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
              {!todas.length ? <FilaVacia cols={6} titulo="No hay manillas registradas" texto="Carga el Excel de tus manillas para empezar." />
                : !L.length ? <FilaVacia cols={6} titulo="Sin resultados" />
                  : L.slice(0, 100).map((m) => (
                    <tr key={m.cod}>
                      <td><CodLink cod={m.cod} />{(m.chip || m.lote) && <><br /><small className="muted mono">{[m.chip, m.lote].filter(Boolean).join(' · ')}</small></>}</td><td>{m.cli || '—'}{m.doc && <><br /><small className="muted">{m.doc}</small></>}</td><td>{m.tipo || '—'}</td>
                      <td className="num">{money(m.saldo)}{m.cortesia > 0 && <><br /><small className="muted">{money(m.cortesia)} crédito</small></>}</td><td><Estado e={m.est} /></td>
                      <td><div className="acts">
                        {m.est === 'Activa' && <button className="btn sm danger" onClick={() => accion(() => post(`manillas/${m.cod}/bloquear`), { ok: `Manilla #${m.cod} bloqueada` }).catch(() => {})}><Ban />Bloquear</button>}
                        {m.est === 'Bloqueada' && <button className="btn sm" onClick={() => accion(() => post(`manillas/${m.cod}/desbloquear`), { ok: `Manilla #${m.cod} desbloqueada` }).catch(() => {})}><Unlock />Desbloquear</button>}
                        {m.est === 'Bloqueada' && <button className="btn sm" onClick={() => reponer(m)}><RefreshCw />Reponer</button>}
                        {m.est === 'Cerrada' && <button className="btn sm" onClick={() => accion(() => post(`manillas/${m.cod}/liberar`), { ok: `Manilla #${m.cod} disponible` }).catch(() => {})}>Liberar</button>}
                        {yo.rol === 'admin' && <button className="btn sm danger" aria-label={'Eliminar manilla ' + m.cod} title="Eliminar" onClick={() => eliminar(m)}><Trash2 /></button>}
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

const MANILLAS = { ruta: 'manillas/importar', titulo: 'Cargar manillas desde Excel', que: 'manillas', cols: [['cod', 'Código', 'mono'], ['chip', 'Chip', 'mono'], ['tipo', 'Tipo']] };
const ENTRADAS = { ruta: 'entradas/importar', titulo: 'Cargar entradas desde Excel', que: 'entradas', cols: [['codigo', 'Código', 'mono'], ['tipo', 'Tipo'], ['titular', 'Titular']] };

// Carga por Excel (manillas o entradas): vista previa con errores por fila y alta todo o nada.
// Dos formas de quitar una manilla: borrar solo sus datos (queda Disponible con el mismo código y chip) o eliminarla del evento.
function EliminarManilla({ m }) {
  const { D, money, accion, setModal } = useApp();
  const [modo, setModo] = useState('datos'), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const saldo = (m.saldo || 0) + (m.cortesia || 0);
  const usada = m.est !== 'Disponible' || saldo > 0;
  const OPS = [
    ['datos', 'Borrar solo los datos', `Se mantienen el código #${m.cod} y su chip. Queda Disponible, sin cliente, tipo ni saldo${m.entrada ? ', y su entrada vuelve a quedar libre para canjearse' : ''}.`],
    ['todo', 'Eliminar manilla completa', 'Se quita del evento con su código y su chip. Para volver a usarla hay que cargarla de nuevo por Excel.'],
  ];
  // En un evento real no se borra lo que ya tiene ventas o recargas.
  const real = D.evento && !D.evento.prueba;
  const si = async () => {
    setBusy(true); setErr('');
    try {
      await accion(() => (modo === 'datos' ? post(`manillas/${m.cod}/reiniciar`, {}) : del(`manillas/${m.cod}`)),
        { ok: modo === 'datos' ? `Datos de la manilla #${m.cod} borrados: quedó disponible` : `Manilla #${m.cod} eliminada`, silencio: true });
      setModal(null);
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  return (
    <div className="dialog sm">
      <header><h4>¿Qué quieres hacer con la manilla #{m.cod}?</h4></header>
      <div className="body form">
        {OPS.map(([k, t, d]) => (
          <label key={k} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: 12, border: '1px solid var(--line)', borderRadius: 12, borderColor: modo === k ? 'var(--acc)' : undefined, cursor: 'pointer' }}>
            <input type="radio" name="em" checked={modo === k} onChange={() => setModo(k)} style={{ width: 18, height: 18, minWidth: 18, flex: 'none', margin: '2px 0 0', padding: 0 }} />
            <span style={{ textAlign: 'left', flex: 1 }}><strong>{t}</strong><br /><small className="muted">{d}</small></span>
          </label>
        ))}
        {real && usada && <div className="msg info">Este es un evento real: si la manilla tiene movimientos no se podrá borrar. Usa Cierre de cuenta o un ajuste.</div>}
        {saldo > 0 && <div className="msg err">Esta manilla cuenta con saldo: {money(saldo)}. Se borrarán también todas sus recargas y cobros, y cambiarán los reportes y el cuadre de caja.</div>}
        {saldo === 0 && usada && <div className="msg info">Se borrarán también sus movimientos. No se puede deshacer.</div>}
        {err && <div className="msg err">{err}</div>}
      </div>
      <footer>
        <button type="button" className="btn" onClick={() => setModal(null)}>Cancelar</button>
        <button type="button" className="btn danger solid" disabled={busy} onClick={si}>{modo === 'datos' ? 'Borrar datos' : 'Eliminar manilla'}</button>
      </footer>
    </div>
  );
}

export function ImportarExcel({ ruta, titulo, que, cols, masc }) {
  const a = masc ? 'os' : 'as';
  const { cargar, setModal } = useApp();
  const [archivo, setArchivo] = useState(null), [nombre, setNombre] = useState('');
  const [R, setR] = useState(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const leerArchivo = (f) => {
    if (!f) return;
    if (!/\.xlsx$/i.test(f.name)) { setErr('Sube un archivo .xlsx (Excel).'); return; }
    if (f.size > 10 * 1024 * 1024) { setErr('El archivo pesa más de 10 MB.'); return; }
    const rd = new FileReader();
    rd.onload = () => { setArchivo(String(rd.result).split(',')[1]); setNombre(f.name); setR(null); setErr(''); };
    rd.readAsDataURL(f);
  };
  const enviar = async (confirmar) => {
    setBusy(true); setErr('');
    try {
      const r = await post(ruta, { archivo, confirmar, lote: nombre.replace(/\.xlsx$/i, '') });
      setR(r);
      if (r.creadas) await cargar();
    } catch (z) { setErr(z.message); }
    setBusy(false);
  };
  return (
    <div className="dialog" style={{ maxWidth: 720, width: '100%' }}>
      <header><div><h4>{titulo}</h4><div className="muted">{masc ? `Se suman a los ${que} del evento; los que ya existen se actualizan.` : `Se suman a las ${que} ya cargadas en este evento.`}</div></div></header>
      <div className="body form">
        {!R?.creadas && (
          <>
            <div className="row">
              <div><label htmlFor="im-m">Archivo .xlsx</label><input id="im-m" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => leerArchivo(e.target.files[0])} /></div>
              <button type="button" className="btn" disabled={!archivo || busy} onClick={() => enviar(false)}>Vista previa</button>
            </div>
            {nombre && <small className="muted">{nombre}</small>}
          </>
        )}
        {R && (
          <>
            {R.creadas ? <div className="msg ok">✓ {R.creados !== undefined ? `${R.creados} nuevo${R.creados === 1 ? '' : 's'} · ${R.cambiados} actualizado${R.cambiados === 1 ? '' : 's'}.` : `${R.creadas.toLocaleString('es-BO')} ${que} cargad${a}.`}</div>
              : R.conError ? <div className="msg err">{R.conError} fila(s) con error. Corrige el Excel y vuelve a subirlo: no se cargó nada.</div>
                : <div className="msg info">{R.total.toLocaleString('es-BO')} fila{R.total === 1 ? '' : 's'} list{R.total === 1 ? 'a' : 'as'} para cargar.</div>}
            {R.tiposNuevos?.length > 0 && <div className="msg info">{R.creadas ? 'Se crearon' : 'Se crearán'} los tipos de cliente: {R.tiposNuevos.join(', ')}. Después ponles límites y puertas en Configuración.</div>}
            <div className="tbl" style={{ maxHeight: 300, overflow: 'auto' }}><table>
              <thead><tr><th>Fila</th>{cols.map(([k, l]) => <th key={k}>{l}</th>)}<th>Estado</th></tr></thead>
              <tbody>{R.filas.map((f) => (
                <tr key={f.fila}>
                  <td className="muted">{f.fila}</td>{cols.map(([k, , c]) => <td key={k} className={c}>{f[k] || '—'}</td>)}
                  <td>{f.errores.length ? <span className="pill bad">{f.errores.join(' · ')}</span> : <span className="pill ok">OK</span>}</td>
                </tr>
              ))}</tbody>
            </table></div>
            {R.total > R.filas.length && <small className="muted">Mostrando {R.filas.length} de {R.total.toLocaleString('es-BO')} filas.</small>}
          </>
        )}
        {err && <div className="msg err">{err}</div>}
      </div>
      <footer>
        <button type="button" className="btn" onClick={() => setModal(null)}>{R?.creadas ? 'Cerrar' : 'Cancelar'}</button>
        {!R?.creadas && <button type="button" className="btn primary" disabled={!R || R.conError > 0 || busy} onClick={() => enviar(true)}>Cargar {!masc && R && !R.conError ? R.total.toLocaleString('es-BO') : ''} {que}</button>}
      </footer>
    </div>
  );
}
