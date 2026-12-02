import { useEffect, useState } from 'react';
import { CheckCircle2, LogIn } from 'lucide-react';
import { get, post } from '../api.js';
import { aplicarMarca, useApp } from '../store.jsx';
import { Clave, Logo } from '../ui.jsx';
import { ROL } from '../util.js';

export default function Login() {
  const { entrar, aviso, toast } = useApp();
  const [us, setUs] = useState(null);
  const [marca, setMarca] = useState(null);
  const [u, setU] = useState('');
  const [c, setC] = useState('');
  const [err, setErr] = useState(aviso && aviso !== 'Inicia sesión para continuar.' ? aviso : '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    get('usuarios').then((L) => { const a = L.filter((x) => x.activo); setUs(a); if (a[0]) setU(a[0].id); }).catch(() => setUs([]));
    get('marca').then((m) => { setMarca(m); aplicarMarca(m); }).catch(() => {});
  }, []);

  const sel = us?.find((x) => x.id === u);
  const enviar = async (e) => {
    e.preventDefault(); setBusy(true); setErr('');
    try { const r = await post('login', { usuario: u, clave: c }); await entrar(r); toast('Hola, ' + r.nombre); }
    catch (x) { setErr(x.message); setC(''); }
    setBusy(false);
  };
  const nombre = marca?.nombre || 'Sistema Cashless';

  return (
    <div className="login">
      <div className="login-art">
        <div className="brandbox" style={{ padding: 0, position: 'relative', zIndex: 1 }}><Logo marca={marca} /><div><b>{nombre}</b></div></div>
        <div style={{ position: 'relative', zIndex: 1 }}>
          <h2>{marca?.lema || 'Pagos rápidos con una sola manilla.'}</h2>
          <p>Recarga, cobra y controla cada movimiento en tiempo real, desde cualquier punto de tu negocio.</p>
          <ul>
            <li><CheckCircle2 />Cobros en segundos, sin efectivo</li>
            <li><CheckCircle2 />Saldo siempre seguro en el servidor</li>
            <li><CheckCircle2 />Reportes y cierre de caja al instante</li>
          </ul>
        </div>
        <small style={{ color: 'var(--side-mute)', position: 'relative', zIndex: 1 }}>Sistema Cashless</small>
      </div>
      <div className="login-form">
        <form className="card form" onSubmit={enviar}>
          <div className="login-mob"><Logo marca={marca} /><b style={{ fontFamily: 'var(--f-head)', fontSize: 17 }}>{nombre}</b></div>
          <div><h1>Iniciar sesión</h1><p className="sub">Elige tu usuario e ingresa tu {sel?.pin ? 'PIN' : 'contraseña'}.</p></div>
          <div>
            <label htmlFor="lg-u">Usuario</label>
            <select id="lg-u" value={u} onChange={(e) => { setU(e.target.value); setC(''); }} disabled={!us?.length}>
              {us?.length ? us.map((x) => <option key={x.id} value={x.id}>{x.nombre}{x.nombre === ROL[x.rol] ? '' : ' · ' + ROL[x.rol]}</option>)
                : <option value="">{us ? 'No hay usuarios con clave' : 'Cargando…'}</option>}
            </select>
          </div>
          <div>
            <label htmlFor="lg-c">{sel?.pin ? 'PIN' : 'Contraseña'}</label>
            <Clave id="lg-c" value={c} onChange={setC} pin={sel?.pin} autoFocus />
          </div>
          {us && !us.length && <div className="msg err">El administrador todavía no tiene contraseña. Configura ADMIN_PASSWORD en el servidor.</div>}
          {err && <div className="msg err">{err}</div>}
          <button className="btn primary lg" disabled={busy || !u || !c}><LogIn />{busy ? 'Ingresando…' : 'Ingresar'}</button>
          <p className="muted" style={{ fontSize: 13, textAlign: 'center', margin: 0 }}>¿Eres cliente? <a href="/saldo.html">Consulta tu saldo</a></p>
        </form>
      </div>
    </div>
  );
}
