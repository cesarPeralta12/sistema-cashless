import { useEffect, useRef, useState } from 'react';
import { Check, Delete, Nfc, Receipt, ScanLine, X } from 'lucide-react';
import { post } from '../api.js';
import { useApp } from '../store.jsx';
import { Head, Vacio } from '../ui.jsx';
import { useComprobante } from '../modales.jsx';
import { STOCK_BAJO, fmtNum, misPuntos, norm, r2, uid } from '../util.js';

const PUEDE_QR = typeof window !== 'undefined' && 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia;
const codigoDeQR = (txt) => { try { const c = new URL(txt).searchParams.get('c'); if (c) return norm(c); } catch { /* texto simple */ } return norm(txt); };

export default function Cobro() {
  const { D, yo, money, cargar, ocupado, toast } = useApp();
  const ver = useComprobante();
  const [punto, setPunto] = useState('');
  const [paso, setPaso] = useState(0); // 0 armar · 1 leer manilla · 2 resultado
  const [monto, setMonto] = useState('');
  const [items, setItems] = useState({});
  const [libre, setLibre] = useState(false);
  const [cod, setCod] = useState('');
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [qr, setQr] = useState(false);
  const idem = useRef(null);
  const video = useRef(null);
  const qrRef = useRef({ stream: null, timer: null });

  const P = misPuntos(D, yo, 'venta');
  const pt = P.includes(punto) ? punto : P[0] || '';
  // Agotados no se ofrecen: vuelven a aparecer al reponer stock.
  const lista = D.productos.filter((x) => x.punto === pt && x.stock !== 0);
  const conProd = lista.length > 0 && !libre;
  const total = conProd ? r2(Object.entries(items).reduce((a, [id, n]) => a + (lista.find((x) => x.id === +id)?.precio || 0) * n, 0)) : +monto || 0;

  useEffect(() => { ocupado.current = paso === 1; return () => { ocupado.current = false; }; }, [paso, ocupado]);
  const pararQR = () => {
    clearInterval(qrRef.current.timer);
    qrRef.current.stream?.getTracks().forEach((t) => t.stop());
    qrRef.current = { stream: null, timer: null };
    setQr(false);
  };
  useEffect(() => pararQR, []);

  if (D.evento?.soloManilla) return <><Head titulo="Cobro" /><div className="panel"><Vacio titulo="Cobro solo con la manilla" texto="En este evento se cobra acercando la manilla a la app del celular. Se cambia en Configuración → Tipos y límites." icono={Nfc} /></div></>;

  const reiniciar = () => { pararQR(); setPaso(0); setMonto(''); setItems({}); setCod(''); setRes(null); };
  const tecla = (k) => setMonto((m) => (k === 'C' ? '' : k === '⌫' ? m.slice(0, -1) : m.length < 6 && !(m === '' && k === '0') ? m + k : m));
  const quitar = (id) => setItems((it) => { const n = { ...it }; if (n[id] > 1) n[id]--; else delete n[id]; return n; });

  const cobrar = async (k) => {
    if (!k) return;
    setBusy(true); pararQR();
    const body = conProd
      ? { cod: k, punto: pt, idem: idem.current, items: Object.entries(items).map(([id, cant]) => ({ id: +id, cant })) }
      : { cod: k, monto: +monto, punto: pt, idem: idem.current };
    try {
      const r = await post('cobros', body);
      setRes({ ok: true, r });
      toast(`Pago aprobado · ${money(r.antes - r.saldo)} en ${pt}`);
      if (r.stockBajo?.length) setTimeout(() => toast('Stock bajo: ' + r.stockBajo.map((x) => `${x.nombre} (quedan ${x.stock})`).join(', '), true), 1200);
      if (navigator.vibrate) navigator.vibrate(60);
    } catch (e) { setRes({ ok: false, error: e.message, red: !!e.red, cod: k }); }
    setPaso(2); setBusy(false);
    cargar().catch(() => {});
  };

  const iniciarQR = async () => {
    try {
      const det = new window.BarcodeDetector({ formats: ['qr_code'] });
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      qrRef.current.stream = stream; setQr(true);
      setTimeout(async () => {
        const v = video.current; if (!v) return;
        v.srcObject = stream; await v.play();
        qrRef.current.timer = setInterval(async () => {
          try { const r = await det.detect(v); if (r[0]) { cobrar(codigoDeQR(r[0].rawValue)); } } catch { /* sigue buscando */ }
        }, 250);
      }, 0);
    } catch { pararQR(); toast('No se pudo usar la cámara. Escribe el código.', true); }
  };

  if (!P.length) return <><Head titulo="Cobro" /><div className="panel"><Vacio titulo="No tienes puntos de venta abiertos" texto={D.puntos.length ? 'Tus puntos están cerrados o no estás asignado a ninguno. Pide al administrador que lo revise en Configuración → Puntos.' : 'Un administrador debe crearlos en Configuración.'} /></div></>;

  const top = <div className="pos-top"><span>{yo.nombre}</span><b>{pt}</b></div>;
  const monto$ = <div className="amount"><small>{D.moneda}</small>{fmtNum(total)}</div>;

  return (
    <>
      <Head titulo="Cobro" sub="Elige los productos o escribe el monto y acerca la manilla." />
      <div className="pos">
        <div className="pos-card">
          {top}
          <div className="pos-body">
            {paso === 0 && <>
              <div><label htmlFor="pp">Punto de venta</label>
                <select id="pp" value={pt} onChange={(e) => { setPunto(e.target.value); setItems({}); setMonto(''); }}>
                  {P.map((p) => <option key={p}>{p}</option>)}
                </select></div>
              {conProd && <div className="prods">
                {lista.map((x) => (
                  <button key={x.id} type="button" className={items[x.id] ? 'on' : ''} disabled={x.stock != null && (items[x.id] || 0) >= x.stock}
                    onClick={() => setItems((it) => ({ ...it, [x.id]: (it[x.id] || 0) + 1 }))}>
                    {x.nombre}{x.restringido && <span className="tag-r" title="Restringido">R</span>}<small>{money(x.precio)}</small>
                    {x.stock != null && <small className={'stk' + (x.stock === 0 ? ' agotado' : x.stock <= (x.stockMin ?? STOCK_BAJO) ? ' bajo' : '')}>{x.stock === 0 ? 'Agotado' : 'Quedan ' + x.stock}</small>}
                    {items[x.id] > 0 && <span className="q">{items[x.id]}</span>}
                  </button>
                ))}
              </div>}
              {conProd && Object.keys(items).length > 0 && <div className="cart">
                {Object.entries(items).map(([id, n]) => { const x = lista.find((y) => y.id === +id); return x && (
                  <div key={id}><span><button type="button" className="minus-btn" onClick={() => quitar(id)} aria-label={'Quitar uno de ' + x.nombre}>−</button>{n} × {x.nombre}</span><span>{money(x.precio * n)}</span></div>); })}
              </div>}
              {monto$}
              {!conProd && <div className="keys">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].map((k) => <button key={k} type="button" onClick={() => tecla(k)} aria-label={k === '⌫' ? 'Borrar' : k}>{k === '⌫' ? <Delete /> : k}</button>)}
              </div>}
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                {lista.length ? <button type="button" className="linkbtn" onClick={() => { setLibre(!libre); setItems({}); setMonto(''); }}>{libre ? 'Elegir productos' : 'Monto libre'}</button> : <span />}
                {conProd && Object.keys(items).length > 0 && <button type="button" className="linkbtn" onClick={() => setItems({})}>Limpiar</button>}
              </div>
              <button className="btn primary lg block" disabled={!(total > 0)} onClick={() => { idem.current = uid(); setPaso(1); }}>Cobrar {total > 0 ? money(total) : ''}</button>
            </>}

            {paso === 1 && <>
              {monto$}
              {!qr && <div className="tap"><span className="ring"><Nfc /></span>Acerque la manilla</div>}
              {PUEDE_QR && (qr ? <div className="scan"><video ref={video} playsInline muted /></div>
                : <button className="btn block" type="button" onClick={iniciarQR}><ScanLine />Escanear QR de la manilla</button>)}
              <form className="form" onSubmit={(e) => { e.preventDefault(); cobrar(norm(cod)); }}>
                <div><label htmlFor="lee">{PUEDE_QR ? 'O escribe el código' : 'Código de la manilla'}</label>
                  <input id="lee" className="mono" value={cod} onChange={(e) => setCod(e.target.value)} placeholder="000001" autoComplete="off" inputMode="numeric" autoFocus /></div>
                <button className="btn primary lg" disabled={busy || !cod.trim()}>{busy ? 'Cobrando…' : 'Cobrar a esta manilla'}</button>
              </form>
              <button className="btn" type="button" onClick={() => { pararQR(); setPaso(0); }}>Cancelar</button>
            </>}

            {paso === 2 && res && <>
              {res.ok ? (
                <div className="result ok">
                  <span className="big"><Check /></span><h3>Pago aprobado</h3>
                  <table><tbody>
                    <tr><td>Manilla</td><td className="num mono">#{res.r.cod}</td></tr>
                    <tr><td>Saldo anterior</td><td className="num">{money(res.r.antes)}</td></tr>
                    <tr><td>Consumo</td><td className="num">{money(res.r.antes - res.r.saldo)}</td></tr>
                    <tr><td><strong>Saldo nuevo</strong></td><td className="num"><strong>{money(res.r.saldo)}</strong></td></tr>
                  </tbody></table>
                </div>
              ) : (
                res.red ? (
                  <div className="result bad"><span className="big"><X /></span><h3>Sin respuesta del servidor</h3>No sabemos si el cobro se registró. Pulsa «Reintentar»: si ya se cobró, no se cobrará de nuevo.</div>
                ) : <div className="result bad"><span className="big"><X /></span><h3>Rechazado</h3>{res.error}</div>
              )}
              {!res.ok && res.red && <button className="btn primary lg" disabled={busy} onClick={() => cobrar(res.cod)}>Reintentar el mismo cobro</button>}
              {res.ok && res.r.id && <button className="btn" onClick={() => ver({ tipo: 'Cobro', id: res.r.id, t: res.r.t, cod: res.r.cod, monto: res.r.antes - res.r.saldo, saldo: res.r.saldo, punto: pt, op: yo.nombre, detalle: res.r.detalle })}><Receipt />Ver comprobante</button>}
              {!res.ok && !res.red && <button className="btn" onClick={() => { setCod(''); setPaso(1); }}>Probar con otra manilla</button>}
              <button className={res.red ? 'btn' : 'btn primary lg'} onClick={() => { if (!res.red || window.confirm('No sabemos si el cobro anterior se registró. Si empiezas uno nuevo, el cliente podría pagar dos veces. ¿Continuar?')) reiniciar(); }}>Nuevo cobro</button>
            </>}
          </div>
        </div>
      </div>
    </>
  );
}
