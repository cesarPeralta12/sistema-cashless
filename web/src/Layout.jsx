import { useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { Activity, BarChart3, CalendarDays, CloudOff, CreditCard, Download, LayoutDashboard, LogOut, Receipt, Settings, ShoppingCart, Undo2, Wallet } from 'lucide-react';
import { useApp } from './store.jsx';
import { Logo } from './ui.jsx';
import { SelectorEvento } from './Evento.jsx';
import { iniciales, pantallasDe, ROL } from './util.js';

export const ICONOS = { inicio: LayoutDashboard, manillas: CreditCard, recargas: Wallet, cobro: ShoppingCart, ventas: Receipt, cierre: Undo2, reportes: BarChart3, config: Settings, eventos: CalendarDays, monitor: Activity, incidencias: CloudOff };

// Solo se ofrece instalar en celulares y tablets.
const ES_MOVIL = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (matchMedia('(pointer:coarse)').matches && !matchMedia('(pointer:fine)').matches);
let instalable = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); if (ES_MOVIL) instalable = e; });

export default function Layout() {
  const { yo, D, salir } = useApp();
  const vistas = pantallasDe(yo.rol);
  const [inst, setInst] = useState(!!instalable);
  useEffect(() => { const f = () => setInst(!!instalable); window.addEventListener('beforeinstallprompt', f); return () => window.removeEventListener('beforeinstallprompt', f); }, []);
  const instalar = async () => { if (!instalable) return; instalable.prompt(); await instalable.userChoice; instalable = null; setInst(false); };
  const m = D.marca || {};

  const links = vistas.map((v) => {
    const I = ICONOS[v.ruta];
    return <NavLink key={v.ruta} to={'/' + v.ruta}><I />{v.titulo}{v.ruta === 'incidencias' && D.incidencias > 0 && <span className="pill bad" style={{ marginLeft: 6 }}>{D.incidencias}</span>}</NavLink>;
  });

  return (
    <div className="app">
      <aside className="side">
        <div className="brandbox"><Logo marca={m} /><div><b>{m.nombre || 'Sistema Cashless'}</b><small>{m.lema || 'Pagos con manilla'}</small></div></div>
        <SelectorEvento />
        <nav className="nav"><span className="nav-l">Menú</span>{links}</nav>
        {inst && <button className="btn block" style={{ marginBottom: 10 }} onClick={instalar}><Download />Instalar app</button>}
        <div className="me">
          <span className="avatar">{iniciales(yo.nombre)}</span>
          <div><b>{yo.nombre}</b><small>{ROL[yo.rol]}</small></div>
          <button className="iconbtn" onClick={() => salir()} title="Cerrar sesión" aria-label="Cerrar sesión"><LogOut /></button>
        </div>
      </aside>
      <div className="main">
        <div className="topbar">
          <Logo marca={m} /><b>{m.nombre || 'Sistema Cashless'}</b>
          <SelectorEvento compacto />
          {inst && <button className="iconbtn" onClick={instalar} aria-label="Instalar app"><Download /></button>}
          <span className="avatar" title={yo.nombre}>{iniciales(yo.nombre)}</span>
          <button className="iconbtn" onClick={() => salir()} aria-label="Cerrar sesión"><LogOut /></button>
        </div>
        <main className="page"><Outlet /></main>
      </div>
      {vistas.length > 1 && <nav className="tabbar">{links}</nav>}
    </div>
  );
}
