import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, CloudOff, TrendingDown } from 'lucide-react';
import { get, post } from '../api.js';
import { useApp } from '../store.jsx';
import { FilaVacia, Head } from '../ui.jsx';
import { CodLink, Confirmar } from '../modales.jsx';
import { fechaHora } from '../util.js';

const QUE = { cobros: 'Cobro', recargas: 'Recarga', aviso: 'Aviso' };

// Operaciones que las cajas y los puntos hicieron sin internet y que necesitan que alguien las mire.
export default function Incidencias() {
  const { D, yo, money, accion, setModal } = useApp();
  const [R, setR] = useState(null), [err, setErr] = useState(''), [todas, setTodas] = useState(false);
  const leer = useCallback(() => get('incidencias').then((r) => { setR(r); setErr(''); }).catch((e) => setErr(e.message)), []);
  useEffect(() => { leer(); }, [leer, D.incidencias, D.resumen?.n]);
  const puede = ['admin', 'supervisor'].includes(yo.rol);
  const L = (R?.lista || []).filter((i) => todas || !i.revisado);

  const revisar = (i) => setModal(<Confirmar titulo="Marcar como revisada" texto={`${QUE[i.ruta]} de ${money(i.monto)} · manilla #${i.cod || '—'}. ${i.motivo}`}
    campo={{ label: 'Qué se hizo (obligatorio)', placeholder: 'Ej.: se habló con la barra' }} boton="Marcar revisada"
    onSi={async (nota) => { await accion(() => post(`incidencias/${i.id}/revisar`, { nota }), { ok: 'Incidencia revisada', silencio: true }); leer(); }} />);
  const registrar = (i) => setModal(<Confirmar titulo="Registrar ahora" texto={`Se vuelve a intentar registrar: ${QUE[i.ruta].toLowerCase()} de ${money(i.monto)} en la manilla #${i.cod}. Cambiará su saldo.`} boton="Registrar"
    onSi={async () => { await accion(() => post(`incidencias/${i.id}/registrar`), { ok: 'Operación registrada', silencio: true }); leer(); }} />);

  return (
    <>
      <Head titulo="Sin internet" sub="Cobros y recargas hechos sin conexión que no cumplieron una regla o no se pudieron registrar.">
        <button className="btn" onClick={() => setTodas(!todas)}>{todas ? 'Ver solo pendientes' : 'Ver también revisadas'}</button>
      </Head>
      {err && <div className="msg err" style={{ marginBottom: 12 }}>{err}</div>}
      {R?.negativas.length > 0 && (
        <section className="panel flush" style={{ marginBottom: 16 }}>
          <div className="ph"><h3><TrendingDown size={17} style={{ verticalAlign: -3, marginRight: 6 }} />Manillas con saldo negativo</h3></div>
          <p className="muted" style={{ margin: '-6px 20px 12px', fontSize: 13.5 }}>Gastaron más de lo que el servidor conoce. Casi siempre falta subir una recarga: conecta a internet los celulares de las cajas. Si ya subieron todo, revisa la manilla.</p>
          <div className="tbl"><table>
            <thead><tr><th>Manilla</th><th>Cliente</th><th className="num">Saldo</th></tr></thead>
            <tbody>{R.negativas.map((m) => <tr key={m.cod}><td><CodLink cod={m.cod} /></td><td>{m.cli || '—'}</td><td className="num">{money(m.saldo)}</td></tr>)}</tbody>
          </table></div>
        </section>
      )}
      <section className="panel flush">
        <div className="ph"><h3><CloudOff size={17} style={{ verticalAlign: -3, marginRight: 6 }} />{todas ? 'Todas las incidencias' : 'Pendientes de revisar'}</h3></div>
        <div className="tbl"><table>
          <thead><tr><th>Cuándo</th><th>Operación</th><th>Manilla</th><th className="num">Monto</th><th>Motivo</th><th /></tr></thead>
          <tbody>{L.length ? L.map((i) => (
            <tr key={i.id}>
              <td className="muted">{fechaHora(i.t)}</td>
              <td>{QUE[i.ruta]}{i.ruta !== 'aviso' && <> <span className={'pill ' + (i.registrada ? 'warn' : 'bad')}>{i.registrada ? 'Registrada' : 'No registrada'}</span></>}<br /><small className="muted">{[i.punto, i.op, i.equipo].filter(Boolean).join(' · ')}</small></td>
              <td>{i.cod && D.manillas[i.cod] ? <CodLink cod={i.cod} /> : i.cod || '—'}</td>
              <td className="num">{money(i.monto)}</td>
              <td style={{ whiteSpace: 'normal', minWidth: 220 }}>{i.motivo}{i.revisado && <><br /><small className="muted"><CheckCircle2 size={13} style={{ verticalAlign: -2 }} /> {i.reviso}: {i.nota}</small></>}</td>
              <td><div className="acts">
                {puede && !i.revisado && !i.registrada && i.ruta !== 'aviso' && <button className="btn sm primary" onClick={() => registrar(i)}>Registrar</button>}
                {puede && !i.revisado && <button className="btn sm" onClick={() => revisar(i)}>Revisada</button>}
              </div></td>
            </tr>
          )) : <FilaVacia cols={6} titulo={R ? 'Nada pendiente' : 'Cargando…'} texto={R ? 'Todo lo que se hizo sin internet está en orden.' : ''} />}</tbody>
        </table></div>
      </section>
    </>
  );
}
