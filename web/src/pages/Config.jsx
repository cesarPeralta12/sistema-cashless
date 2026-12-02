import { useEffect, useState } from 'react';
import { Database, Download, KeyRound, Palette, Pencil, Plus, Settings2, ShieldAlert, Store, Tags, Trash2, Users, Wallet } from 'lucide-react';
import { del, get, post, put } from '../api.js';
import { useApp } from '../store.jsx';
import { Clave, FilaVacia, Icono, Msg, Panel, useMsg, Head } from '../ui.jsx';
import { Confirmar } from '../modales.jsx';
import { PERM, PIN_ROLES, ROL, ROLES, STOCK_BAJO } from '../util.js';

const enc = encodeURIComponent;

/* ---------- puntos y productos ---------- */
function Puntos() {
  const { D, money, accion, setModal } = useApp();
  const [nom, setNom] = useState('');
  const [pt, setPt] = useState('');
  const [pn, setPn] = useState(''), [pp, setPp] = useState(''), [pr, setPr] = useState(false), [ps, setPs] = useState('');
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
    <div className="grid g2">
      <section className="panel flush">
        <div className="ph"><h3>Puntos de consumo</h3></div>
        <form className="row" style={{ padding: '0 20px 14px' }} onSubmit={async (e) => { e.preventDefault(); if (!nom.trim()) return; try { await accion(() => post('puntos', { nombre: nom }), { ok: 'Punto agregado' }); setNom(''); } catch { /* aviso mostrado */ } }}>
          <div><input value={nom} onChange={(e) => setNom(e.target.value)} placeholder="Ej.: Barra 1, Comidas, Tienda" aria-label="Nombre del punto" /></div>
          <button className="btn primary"><Plus />Agregar</button>
        </form>
        <div className="tbl"><table>
          <thead><tr><th>Punto</th><th className="num">Productos</th><th className="num">Ventas</th><th /></tr></thead>
          <tbody>
            {D.puntos.length ? D.puntos.map((p) => (
              <tr key={p} style={p === sel ? { background: 'var(--accent-soft)' } : undefined}>
                <td><button className="linkbtn" onClick={() => setPt(p)}>{p}</button></td>
                <td className="num">{D.productos.filter((x) => x.punto === p).length}</td>
                <td className="num">{money(ventas(p))}</td>
                <td><div className="acts"><button className="btn sm" onClick={() => renombrar(p)}><Pencil />Renombrar</button><button className="btn sm danger" onClick={() => quitar(p)} aria-label={'Quitar ' + p}><Trash2 /></button></div></td>
              </tr>
            )) : <FilaVacia cols={4} titulo="Sin puntos de consumo" texto="Ej.: Barra 1, Comidas, Tienda." />}
          </tbody>
        </table></div>
      </section>

      <section className="panel flush">
        <div className="ph">
          <h3>Productos</h3>
          <div style={{ flex: '0 1 220px' }}><select value={sel} onChange={(e) => setPt(e.target.value)} aria-label="Punto">
            {D.puntos.length ? D.puntos.map((p) => <option key={p}>{p}</option>) : <option value="">Primero crea un punto</option>}
          </select></div>
        </div>
        <form className="row" style={{ padding: '0 20px 14px' }} onSubmit={async (e) => {
          e.preventDefault();
          if (await correr(() => post('productos', { punto: sel, nombre: pn, precio: pp, restringido: pr, stock: ps }), '✓ Producto agregado')) { setPn(''); setPp(''); setPr(false); setPs(''); }
        }}>
          <div><label htmlFor="pr-n">Producto</label><input id="pr-n" value={pn} onChange={(e) => setPn(e.target.value)} placeholder="Cerveza" /></div>
          <div style={{ flex: '0 1 110px' }}><label htmlFor="pr-p">Precio</label><input id="pr-p" type="number" min="0.01" step="0.01" value={pp} onChange={(e) => setPp(e.target.value)} /></div>
          <div style={{ flex: '0 1 100px' }}><label htmlFor="pr-s">Stock</label><input id="pr-s" type="number" min="0" step="1" value={ps} onChange={(e) => setPs(e.target.value)} placeholder="Sin control" /></div>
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
                <td className="num">{x.stock == null ? <span className="muted">—</span> : <span className={'pill ' + (x.stock === 0 ? 'bad' : x.stock <= STOCK_BAJO ? 'warn' : 'ok')}>{x.stock === 0 ? 'Agotado' : x.stock.toLocaleString('es-BO')}</span>}</td>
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

function EditarProducto({ x }) {
  const { accion, setModal } = useApp();
  const [n, setN] = useState(x.nombre), [p, setP] = useState(String(x.precio)), [r, setR] = useState(x.restringido), [s, setS] = useState(x.stock == null ? '' : String(x.stock));
  const [err, setErr] = useState('');
  const guardar = async (e) => {
    e.preventDefault();
    try { await accion(() => put(`productos/${x.id}`, { nombre: n, precio: p, restringido: r, stock: s }), { ok: 'Producto actualizado', silencio: true }); setModal(null); }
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

function Usuarios() {
  const { D, accion, setModal } = useApp();
  return (
    <div className="stack">
      <section className="panel flush">
        <div className="ph"><h3>Usuarios</h3><button className="btn primary" onClick={() => setModal(<UsuarioForm />)}><Plus />Nuevo usuario</button></div>
        <div className="tbl"><table>
          <thead><tr><th>Nombre</th><th>Perfil</th><th>Acceso</th><th>Ingresa con</th><th /></tr></thead>
          <tbody>
            {D.usuarios.map((u) => (
              <tr key={u.id}>
                <td><strong>{u.nombre}</strong></td><td>{ROL[u.rol]}</td>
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
  const [tope, setTope] = useState(t.tope ? String(t.tope) : ''), [r, setR] = useState(t.restringido);
  const cambio = (tope || '0') !== String(t.tope || 0) || r !== t.restringido;
  return (
    <tr>
      <td><strong>{t.nombre}</strong></td>
      <td><input className="mini-in" type="number" min="0" step="0.01" value={tope} onChange={(e) => setTope(e.target.value)} placeholder="Sin límite" aria-label={'Tope diario de ' + t.nombre} /></td>
      <td><label className="chk"><input type="checkbox" checked={r} onChange={(e) => setR(e.target.checked)} />{r ? 'Sí' : 'No'}</label></td>
      <td><div className="acts">
        <button className="btn sm primary" disabled={!cambio} onClick={() => accion(() => put(`tipos/${enc(t.nombre)}/reglas`, { tope, restringido: r }), { ok: `Reglas de ${t.nombre} guardadas${+tope ? ' · tope ' + money(+tope) : ''}` }).catch(() => {})}>Guardar</button>
        <button className="btn sm" onClick={() => setModal(<Confirmar titulo={`Renombrar ${t.nombre}`} campo={{ label: 'Nuevo nombre' }} boton="Guardar" onSi={(v) => accion(() => put(`tipos/${enc(t.nombre)}`, { nombre: v }), { ok: 'Tipo renombrado', silencio: true })} />)}><Pencil /></button>
        <button className="btn sm danger" aria-label={'Quitar ' + t.nombre} onClick={() => accion(() => del(`tipos/${enc(t.nombre)}`), { ok: 'Tipo quitado' }).catch(() => {})}><Trash2 /></button>
      </div></td>
    </tr>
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
        <p className="muted" style={{ margin: '-6px 20px 12px', fontSize: 13.5 }}>Tope diario: lo máximo que puede gastar por día. Restringido: no puede comprar productos marcados como restringidos (p. ej. menores de edad).</p>
        <form className="row" style={{ padding: '0 20px 14px' }} onSubmit={async (e) => { e.preventDefault(); if (!nom.trim()) return; try { await accion(() => post('tipos', { nombre: nom }), { ok: 'Tipo agregado' }); setNom(''); } catch { /* aviso */ } }}>
          <div><input value={nom} onChange={(e) => setNom(e.target.value)} placeholder="Ej.: General, VIP, Menor de edad" aria-label="Nuevo tipo" /></div>
          <button className="btn primary"><Plus />Agregar</button>
        </form>
        <div className="tbl"><table>
          <thead><tr><th>Tipo</th><th>Tope diario</th><th>Restringido</th><th /></tr></thead>
          <tbody>{(D.tiposInfo || []).length ? D.tiposInfo.map((t) => <FilaTipo key={t.nombre + t.tope + t.restringido} t={t} />) : <FilaVacia cols={4} titulo="Sin tipos de cliente" texto="Ej.: General, VIP, Menor de edad." />}</tbody>
        </table></div>
      </section>
      <Panel titulo="Monto máximo por cobro" icono={ShieldAlert} sub="Evita errores de digitación grandes. Déjalo vacío para no limitar.">
        <form className="row" onSubmit={(e) => { e.preventDefault(); accion(() => put('config', { limCobro: lim }), { ok: +lim > 0 ? 'Monto máximo por cobro: ' + money(+lim) : 'Sin monto máximo por cobro' }).catch(() => {}); }}>
          <div><input type="number" min="0" step="0.01" value={lim} onChange={(e) => setLim(e.target.value)} placeholder="Sin límite" aria-label="Monto máximo por cobro" /></div>
          <button className="btn primary">Guardar</button>
        </form>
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
function General() {
  const { D, accion, setModal } = useApp();
  const [mon, setMon] = useState(D.moneda);
  const [rubros, setRubros] = useState([]), [rubro, setRubro] = useState('evento');
  const [mDemo, , correrDemo] = useMsg();
  useEffect(() => { get('demo/rubros').then(setRubros).catch(() => {}); }, []);
  const vacio = !Object.keys(D.manillas).length && !D.movs.length && !D.puntos.length && !D.evento;
  const pol = [['devolver', 'Devolver saldo'], ['mantener', 'Mantener saldo'], ['cerrar', 'Cerrar manilla']];

  return (
    <div className="grid g2">
      <div className="stack">
        <Panel titulo="Moneda" icono={Settings2}>
          <form className="row" style={{ marginTop: 10 }} onSubmit={(e) => { e.preventDefault(); accion(() => put('config', { moneda: mon.trim() || 'Bs' }), { ok: 'Moneda guardada' }).catch(() => {}); }}>
            <div><input value={mon} onChange={(e) => setMon(e.target.value)} maxLength={5} aria-label="Moneda" /></div>
            <button className="btn primary">Guardar</button>
          </form>
        </Panel>
        <Panel titulo="Política de cierre de cuenta" sub="Qué puede hacer la caja cuando el cliente se va.">
          <div className="stack" style={{ gap: 10 }}>
            {pol.map(([k, l]) => <label key={k} className="chk"><input type="checkbox" checked={!!D.pol[k]} onChange={(e) => accion(() => put('config', { pol: { [k]: e.target.checked } })).catch(() => {})} />{l}</label>)}
          </div>
        </Panel>
      </div>
      <div className="stack">
        {vacio && (
          <Panel titulo="Datos de demostración" icono={Database} sub="Carga puntos, productos, manillas y ventas de ejemplo según el rubro para presentar el sistema.">
            <div className="row">
              <div><select value={rubro} onChange={(e) => setRubro(e.target.value)} aria-label="Rubro">{rubros.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}</select></div>
              <button className="btn primary" onClick={() => correrDemo(() => post('demo', { rubro }), (r) => `✓ Demo de ${r.rubro} cargada: ${r.manillas} manillas (${r.activas} activas), ${r.puntos} puntos con productos, ${r.eventos} eventos y ${r.movimientos} movimientos.`)}>Cargar demo</button>
            </div>
            <div style={{ marginTop: 10 }}><Msg m={mDemo} /></div>
          </Panel>
        )}
        <Panel titulo="Respaldo" icono={Download} sub="Descarga todos los datos en un archivo (sin contraseñas). Guárdalo en un lugar seguro.">
          <a className="btn" href="/api/respaldo"><Download />Descargar respaldo</a>
        </Panel>
        <Panel titulo="Borrar todos los datos" icono={Trash2} className="danger-zone" sub="Borra manillas, movimientos, puntos, productos, tipos, métodos, turnos y la marca. Los usuarios principales se conservan.">
          <button className="btn danger" onClick={() => setModal(<Confirmar titulo="¿Borrar todos los datos?" texto="Se borran manillas, movimientos, configuración y marca. No se puede deshacer." campo={{ label: 'Escribe BORRAR para confirmar' }} boton="Sí, borrar todo" peligro
            onSi={async (v) => { if (v.trim().toUpperCase() !== 'BORRAR') throw new Error('Escribe BORRAR para confirmar.'); await accion(() => post('reset'), { ok: 'Datos borrados', silencio: true }); }} />)}><Trash2 />Borrar todos los datos</button>
        </Panel>
      </div>
    </div>
  );
}

const TABS = [
  ['puntos', 'Puntos y productos', Store, Puntos], ['usuarios', 'Usuarios y permisos', Users, Usuarios],
  ['tipos', 'Tipos y límites', Tags, Tipos], ['metodos', 'Métodos de recarga', Wallet, Metodos],
  ['marca', 'Marca', Palette, Marca], ['general', 'General y datos', Settings2, General],
];
export default function Config() {
  const { D } = useApp();
  const [t, setT] = useState('puntos');
  const P = TABS.find((x) => x[0] === t)[3];
  return (
    <>
      <Head titulo="Configuración" sub="Puntos de venta, usuarios, reglas y la identidad de tu negocio." />
      <div className="subnav" role="tablist">
        {TABS.map(([k, l, I]) => <button key={k} role="tab" aria-selected={t === k} onClick={() => setT(k)}><I />{l}</button>)}
      </div>
      {/* El formulario de marca se rearma si la marca cambia en el servidor (p. ej. al borrar todo). */}
      <P key={t === 'marca' ? JSON.stringify(D.marca) : t === 'general' ? D.moneda : t} />
    </>
  );
}
