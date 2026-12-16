import { useEffect, useState } from 'react';
import { CalendarCog, Database, DoorOpen, Download, FileUp, Hourglass, KeyRound, Link2, Palette, Pencil, Plus, RefreshCw, Settings2, ShieldAlert, Store, Tags, Trash2, Users, Wallet } from 'lucide-react';
import { del, get, post, put } from '../api.js';
import { useApp } from '../store.jsx';
import { Clave, FilaVacia, Icono, Msg, Panel, useMsg, Head } from '../ui.jsx';
import { Confirmar } from '../modales.jsx';
import { ImportarExcel } from './Manillas.jsx';

const PRODUCTOS = { ruta: 'productos/importar', titulo: 'Cargar productos desde Excel', que: 'productos', masc: true,
  cols: [['punto', 'Punto'], ['nombre', 'Producto'], ['precio', 'Precio'], ['stock', 'Stock'], ['restringido', 'Restr.'], ['accion', 'Se hará']] };
import { ESTADO_IPASS, FuncionesIpass } from '../Evento.jsx';
import { PERM, PIN_ROLES, ROL, ROLES, STOCK_BAJO } from '../util.js';

const enc = encodeURIComponent;


/* ---------- evento en uso ---------- */
const VENCE = [['no', 'No vence: el saldo queda en la manilla'], ['cortesia', 'Vence solo el crédito incluido'], ['todo', 'Vence todo el saldo']];
const aLocal = (t) => { if (!t) return ''; const d = new Date(t); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

export function EventoConfig() {
  const { D, accion, money } = useApp();
  const ev = D.evento;
  const [f, setF] = useState({ nombre: ev.nombre, lugar: ev.lugar || '', moneda: ev.moneda });
  const [ve, setVe] = useState({ vence: ev.vence || 'no', venceEn: aLocal(ev.venceEn) });
  const [asig, setAsig] = useState(null);
  const [m1, , c1] = useMsg(), [m2, , c2] = useMsg(), [m3, , c3] = useMsg();
  useEffect(() => { get(`eventos/${ev.id}/usuarios`).then(setAsig).catch(() => setAsig([])); }, [ev.id]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const pol = [['devolver', 'Devolver saldo'], ['mantener', 'Mantener saldo'], ['cerrar', 'Cerrar manilla']];
  const operadores = D.usuarios.filter((u) => u.rol !== 'admin');
  const marca = (id) => setAsig(asig.includes(id) ? asig.filter((x) => x !== id) : [...asig, id]);

  return (
    <div className="grid g2">
      <div className="stack">
        <Panel titulo="Datos del evento" icono={CalendarCog} sub={ev.ipass ? 'Nombre, lugar y fechas vienen de iPass y se cambian allá. La moneda y todo lo demás se configura aquí.' : 'Cada evento tiene su propia moneda, manillas, puntos, productos y reportes.'}>
          <form className="form" onSubmit={(e) => { e.preventDefault(); c1(() => put(`eventos/${ev.id}`, f), '✓ Datos del evento guardados'); }}>
            <div><label htmlFor="ev-n">Nombre</label><input id="ev-n" value={f.nombre} onChange={set('nombre')} maxLength={60} readOnly={!!ev.ipass} /></div>
            <div className="row">
              <div><label htmlFor="ev-l">Lugar</label><input id="ev-l" value={f.lugar} onChange={set('lugar')} maxLength={80} placeholder="Opcional" readOnly={!!ev.ipass} /></div>
              <div style={{ flex: '0 1 100px' }}><label htmlFor="ev-m">Moneda</label><input id="ev-m" value={f.moneda} onChange={set('moneda')} maxLength={5} /></div>
            </div>
            <button className="btn primary">Guardar</button>
            <Msg m={m1} />
          </form>
        </Panel>
        {ev.ipass && (
          <Panel titulo="Enlazado con iPass" icono={Link2} sub={`${ev.ipass.org ? 'Organizador: ' + ev.ipass.org + ' · ' : ''}Estado en iPass: ${ESTADO_IPASS[ev.ipass.estado] || ev.ipass.estado}${ev.ipass.sync ? ' · actualizado ' + new Date(ev.ipass.sync).toLocaleString('es-BO') : ''}`}>
            {!ev.ipass.activo && <div className="msg warn" style={{ marginBottom: 10 }}>{ev.ipass.estado === 'CANCELLED' ? 'El evento se canceló en iPass.' : 'En iPass ya no tiene marcado «Usa cashless».'} Aquí se conserva todo: saldos, movimientos y reportes.</div>}
            <FuncionesIpass ev={ev} />
            <small className="muted" style={{ display: 'block', marginTop: 8 }}>Las entradas de este evento se canjean por manillas en Manillas → Canjear entrada iPass. Una entrada, una manilla.</small>
          </Panel>
        )}
        <Panel titulo="Política de cierre de cuenta" sub="Qué puede hacer la caja cuando el cliente se va. El crédito incluido nunca se devuelve en dinero.">
          <div className="stack" style={{ gap: 10 }}>
            {pol.map(([k, l]) => <label key={k} className="chk"><input type="checkbox" checked={!!D.pol[k]} onChange={(e) => accion(() => put('config', { pol: { [k]: e.target.checked } })).catch(() => {})} />{l}</label>)}
          </div>
        </Panel>
        <Panel titulo="Vencimiento del saldo" icono={Hourglass} sub="El saldo vencido queda como movimiento «Vencimiento» en cada manilla, con fecha y responsable.">
          <form className="form" onSubmit={(e) => { e.preventDefault(); c2(() => put(`eventos/${ev.id}`, { vence: ve.vence, venceEn: ve.venceEn ? new Date(ve.venceEn).toISOString() : null }), '✓ Política de vencimiento guardada'); }}>
            <div><label htmlFor="ev-v">Qué vence</label>
              <select id="ev-v" value={ve.vence} onChange={(e) => setVe({ ...ve, vence: e.target.value })}>{VENCE.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            {ve.vence !== 'no' && (
              <div><label htmlFor="ev-f">Cuándo vence (opcional)</label><input id="ev-f" type="datetime-local" value={ve.venceEn} onChange={(e) => setVe({ ...ve, venceEn: e.target.value })} />
                <small className="muted">Si no pones fecha, vence al cerrar el evento.</small></div>
            )}
            {ev.vencido && <div className="msg info">El saldo de este evento ya venció el {new Date(ev.vencido).toLocaleString('es-BO')}.</div>}
            <button className="btn primary" disabled={!!ev.vencido}>Guardar</button>
            <Msg m={m2} />
          </form>
        </Panel>
      </div>
      <div className="stack">
        <Panel titulo="Operadores del evento" icono={Users} sub="Solo los operadores marcados pueden entrar a este evento. Los administradores entran a todos.">
          {!asig ? <p className="muted">Cargando…</p> : (
            <form className="form" onSubmit={(e) => { e.preventDefault(); c3(() => put(`eventos/${ev.id}/usuarios`, { ids: asig }), '✓ Operadores asignados'); }}>
              <div className="stack" style={{ gap: 8 }}>
                {operadores.length ? operadores.map((u) => (
                  <label key={u.id} className="chk"><input type="checkbox" checked={asig.includes(u.id)} onChange={() => marca(u.id)} />{u.nombre} <span className="muted">· {ROL[u.rol]}</span></label>
                )) : <span className="muted">No hay operadores. Créalos en Usuarios y permisos.</span>}
              </div>
              <button className="btn primary">Guardar operadores</button>
              <Msg m={m3} />
            </form>
          )}
        </Panel>
        <Panel titulo="Resumen" sub={ev.fin ? 'Evento cerrado: solo consulta.' : 'Evento abierto.'}>
          <table><tbody>
            <tr><td>Saldo en manillas</td><td className="num">{money(D.resumen?.saldo || 0)}</td></tr>
            <tr><td>De eso, crédito incluido</td><td className="num">{money(D.resumen?.cortesia || 0)}</td></tr>
            <tr><td>Manillas registradas</td><td className="num">{Object.keys(D.manillas).length.toLocaleString('es-BO')}</td></tr>
          </tbody></table>
        </Panel>
      </div>
    </div>
  );
}

/* ---------- puntos y productos ---------- */
function Puntos() {
  const { D, money, accion, setModal } = useApp();
  const [nom, setNom] = useState('');
  const [pt, setPt] = useState('');
  const [pn, setPn] = useState(''), [pp, setPp] = useState(''), [pr, setPr] = useState(false), [ps, setPs] = useState(''), [pm, setPm] = useState('');
  const [m, , correr] = useMsg();
  const sel = D.puntos.includes(pt) ? pt : D.puntos[0] || '';
  const L = D.productos.filter((x) => x.punto === sel);
  const ventas = (p) => (D.resumen?.porPunto || []).find((x) => x.punto === p)?.total || 0;

  const renombrar = (p) => setModal(<Confirmar titulo={`Renombrar ${p}`} campo={{ label: 'Nuevo nombre' }} boton="Guardar"
    onSi={async (v) => { await accion(() => put(`puntos/${enc(p)}`, { nombre: v }), { ok: 'Punto renombrado', silencio: true }); if (sel === p) setPt(v); }} />);
  const quitar = (p) => setModal(<Confirmar titulo={`Quitar ${p}`} texto="También se quitan sus productos. Los movimientos ya registrados se conservan." boton="Quitar" peligro
    onSi={() => accion(() => del(`puntos/${enc(p)}`), { ok: 'Punto quitado', silencio: true })} />);
  const editar = (x) => setModal(<EditarProducto x={x} />);

  return (
    <div className="stack">
      <section className="panel flush">
        <div className="ph"><h3>Puntos de consumo</h3></div>
        <form className="row" style={{ padding: '0 20px 14px' }} onSubmit={async (e) => { e.preventDefault(); if (!nom.trim()) return; try { await accion(() => post('puntos', { nombre: nom }), { ok: 'Punto agregado' }); setNom(''); } catch { /* aviso mostrado */ } }}>
          <div><input value={nom} onChange={(e) => setNom(e.target.value)} placeholder="Ej.: Barra 1, Comidas, Tienda" aria-label="Nombre del punto" /></div>
          <button className="btn primary"><Plus />Agregar</button>
        </form>
        <div className="tbl"><table>
          <thead><tr><th>Punto</th><th>Tipo</th><th>Estado</th><th>Operadores</th><th className="num">Productos</th><th className="num">Ventas</th><th /></tr></thead>
          <tbody>
            {D.puntos.length ? D.puntos.map((p) => {
              const i = (D.puntosInfo || []).find((x) => x.nombre === p) || { tipo: 'venta', abierto: true, operadores: [] };
              const ops = i.operadores.map((id) => D.usuarios.find((u) => u.id === id)?.nombre).filter(Boolean);
              return (
                <tr key={p} style={p === sel ? { background: 'var(--accent-soft)' } : undefined}>
                  <td><button className="linkbtn" onClick={() => setPt(p)}>{p}</button>{i.ubicacion && <><br /><small className="muted">{i.ubicacion}</small></>}</td>
                  <td>{TIPO_PUNTO[i.tipo]}</td>
                  <td>{i.abierto ? <span className="pill ok">Abierto</span> : <span className="pill warn">Cerrado</span>}</td>
                  <td>{ops.length ? <small>{ops.join(', ')}</small> : <small className="muted">Todos</small>}</td>
                  <td className="num">{D.productos.filter((x) => x.punto === p).length}</td>
                  <td className="num">{money(ventas(p))}</td>
                  <td><div className="acts"><button className="btn sm" onClick={() => setModal(<EditarPunto p={p} i={i} />)}><Settings2 />Ajustes</button><button className="btn sm" onClick={() => renombrar(p)} aria-label={'Renombrar ' + p}><Pencil /></button><button className="btn sm danger" onClick={() => quitar(p)} aria-label={'Quitar ' + p}><Trash2 /></button></div></td>
                </tr>
              );
            }) : <FilaVacia cols={7} titulo="Sin puntos" texto="Ej.: Barra 1 (venta), Caja entrada (recarga), Canje (intercambio)." />}
          </tbody>
        </table></div>
      </section>

      <section className="panel flush">
        <div className="ph">
          <h3>Productos</h3>
          <div className="acts">
            <a className="btn sm" href="/api/plantilla-productos"><Download />Plantilla</a>
            <button type="button" className="btn sm" onClick={() => setModal(<ImportarExcel {...PRODUCTOS} />)}><FileUp />Cargar desde Excel</button>
          </div>
          <div style={{ flex: '0 1 220px' }}><select value={sel} onChange={(e) => setPt(e.target.value)} aria-label="Punto">
            {D.puntos.length ? D.puntos.map((p) => <option key={p}>{p}</option>) : <option value="">Primero crea un punto</option>}
          </select></div>
        </div>
        <form className="row" style={{ padding: '0 20px 14px' }} onSubmit={async (e) => {
          e.preventDefault();
          if (await correr(() => post('productos', { punto: sel, nombre: pn, precio: pp, restringido: pr, stock: ps, stockMin: pm }), '✓ Producto agregado')) { setPn(''); setPp(''); setPr(false); setPs(''); setPm(''); }
        }}>
          <div><label htmlFor="pr-n">Producto</label><input id="pr-n" value={pn} onChange={(e) => setPn(e.target.value)} placeholder="Cerveza" /></div>
          <div style={{ flex: '0 1 110px' }}><label htmlFor="pr-p">Precio</label><input id="pr-p" type="number" min="0.01" step="0.01" value={pp} onChange={(e) => setPp(e.target.value)} /></div>
          <div style={{ flex: '0 1 100px' }}><label htmlFor="pr-s">Stock</label><input id="pr-s" type="number" min="0" step="1" value={ps} onChange={(e) => setPs(e.target.value)} placeholder="Sin control" /></div>
          <div style={{ flex: '0 1 100px' }}><label htmlFor="pr-m">Avisar en</label><input id="pr-m" type="number" min="0" step="1" value={pm} onChange={(e) => setPm(e.target.value)} placeholder="Mínimo" disabled={ps === ''} /></div>
          <label className="chk" style={{ marginBottom: 11 }}><input type="checkbox" checked={pr} onChange={(e) => setPr(e.target.checked)} />Restringido</label>
          <button className="btn primary" disabled={!sel}><Plus />Agregar</button>
        </form>
        {m && <div style={{ padding: '0 20px 12px' }}><Msg m={m} /></div>}
        <div className="tbl"><table>
          <thead><tr><th>Producto de {sel || '—'}</th><th className="num">Precio</th><th className="num">Stock</th><th /></tr></thead>
          <tbody>
            {L.length ? L.map((x) => (
              <tr key={x.id}>
                <td>{x.nombre} {x.restringido && <span className="pill bad">Restringido</span>}</td>
                <td className="num">{money(x.precio)}</td>
                <td className="num">{x.stock == null ? <span className="muted">—</span> : <span className={'pill ' + (x.stock === 0 ? 'bad' : x.stock <= (x.stockMin ?? STOCK_BAJO) ? 'warn' : 'ok')}>{x.stock === 0 ? 'Agotado' : x.stock.toLocaleString('es-BO')}</span>}
                  {x.stockMin != null && <><br /><small className="muted">avisa en {x.stockMin}</small></>}</td>
                <td><div className="acts"><button className="btn sm" onClick={() => editar(x)}><Pencil />Editar</button>
                  <button className="btn sm danger" aria-label={'Quitar ' + x.nombre} onClick={() => accion(() => del(`productos/${x.id}`), { ok: 'Producto quitado' }).catch(() => {})}><Trash2 /></button></div></td>
              </tr>
            )) : <FilaVacia cols={4} titulo={sel ? 'Sin productos en ' + sel : 'Sin productos'} texto="Con productos, el cobro se hace tocando el producto en lugar de escribir el monto." />}
          </tbody>
        </table></div>
      </section>
    </div>
  );
}

const TIPO_PUNTO = { venta: 'Venta', recarga: 'Recarga', devolucion: 'Devolución', canje: 'Intercambio (canje)', control: 'Control (consulta)' };
const AYUDA_PUNTO = {
  venta: 'Barra, comida o tienda: cobra con la manilla.',
  recarga: 'Caja donde se carga saldo.',
  devolucion: 'Donde se devuelve el saldo al cerrar la cuenta.',
  canje: 'Donde se cambia la entrada (iPass) por la manilla.',
  control: 'Solo consulta saldo y valida la manilla.',
};
function EditarPunto({ p, i }) {
  const { D, accion, setModal } = useApp();
  const [f, setF] = useState({ tipo: i.tipo, ubicacion: i.ubicacion || '', abierto: i.abierto });
  const [ops, setOps] = useState(i.operadores);
  const [err, setErr] = useState('');
  const candidatos = D.usuarios.filter((u) => u.rol !== 'admin');
  const guardar = async (e) => {
    e.preventDefault();
    try {
      await accion(async () => {
        await put(`puntos/${enc(p)}/datos`, f);
        await put(`puntos/${enc(p)}/operadores`, { ids: ops });
      }, { ok: `Punto «${p}» guardado`, silencio: true });
      setModal(null);
    } catch (z) { setErr(z.message); }
  };
  return (
    <form className="dialog sm" onSubmit={guardar}>
      <header><h4>Punto «{p}»</h4></header>
      <div className="body form">
        <div><label htmlFor="ep-t">Tipo de punto</label>
          <select id="ep-t" value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value })}>{Object.entries(TIPO_PUNTO).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <small className="muted">{AYUDA_PUNTO[f.tipo]}</small></div>
        <div><label htmlFor="ep-u">Ubicación (opcional)</label><input id="ep-u" value={f.ubicacion} onChange={(e) => setF({ ...f, ubicacion: e.target.value })} maxLength={80} placeholder="Ej.: Escenario norte, junto a baños" /></div>
        <label className="chk"><input type="checkbox" checked={f.abierto} onChange={(e) => setF({ ...f, abierto: e.target.checked })} />Abierto (un punto cerrado no puede operar)</label>
        <div>
          <label>Operadores de este punto</label>
          <small className="muted" style={{ display: 'block', marginBottom: 6 }}>Si marcas operadores, solo ellos trabajan aquí (y ellos solo en sus puntos). Sin marcar: cualquiera del evento.</small>
          <div className="stack" style={{ gap: 6, maxHeight: 200, overflow: 'auto' }}>
            {candidatos.length ? candidatos.map((u) => (
              <label key={u.id} className="chk"><input type="checkbox" checked={ops.includes(u.id)} onChange={() => setOps(ops.includes(u.id) ? ops.filter((x) => x !== u.id) : [...ops, u.id])} />
                {u.nombre} <span className="muted">· {ROL[u.rol]}{u.equipo ? ' · ' + u.equipo : ''}</span></label>
            )) : <span className="muted">No hay operadores.</span>}
          </div>
        </div>
        {err && <div className="msg err">{err}</div>}
      </div>
      <footer><button type="button" className="btn" onClick={() => setModal(null)}>Cancelar</button><button className="btn primary">Guardar</button></footer>
    </form>
  );
}

function EditarProducto({ x }) {
  const { accion, setModal } = useApp();
  const [n, setN] = useState(x.nombre), [p, setP] = useState(String(x.precio)), [r, setR] = useState(x.restringido), [s, setS] = useState(x.stock == null ? '' : String(x.stock));
  const [mn, setMn] = useState(x.stockMin == null ? '' : String(x.stockMin));
  const [err, setErr] = useState('');
  const guardar = async (e) => {
    e.preventDefault();
    try { await accion(() => put(`productos/${x.id}`, { nombre: n, precio: p, restringido: r, stock: s, stockMin: s === '' ? '' : mn }), { ok: 'Producto actualizado', silencio: true }); setModal(null); }
    catch (z) { setErr(z.message); }
  };
  return (
    <form className="dialog sm" onSubmit={guardar}>
      <header><h4>Editar producto · {x.punto}</h4></header>
      <div className="body form">
        <div><label htmlFor="ep-n">Nombre</label><input id="ep-n" value={n} onChange={(e) => setN(e.target.value)} autoFocus /></div>
        <div><label htmlFor="ep-p">Precio</label><input id="ep-p" type="number" min="0.01" step="0.01" value={p} onChange={(e) => setP(e.target.value)} /></div>
        <div><label htmlFor="ep-s">Stock disponible</label><input id="ep-s" type="number" min="0" step="1" value={s} onChange={(e) => setS(e.target.value)} placeholder="Vacío = sin control de stock" />
          <small className="muted">Se descuenta con cada cobro y vuelve si el cobro se anula.</small></div>
        {s !== '' && <div><label htmlFor="ep-m">Avisar cuando queden (mínimo)</label><input id="ep-m" type="number" min="0" step="1" value={mn} onChange={(e) => setMn(e.target.value)} placeholder="Ej.: 10" />
          <small className="muted">Al llegar a este número aparece una alerta en Inicio y en el punto de venta.</small></div>}
        <label className="chk"><input type="checkbox" checked={r} onChange={(e) => setR(e.target.checked)} />Restringido (no se vende a tipos de cliente con restricción)</label>
        {err && <div className="msg err">{err}</div>}
      </div>
      <footer><button type="button" className="btn" onClick={() => setModal(null)}>Cancelar</button><button className="btn primary">Guardar</button></footer>
    </form>
  );
}

/* ---------- usuarios ---------- */
function UsuarioForm({ u }) {
  const { yo, accion, setModal, salir } = useApp();
  const nuevo = !u;
  const [nombre, setNombre] = useState(u?.nombre || ''), [rol, setRol] = useState(u?.rol || 'caja'), [clave, setClave] = useState('');
  const [err, setErr] = useState('');
  const pin = PIN_ROLES.includes(rol);
  const guardar = async (e) => {
    e.preventDefault(); setErr('');
    try {
      if (nuevo) await accion(() => post('usuarios', { nombre, rol, clave }), { ok: 'Usuario agregado. Ya puede iniciar sesión.', silencio: true });
      else {
        const body = { nombre }; if (u.id !== 'u1') body.rol = rol;
        const r = await accion(() => put(`usuarios/${enc(u.id)}`, body), { ok: (r) => (r.requiereClave ? 'Guardado. Cambió el tipo de acceso: asígnale una clave nueva.' : 'Usuario actualizado'), silencio: true });
        if (clave) await accion(() => put(`usuarios/${enc(u.id)}/clave`, { clave }), { ok: 'Clave actualizada', silencio: true });
        if (clave && u.id === yo.id) { setModal(null); return salir('Cambiaste tu clave. Vuelve a iniciar sesión.'); }
        void r;
      }
      setModal(null);
    } catch (z) { setErr(z.message); }
  };
  return (
    <form className="dialog sm" onSubmit={guardar}>
      <header><h4>{nuevo ? 'Nuevo usuario' : 'Editar ' + u.nombre}</h4></header>
      <div className="body form">
        <div><label htmlFor="u-n">Nombre</label><input id="u-n" value={nombre} onChange={(e) => setNombre(e.target.value)} autoFocus /></div>
        <div><label htmlFor="u-r">Perfil</label>
          <select id="u-r" value={rol} onChange={(e) => setRol(e.target.value)} disabled={u?.id === 'u1'}>
            {ROLES.map((r) => <option key={r} value={r}>{ROL[r]}</option>)}
          </select></div>
        <div><label htmlFor="u-c">{pin ? 'PIN (4 a 6 números)' : 'Contraseña (mínimo 8)'}{!nuevo && ' · déjalo vacío para no cambiarla'}</label>
          <Clave id="u-c" value={clave} onChange={setClave} pin={pin} nuevo /></div>
        {err && <div className="msg err">{err}</div>}
      </div>
      <footer><button type="button" className="btn" onClick={() => setModal(null)}>Cancelar</button><button className="btn primary">Guardar</button></footer>
    </form>
  );
}

// Carga masiva de operadores: plantilla, vista previa con errores por fila y alta todo o nada.
function ImportarOperadores() {
  const { D, cargar, setModal } = useApp();
  const [archivo, setArchivo] = useState(null), [nombre, setNombre] = useState('');
  const [R, setR] = useState(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const leerArchivo = (f) => {
    if (!f) return;
    if (!/\.xlsx$/i.test(f.name)) { setErr('Sube un archivo .xlsx (Excel).'); return; }
    if (f.size > 5 * 1024 * 1024) { setErr('El archivo pesa más de 5 MB.'); return; }
    const rd = new FileReader();
    rd.onload = () => { setArchivo(String(rd.result).split(',')[1]); setNombre(f.name); setR(null); setErr(''); };
    rd.readAsDataURL(f);
  };
  const enviar = async (confirmar) => {
    setBusy(true); setErr('');
    try {
      const r = await post('usuarios/importar', { archivo, confirmar });
      setR(r);
      if (r.creados) await cargar();
    } catch (z) { setErr(z.message); }
    setBusy(false);
  };
  const bajarCredenciales = () => {
    const q = (v) => { v = String(v ?? ''); return /[";\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    const filas = [['Nombre', 'Perfil', 'Punto', 'Equipo', 'Clave generada']].concat(R.credenciales.map((c) => [c.nombre, ROL[c.rol], c.punto, c.equipo, c.clave || '(la del Excel)']));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + filas.map((x) => x.map(q).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = 'credenciales-operadores.csv'; document.body.appendChild(a); a.click(); a.remove();
  };
  return (
    <div className="dialog" style={{ maxWidth: 760, width: '100%' }}>
      <header><div><h4>Importar operadores desde Excel</h4><div className="muted">Quedan asignados al evento «{D.evento?.nombre}» y, si indicas punto, a ese punto.</div></div></header>
      <div className="body form">
        {!R?.creados && (
          <>
            <ol className="muted" style={{ margin: 0, paddingLeft: 18 }}>
              <li>Descarga la <a href="/api/usuarios/plantilla">plantilla de Excel</a> y llénala (una fila por operador).</li>
              <li>Súbela aquí y revisa la vista previa.</li>
              <li>Confirma: se crean todos o ninguno.</li>
            </ol>
            <div className="row">
              <div><label htmlFor="im-f">Archivo .xlsx</label><input id="im-f" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => leerArchivo(e.target.files[0])} /></div>
              <button type="button" className="btn" disabled={!archivo || busy} onClick={() => enviar(false)}>Vista previa</button>
            </div>
            {nombre && <small className="muted">{nombre}</small>}
          </>
        )}
        {R && (
          <>
            {R.creados ? <div className="msg ok">✓ {R.creados} operadores creados. Descarga sus credenciales: las claves generadas no se vuelven a mostrar.</div>
              : R.conError ? <div className="msg err">{R.conError} fila(s) con error. Corrige el Excel y vuelve a subirlo: no se creó nada.</div>
                : <div className="msg info">{R.filas.length} operadores listos para crear.</div>}
            <div className="tbl" style={{ maxHeight: 300, overflow: 'auto' }}><table>
              <thead><tr><th>Fila</th><th>Nombre</th><th>Perfil</th><th>Punto</th><th>Equipo</th><th>Clave</th><th>Estado</th></tr></thead>
              <tbody>{R.filas.map((f) => (
                <tr key={f.fila}>
                  <td className="muted">{f.fila}</td><td>{f.nombre || '—'}</td><td>{ROL[f.rol] || f.rol || '—'}</td><td>{f.punto || '—'}</td><td>{f.equipo || '—'}</td>
                  <td className="muted">{f.generada ? 'Se genera' : 'Del Excel'}</td>
                  <td>{f.errores.length ? <span className="pill bad" title={f.errores.join(' · ')}>{f.errores.join(' · ')}</span> : <span className="pill ok">OK</span>}</td>
                </tr>
              ))}</tbody>
            </table></div>
          </>
        )}
        {err && <div className="msg err">{err}</div>}
      </div>
      <footer>
        <button type="button" className="btn" onClick={() => setModal(null)}>{R?.creados ? 'Cerrar' : 'Cancelar'}</button>
        {R?.creados ? <button type="button" className="btn primary" onClick={bajarCredenciales}><Download />Descargar credenciales</button>
          : <button type="button" className="btn primary" disabled={!R || R.conError > 0 || busy} onClick={() => enviar(true)}>Crear {R && !R.conError ? R.filas.length : ''} operadores</button>}
      </footer>
    </div>
  );
}

function Usuarios() {
  const { D, accion, setModal } = useApp();
  return (
    <div className="stack">
      <section className="panel flush">
        <div className="ph"><h3>Usuarios</h3><div className="acts">
          <button className="btn" onClick={() => setModal(<ImportarOperadores />)}><FileUp />Importar desde Excel</button>
          <button className="btn primary" onClick={() => setModal(<UsuarioForm />)}><Plus />Nuevo usuario</button></div></div>
        <div className="tbl"><table>
          <thead><tr><th>Nombre</th><th>Perfil</th><th>Equipo</th><th>Acceso</th><th>Ingresa con</th><th /></tr></thead>
          <tbody>
            {D.usuarios.map((u) => (
              <tr key={u.id}>
                <td><strong>{u.nombre}</strong>{(u.doc || u.tel) && <><br /><small className="muted">{[u.doc, u.tel].filter(Boolean).join(' · ')}</small></>}</td><td>{ROL[u.rol]}</td>
                <td>{u.equipo || <span className="muted">—</span>}</td>
                <td>{u.bloqueado ? <span className="pill bad">Bloqueado</span> : u.activo ? <span className="pill ok">Activo</span> : <span className="pill warn">Sin clave</span>}</td>
                <td className="muted">{PIN_ROLES.includes(u.rol) ? 'PIN' : 'Contraseña'}</td>
                <td><div className="acts">
                  <button className="btn sm" onClick={() => setModal(<UsuarioForm u={u} />)}><KeyRound />Editar / clave</button>
                  {u.id !== 'u1' && <button className="btn sm danger" aria-label={'Quitar ' + u.nombre} onClick={() => setModal(<Confirmar titulo={`Quitar a ${u.nombre}`} texto="Ya no podrá iniciar sesión. Sus movimientos se conservan." boton="Quitar" peligro onSi={() => accion(() => del(`usuarios/${enc(u.id)}`), { ok: 'Usuario quitado', silencio: true })} />)}><Trash2 /></button>}
                </div></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </section>
      <section className="panel flush">
        <div className="ph"><h3>Qué puede hacer cada perfil</h3></div>
        <div className="tbl"><table>
          <thead><tr><th>Acción</th>{ROLES.map((r) => <th key={r} style={{ textAlign: 'center' }}>{ROL[r]}</th>)}</tr></thead>
          <tbody>{PERM.map(([a, rs]) => <tr key={a}><td>{a}</td>{ROLES.map((r) => <td key={r} style={{ textAlign: 'center' }}>{rs.includes(r) ? <span className="pill ok">Sí</span> : <span className="muted">—</span>}</td>)}</tr>)}</tbody>
        </table></div>
      </section>
    </div>
  );
}

/* ---------- tipos y límites ---------- */
function FilaTipo({ t }) {
  const { accion, money, setModal } = useApp();
  const [tope, setTope] = useState(t.tope ? String(t.tope) : ''), [r, setR] = useState(t.restringido), [cr, setCr] = useState(t.credito ? String(t.credito) : '');
  const cambio = (tope || '0') !== String(t.tope || 0) || r !== t.restringido || (cr || '0') !== String(t.credito || 0);
  return (
    <tr>
      <td><strong>{t.nombre}</strong>{t.ipass && <> <span className={'pill ' + (t.ipass.activo ? 'ok' : 'warn')} title={t.ipass.activo ? 'Tipo de entrada de iPass: el nombre se cambia en iPass' : 'Este tipo de entrada ya no está en iPass'}>{t.ipass.activo ? 'iPass' : 'ya no está en iPass'}</span></>}</td>
      <td><input className="mini-in" type="number" min="0" step="0.01" value={tope} onChange={(e) => setTope(e.target.value)} placeholder="Sin límite" aria-label={'Tope diario de ' + t.nombre} /></td>
      <td><label className="chk"><input type="checkbox" checked={r} onChange={(e) => setR(e.target.checked)} />{r ? 'Sí' : 'No'}</label></td>
      <td><input className="mini-in" type="number" min="0" step="0.01" value={cr} onChange={(e) => setCr(e.target.value)} placeholder="Sin crédito" aria-label={'Crédito incluido de ' + t.nombre} /></td>
      <td><div className="acts">
        <button className="btn sm primary" disabled={!cambio} onClick={() => accion(() => put(`tipos/${enc(t.nombre)}/reglas`, { tope, restringido: r, credito: cr }), { ok: `Reglas de ${t.nombre} guardadas${+tope ? ' · tope ' + money(+tope) : ''}` }).catch(() => {})}>Guardar</button>
        {!t.ipass && <button className="btn sm" onClick={() => setModal(<Confirmar titulo={`Renombrar ${t.nombre}`} campo={{ label: 'Nuevo nombre' }} boton="Guardar" onSi={(v) => accion(() => put(`tipos/${enc(t.nombre)}`, { nombre: v }), { ok: 'Tipo renombrado', silencio: true })} />)}><Pencil /></button>}
        {!t.ipass && <button className="btn sm danger" aria-label={'Quitar ' + t.nombre} onClick={() => accion(() => del(`tipos/${enc(t.nombre)}`), { ok: 'Tipo quitado' }).catch(() => {})}><Trash2 /></button>}
      </div></td>
    </tr>
  );
}

// Límites del modo sin internet, cobro solo con la manilla y paso de evento de prueba a evento real.
function SinInternet() {
  const { D, accion, setModal } = useApp();
  const ev = D.evento || {}, s = ev.sinRed || {};
  const t = (n) => (n ? String(n) : '');
  const [f, setF] = useState({ cobro: t(s.cobro), total: t(s.total), horas: t(s.horas) });
  useEffect(() => { setF({ cobro: t(s.cobro), total: t(s.total), horas: t(s.horas) }); }, [s.cobro, s.total, s.horas]);
  const guardar = (b, ok) => accion(() => put('eventos/' + ev.id, b), { ok });
  const campo = (k, l, ph) => <div><label htmlFor={'off-' + k}>{l}</label><input id={'off-' + k} type="number" min="0" step={k === 'horas' ? 1 : 0.01} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} placeholder={ph} /></div>;
  return (
    <>
      <h3 style={{ margin: '22px 0 4px' }}>Sin internet</h3>
      <p className="muted" style={{ marginTop: 0, fontSize: 13.5 }}>Lo máximo que se arriesga mientras la app cobra sin conexión. Vacío = sin límite.</p>
      <form className="form" onSubmit={(e) => { e.preventDefault(); guardar({ sinRed: { cobro: f.cobro, total: f.total, horas: +f.horas || 0 } }, 'Límites sin internet guardados').catch(() => {}); }}>
        {campo('cobro', 'Máximo por cobro', 'Sin límite')}
        {campo('total', 'Máximo por manilla hasta volver a tener internet', 'Sin límite')}
        {campo('horas', 'Horas que un celular puede trabajar sin conectarse', 'Sin límite')}
        <button className="btn primary">Guardar</button>
      </form>
      <label className="chk" style={{ marginTop: 16 }}><input type="checkbox" checked={!!ev.soloManilla} onChange={(e) => guardar({ soloManilla: e.target.checked }, e.target.checked ? 'Solo se cobra acercando la manilla' : 'También se puede cobrar con el número').catch(() => {})} />Cobrar solo acercando la manilla</label>
      <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>Impide cobrar escribiendo el número o leyendo el QR. Los cobros se hacen con la app, no desde esta web.</p>
      <h3 style={{ margin: '22px 0 4px' }}>{ev.prueba ? 'Evento de prueba' : 'Evento real'}</h3>
      {ev.prueba ? <>
        <p className="muted" style={{ marginTop: 0, fontSize: 13.5 }}>Se pueden borrar manillas con sus ventas y recargas. Antes de mover dinero real, pásalo a evento real.</p>
        <button className="btn" onClick={() => setModal(<Confirmar titulo="Pasar a evento real" texto="Desde ahora no se podrán borrar manillas con movimientos, ni usar «Borrar todo». Con movimientos registrados no se puede volver atrás." boton="Pasar a evento real" onSi={() => guardar({ prueba: false }, 'Ahora es un evento real')} />)}>Pasar a evento real</button>
      </> : <p className="muted" style={{ marginTop: 0, fontSize: 13.5 }}>Los movimientos están protegidos: las manillas con ventas o recargas no se pueden borrar.</p>}
    </>
  );
}

function Tipos() {
  const { D, accion, money } = useApp();
  const [nom, setNom] = useState('');
  const [lim, setLim] = useState(D.limCobro ? String(D.limCobro) : '');
  useEffect(() => { setLim(D.limCobro ? String(D.limCobro) : ''); }, [D.limCobro]);
  return (
    <div className="grid g-side">
      <section className="panel flush">
        <div className="ph"><h3>Tipos de cliente</h3></div>
        <p className="muted" style={{ margin: '-6px 20px 12px', fontSize: 13.5 }}>Tope diario: lo máximo que puede gastar por día. Restringido: no puede comprar productos marcados como restringidos (p. ej. menores de edad). Crédito incluido: saldo de cortesía que recibe al activar la manilla (se gasta primero y no se devuelve en dinero).{D.evento?.ipass && ' Los tipos de entrada de iPass aparecen solos al sincronizar (sello iPass): solo ponles límites o crédito.'}</p>
        <form className="row" style={{ padding: '0 20px 14px' }} onSubmit={async (e) => { e.preventDefault(); if (!nom.trim()) return; try { await accion(() => post('tipos', { nombre: nom }), { ok: 'Tipo agregado' }); setNom(''); } catch { /* aviso */ } }}>
          <div><input value={nom} onChange={(e) => setNom(e.target.value)} placeholder="Ej.: General, VIP, Menor de edad" aria-label="Nuevo tipo" /></div>
          <button className="btn primary"><Plus />Agregar</button>
        </form>
        <div className="tbl"><table>
          <thead><tr><th>Tipo</th><th>Tope diario</th><th>Restringido</th><th>Crédito incluido</th><th /></tr></thead>
          <tbody>{(D.tiposInfo || []).length ? D.tiposInfo.map((t) => <FilaTipo key={t.nombre + t.tope + t.restringido + t.credito + !!t.ipass} t={t} />) : <FilaVacia cols={5} titulo="Sin tipos de cliente" texto="Ej.: General, VIP, Menor de edad." />}</tbody>
        </table></div>
      </section>
      <Panel titulo="Monto máximo por cobro" icono={ShieldAlert} sub="Evita errores de digitación grandes. Déjalo vacío para no limitar.">
        <form className="row" onSubmit={(e) => { e.preventDefault(); accion(() => put('config', { limCobro: lim }), { ok: +lim > 0 ? 'Monto máximo por cobro: ' + money(+lim) : 'Sin monto máximo por cobro' }).catch(() => {}); }}>
          <div><input type="number" min="0" step="0.01" value={lim} onChange={(e) => setLim(e.target.value)} placeholder="Sin límite" aria-label="Monto máximo por cobro" /></div>
          <button className="btn primary">Guardar</button>
        </form>
        <SinInternet />
      </Panel>
    </div>
  );
}

/* ---------- puertas y accesos ---------- */
function FilaAcceso({ t, puertas }) {
  const { accion } = useApp();
  const [sel, setSel] = useState(t.puertas || []), [ing, setIng] = useState(t.ingresos ? String(t.ingresos) : '');
  const [dias, setDias] = useState(t.dias || []), [dia, setDia] = useState('');
  const igual = (a, b) => [...a].sort().join('|') === [...b].sort().join('|');
  const cambio = !igual(sel, t.puertas || []) || !igual(dias, t.dias || []) || (+ing || 0) !== (t.ingresos || 0);
  const fecha = (d) => new Date(d + 'T12:00:00').toLocaleDateString('es-BO', { weekday: 'short', day: '2-digit', month: '2-digit' });
  const tocar = (p) => setSel((x) => (x.includes(p) ? x.filter((y) => y !== p) : [...x, p]));
  return (
    <tr>
      <td><strong>{t.nombre}</strong>{t.ipass && <> <span className="pill ok">iPass</span></>}</td>
      <td>{puertas.length ? <div className="acts" style={{ flexWrap: 'wrap', justifyContent: 'flex-start' }}>
        {puertas.map((p) => <label key={p} className="chk"><input type="checkbox" checked={sel.includes(p)} onChange={() => tocar(p)} />{p}</label>)}
      </div> : <span className="muted">Crea las puertas primero</span>}</td>
      <td><div className="acts" style={{ flexWrap: 'wrap', justifyContent: 'flex-start' }}>
        {dias.map((d) => <button key={d} type="button" className="pill ok" title="Quitar este día" onClick={() => setDias((x) => x.filter((y) => y !== d))}>{fecha(d)} ✕</button>)}
        <input className="mini-in" type="date" value={dia} onChange={(e) => setDia(e.target.value)} aria-label={'Agregar día de ' + t.nombre} />
        <button type="button" className="btn sm" disabled={!dia || dias.includes(dia)} onClick={() => { setDias((x) => [...x, dia].sort()); setDia(''); }}><Plus /></button>
        {!dias.length && <small className="muted">Todos los días</small>}
      </div></td>
      <td><input className="mini-in" type="number" min="0" max="1000" step="1" value={ing} onChange={(e) => setIng(e.target.value)} placeholder="Sin límite" aria-label={'Ingresos permitidos de ' + t.nombre} /></td>
      <td><button className="btn sm primary" disabled={!cambio} onClick={() => accion(() => put(`tipos/${enc(t.nombre)}/accesos`, { puertas: sel, ingresos: +ing || 0, dias }), { ok: `Accesos de ${t.nombre} guardados` }).catch(() => {})}>Guardar</button></td>
    </tr>
  );
}

function Puertas() {
  const { D, accion, setModal } = useApp();
  const [nom, setNom] = useState('');
  const puertas = D.puertas || [];
  const sinPuerta = puertas.length ? (D.tiposInfo || []).filter((t) => !(t.puertas || []).length).map((t) => t.nombre) : [];
  return (
    <div className="grid g-side">
      <section className="panel flush">
        <div className="ph"><h3>Accesos por tipo de cliente</h3></div>
        <p className="muted" style={{ margin: '-6px 20px 12px', fontSize: 13.5 }}>Marca por qué puertas entra cada tipo de manilla. Días válidos: en qué fechas sirve la manilla (sin días = todos). Ingresos permitidos: cuántas veces puede entrar en total (p. ej. 4 en un festival de 4 días); vacío = sin límite. Esta información se graba en la manilla y la usa la app de control.{D.evento?.ipass && ' Si agregaste un tipo que no existe en iPass (p. ej. Menores), asígnale aquí sus puertas.'}</p>
        {sinPuerta.length > 0 && <div className="msg err" style={{ margin: '0 20px 12px' }}>Sin puerta asignada: {sinPuerta.join(', ')}. Esas manillas no podrán entrar por ninguna puerta.</div>}
        <div className="tbl"><table>
          <thead><tr><th>Tipo</th><th>Puertas</th><th>Días válidos</th><th>Ingresos permitidos</th><th /></tr></thead>
          <tbody>{(D.tiposInfo || []).length ? D.tiposInfo.map((t) => <FilaAcceso key={t.nombre + (t.puertas || []).join('|') + (t.dias || []).join('|') + t.ingresos + puertas.join('|')} t={t} puertas={puertas} />)
            : <FilaVacia cols={5} titulo="Sin tipos de cliente" texto="Créalos en «Tipos y límites» o cárgalos con el Excel de manillas." />}</tbody>
        </table></div>
      </section>
      <Panel titulo="Puertas del evento" icono={DoorOpen} sub="Ej.: Puerta Norte, Puerta Oeste, Ingreso VIP.">
        <form className="row" onSubmit={async (e) => { e.preventDefault(); if (!nom.trim()) return; try { await accion(() => post('puertas', { nombre: nom }), { ok: 'Puerta agregada' }); setNom(''); } catch { /* aviso */ } }}>
          <div><input value={nom} onChange={(e) => setNom(e.target.value)} placeholder="Nombre de la puerta" aria-label="Nueva puerta" maxLength={40} /></div>
          <button className="btn primary"><Plus />Agregar</button>
        </form>
        <div className="stack" style={{ marginTop: 12, gap: 6 }}>
          {puertas.length ? puertas.map((p) => (
            <div key={p} className="row" style={{ alignItems: 'center' }}>
              <div><DoorOpen style={{ width: 16, verticalAlign: -3 }} /> {p}</div>
              <div className="acts">
                <button className="btn sm" aria-label={'Renombrar ' + p} onClick={() => setModal(<Confirmar titulo={`Renombrar ${p}`} campo={{ label: 'Nuevo nombre' }} boton="Guardar" onSi={(v) => accion(() => put(`puertas/${enc(p)}`, { nombre: v }), { ok: 'Puerta renombrada', silencio: true })} />)}><Pencil /></button>
                <button className="btn sm danger" aria-label={'Quitar ' + p} onClick={() => setModal(<Confirmar titulo={`Quitar ${p}`} texto="Los tipos de cliente que entraban por esta puerta ya no la tendrán." boton="Quitar" peligro onSi={() => accion(() => del(`puertas/${enc(p)}`), { ok: 'Puerta quitada', silencio: true })} />)}><Trash2 /></button>
              </div>
            </div>
          )) : <span className="muted">Todavía no hay puertas.</span>}
        </div>
      </Panel>
    </div>
  );
}

/* ---------- métodos ---------- */
function Metodos() {
  const { D, accion } = useApp();
  const [nom, setNom] = useState('');
  return (
    <Panel titulo="Métodos de recarga" icono={Wallet} sub='Cómo pagan los clientes al recargar. Los que contienen "efectivo" se cuentan en el turno de caja.'>
      <form className="row" onSubmit={async (e) => { e.preventDefault(); if (!nom.trim()) return; try { await accion(() => post('metodos', { nombre: nom }), { ok: 'Método agregado' }); setNom(''); } catch { /* aviso */ } }}>
        <div><input value={nom} onChange={(e) => setNom(e.target.value)} placeholder="Ej.: Efectivo, QR, Tarjeta" aria-label="Nuevo método" /></div>
        <button className="btn primary"><Plus />Agregar</button>
      </form>
      <div className="chips" style={{ marginTop: 16 }}>
        {D.metodos.length ? D.metodos.map((x) => <span key={x} className="pill acc" style={{ fontSize: 13, padding: '5px 12px' }}>{x}<button aria-label={'Quitar ' + x} onClick={() => accion(() => del(`metodos/${enc(x)}`)).catch(() => {})}>×</button></span>)
          : <span className="muted">Ninguno todavía.</span>}
      </div>
    </Panel>
  );
}

/* ---------- marca ---------- */
function Marca() {
  const { D } = useApp();
  const m = D.marca || {};
  const [nombre, setNombre] = useState(m.nombre || ''), [lema, setLema] = useState(m.lema || ''), [color, setColor] = useState(m.color || '#2457d6');
  const [logo, setLogo] = useState(undefined); // undefined = sin cambios · null = quitar · string = nuevo
  const [msg, setMsg, correr] = useMsg();
  const vista = logo === undefined ? (m.logo ? '/' + m.logo : null) : logo;

  const archivo = (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (f.size > 200 * 1024) { setMsg({ texto: 'El logo pesa más de 200 KB. Usa una imagen más liviana.', err: true }); e.target.value = ''; return; }
    const rd = new FileReader();
    rd.onload = () => { setLogo(rd.result); setMsg({ texto: 'Vista previa lista. Pulsa Guardar marca.', info: true }); };
    rd.readAsDataURL(f);
  };
  const guardar = async (e) => {
    e.preventDefault();
    const marca = { nombre, lema, color }; if (logo !== undefined) marca.logo = logo;
    if (await correr(() => put('config', { marca }), '✓ Marca guardada')) setLogo(undefined);
  };
  return (
    <div className="grid g-side">
      <Panel titulo="Marca del negocio" icono={Palette} sub="Se muestra en el menú, el ingreso, los comprobantes, las etiquetas y la consulta de saldo.">
        <form className="form" onSubmit={guardar}>
          <div className="row">
            <div><label htmlFor="mk-n">Nombre</label><input id="mk-n" value={nombre} onChange={(e) => setNombre(e.target.value)} maxLength={40} /></div>
            <div style={{ flex: '0 0 auto' }}><label htmlFor="mk-c">Color</label><input id="mk-c" type="color" value={color} onChange={(e) => setColor(e.target.value)} /></div>
          </div>
          <div><label htmlFor="mk-l">Lema</label><input id="mk-l" value={lema} onChange={(e) => setLema(e.target.value)} maxLength={80} /></div>
          <div>
            <span className="lbl">Logo (PNG, JPG, WEBP o SVG · máx. 200 KB)</span>
            <div className="row" style={{ alignItems: 'center' }}>
              <span className={'logo logo-prev' + (vista ? ' img' : '')} style={vista ? undefined : { background: color }}>{vista ? <img alt="" src={vista} /> : <Icono />}</span>
              <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={archivo} style={{ flex: 1 }} aria-label="Elegir logo" />
              {vista && <button type="button" className="btn sm" onClick={() => setLogo(null)}>Quitar logo</button>}
            </div>
          </div>
          <button className="btn primary">Guardar marca</button>
          <Msg m={msg} />
        </form>
      </Panel>
      <Panel titulo="Vista previa">
        <div style={{ background: 'var(--side)', borderRadius: 12, padding: 16, marginTop: 10 }}>
          <div className="brandbox" style={{ padding: 0 }}>
            <span className={'logo' + (vista ? ' img' : '')} style={vista ? undefined : { background: color }}>{vista ? <img alt="" src={vista} /> : <Icono />}</span>
            <div><b>{nombre || 'Sistema Cashless'}</b><small>{lema}</small></div>
          </div>
        </div>
        <button className="btn block" style={{ marginTop: 14, background: color, color: '#fff', borderColor: color }} type="button">Botón de ejemplo</button>
      </Panel>
    </div>
  );
}

/* ---------- general y datos ---------- */
// Conexión con la ticketera iPass: estado y sincronización manual.
export function ConexionIpass() {
  const { cargar } = useApp();
  const [st, setSt] = useState(null);
  const [m, , correr] = useMsg();
  const leer = () => get('integracion/ipass').then(setSt).catch(() => setSt({ error: true }));
  useEffect(() => { leer(); }, []);
  const sincronizar = async () => {
    const r = await correr(() => post('integracion/ipass/sincronizar'),
      (r) => `✓ Sincronizado: ${r.creado} evento(s) nuevo(s), ${r.actualizado} actualizado(s), ${r['sin cambios']} sin cambios${r.errores ? `, ${r.errores} con error` : ''}.`);
    if (r) { await cargar(); leer(); }
  };
  return (
    <Panel titulo="Conexión con iPass" icono={Link2} sub="Los eventos de iPass que tienen marcado «Usa cashless» aparecen aquí solos. También puedes crear eventos propios (sin iPass).">
      {!st ? <p className="muted">Cargando…</p> : st.error ? <p className="muted">No se pudo leer el estado.</p> : (
        <div className="stack" style={{ gap: 10 }}>
          <div>
            {st.configurado ? <span className="pill ok">Conectado{st.host ? ' a ' + st.host : ''}</span> : <span className="pill warn">Sin configurar</span>}
            <span className="muted" style={{ marginLeft: 8 }}>{st.eventos} evento(s) de iPass{st.ultima ? ' · último cambio ' + new Date(st.ultima).toLocaleString('es-BO') : ''}</span>
          </div>
          {st.configurado
            ? <div><button className="btn" onClick={sincronizar}><RefreshCw />Sincronizar con iPass</button></div>
            : <small className="muted">Falta definir IPASS_URL e IPASS_SECRET en el servidor (Coolify). Ver docs/integracion-ipass.md.</small>}
          <Msg m={m} />
        </div>
      )}
    </Panel>
  );
}

function General() {
  const { D, accion, setModal } = useApp();
  const [rubros, setRubros] = useState([]), [rubro, setRubro] = useState('evento');
  const [mDemo, , correrDemo] = useMsg();
  useEffect(() => { get('demo/rubros').then(setRubros).catch(() => {}); }, []);
  const vacio = !Object.keys(D.manillas).length && !D.movs.length && !D.puntos.length && !D.evento?.fin;

  return (
    <div className="grid g2">
      <div className="stack">
        {vacio && (
          <Panel titulo="Datos de demostración" icono={Database} sub={`Carga puntos, productos, manillas y ventas de ejemplo en «${D.evento?.nombre}» (debe estar vacío) para presentar el sistema.`}>
            <div className="row">
              <div><select value={rubro} onChange={(e) => setRubro(e.target.value)} aria-label="Rubro">{rubros.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}</select></div>
              <button className="btn primary" onClick={() => correrDemo(() => post('demo', { rubro }), (r) => `✓ Demo de ${r.rubro} cargada: ${r.manillas} manillas (${r.activas} activas), ${r.puntos} puntos con productos, ${r.jornadas} jornadas y ${r.movimientos} movimientos.`)}>Cargar demo</button>
            </div>
            <div style={{ marginTop: 10 }}><Msg m={mDemo} /></div>
          </Panel>
        )}
        {!vacio && <Panel titulo="Datos de demostración" icono={Database} sub="Para cargar la demo, crea un evento nuevo vacío desde Inicio → Nuevo evento." />}
      </div>
      <div className="stack">
        <Panel titulo="Respaldo" icono={Download} sub="Descarga todos los datos de todos los eventos en un archivo (sin contraseñas). Guárdalo en un lugar seguro.">
          <a className="btn" href="/api/respaldo"><Download />Descargar respaldo</a>
        </Panel>
        <Panel titulo="Borrar todos los datos" icono={Trash2} className="danger-zone" sub="Borra TODOS los eventos con sus manillas, movimientos, puntos, productos, tipos, métodos y turnos, y la marca. Queda un evento vacío. Los usuarios principales se conservan.">
          <button className="btn danger" onClick={() => setModal(<Confirmar titulo="¿Borrar todos los datos?" texto="Se borran manillas, movimientos, configuración y marca. No se puede deshacer." campo={{ label: 'Escribe BORRAR para confirmar' }} boton="Sí, borrar todo" peligro
            onSi={async (v) => { if (v.trim().toUpperCase() !== 'BORRAR') throw new Error('Escribe BORRAR para confirmar.'); await accion(() => post('reset'), { ok: 'Datos borrados', silencio: true }); }} />)}><Trash2 />Borrar todos los datos</button>
        </Panel>
      </div>
    </div>
  );
}

const TABS = [
  ['puntos', 'Puntos y productos', Store, Puntos], ['usuarios', 'Usuarios y permisos', Users, Usuarios],
  ['tipos', 'Tipos y límites', Tags, Tipos], ['puertas', 'Puertas y accesos', DoorOpen, Puertas], ['metodos', 'Métodos de recarga', Wallet, Metodos],
  ['general', 'General y datos', Settings2, General],
];
export default function Config() {
  const { D } = useApp();
  const [t, setT] = useState('puntos');
  const P = TABS.find((x) => x[0] === t)[3];
  return (
    <>
      <Head titulo="Configuración" sub={`Evento «${D.evento?.nombre}»: puntos, productos, reglas y operadores. Usuarios y marca son generales.`} />
      <div className="subnav" role="tablist">
        {TABS.map(([k, l, I]) => <button key={k} role="tab" aria-selected={t === k} onClick={() => setT(k)}><I />{l}</button>)}
      </div>
      {/* El formulario de marca se rearma si la marca cambia en el servidor (p. ej. al borrar todo). */}
      <P key={(t === 'marca' ? JSON.stringify(D.marca) : t) + '-' + D.evento?.id} />
    </>
  );
}
