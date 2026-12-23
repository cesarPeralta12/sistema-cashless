import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import './styles.css';
import { AppProvider, useApp } from './store.jsx';
import Layout from './Layout.jsx';
import { ElegirEvento } from './Evento.jsx';
import Login from './pages/Login.jsx';
import Inicio from './pages/Inicio.jsx';
import Manillas from './pages/Manillas.jsx';
import Recargas from './pages/Recargas.jsx';
import Cobro from './pages/Cobro.jsx';
import Cierre from './pages/Cierre.jsx';
import Reportes from './pages/Reportes.jsx';
import Config from './pages/Config.jsx';
import Eventos from './pages/Eventos.jsx';
import Monitor from './pages/Monitor.jsx';
import Incidencias from './pages/Incidencias.jsx';
import MisVentas from './pages/MisVentas.jsx';
import { pantallasDe } from './util.js';

const PAGINAS = { inicio: Inicio, manillas: Manillas, recargas: Recargas, cobro: Cobro, cierre: Cierre, reportes: Reportes, config: Config, eventos: Eventos, monitor: Monitor, incidencias: Incidencias, ventas: MisVentas };

function Rutas() {
  const { yo, D } = useApp();
  if (yo === undefined) return <div className="splash"><div className="spin" /></div>;
  if (!yo) return <Login />;
  if (!D.cargado) return <div className="splash"><div className="spin" /></div>;
  if (!D.evento) return <ElegirEvento />;
  const vistas = pantallasDe(yo.rol);
  const primera = '/' + (vistas[0]?.ruta || 'inicio');
  return (
    <Routes>
      <Route element={<Layout />}>
        {vistas.map((v) => { const P = PAGINAS[v.ruta]; return <Route key={v.ruta} path={v.ruta + '/*'} element={<P />} />; })}
        <Route path="*" element={<Navigate to={primera} replace />} />
      </Route>
    </Routes>
  );
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <AppProvider><Rutas /></AppProvider>
    </BrowserRouter>
  </StrictMode>,
);

if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('/sw.js').catch(() => {});
