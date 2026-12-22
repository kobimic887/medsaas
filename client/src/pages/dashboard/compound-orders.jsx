import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { API_CONFIG, getAuthToken } from '@/utils/constants';
import { cartAfterConfirmedOrder, orderContactLines, readShopCart, writeShopCart, shopMoney } from '@/utils/compoundShop';
import CompoundStructure from '@/components/CompoundStructure';
import { downloadCompoundCsv } from '@/utils/compoundExport';
import { collectionLabel } from '@/utils/ownedSearch';
import { canOrderAgain, orderAgain, ORDER_AGAIN_TIMEOUT_MS } from '@/utils/orderAgain';

const STATUS_LABELS = { submitted: 'Submitted · No payment taken', awaiting_payment: 'Awaiting payment', pending: 'Awaiting payment', checkout_pending: 'Awaiting payment', paid: 'Paid', payment_authorized: 'Payment authorized', canceled: 'Canceled', expired: 'Checkout expired', payment_failed: 'Payment failed', refunded: 'Refunded' };

function OrderContact({ title, contact }) {
  const lines = orderContactLines(contact);
  return <section className="min-w-0"><h3 className="font-semibold">{title}</h3>{lines.length
    ? <address className="break-words not-italic">{lines.map((line, index) => <span key={index} className="block">{line}</span>)}</address>
    : <p className="text-slate-600 dark:text-slate-300">Not recorded</p>}</section>;
}

async function canonicalSmiles(smiles) {
  const rdkit = await window.loadRDKit();
  const mol = rdkit.get_mol(smiles);
  if (!mol) throw new Error('This structure could not be read.');
  try { return mol.get_smiles(); } finally { mol.delete(); }
}

function OrderAgainResult({ result }) {
  const missed = result.notes.filter((note) => !note.added);
  const changed = result.notes.filter((note) => note.added);
  const list = (notes) => <ul className="mt-1 list-disc space-y-1 pl-5">{notes.map((note, index) => <li key={index} className="break-words"><strong>{note.label}</strong> {note.text}</li>)}</ul>;
  return <div className="space-y-3 rounded-lg border border-amber-400 p-4 text-sm">
    <p className="font-semibold">{result.addedCount ? `${result.addedCount} ${result.addedCount === 1 ? 'line' : 'lines'} added to your cart. Nothing has been ordered yet.` : 'Nothing was added to your cart.'}</p>
    {missed.length > 0 && <div><p>Not added:</p>{list(missed)}</div>}
    {changed.length > 0 && <div><p>Added, with a change:</p>{list(changed)}</div>}
    {result.addedCount > 0 && <Link to="/dashboard/review-order" className="inline-block rounded-lg bg-teal-700 px-4 py-2 font-semibold text-white">Review order</Link>}
  </div>;
}

export default function CompoundOrders() {
  const navigate = useNavigate();
  const { search } = useLocation();
  const [orders, setOrders] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [slowConfirm, setSlowConfirm] = useState(false);
  // { orderId, busy, result, error } of the latest "Order again".
  const [again, setAgain] = useState(null);
  const againController = useRef(null);
  useEffect(() => () => againController.current?.abort(), []);
  const handleOrderAgain = async (order, orderId) => {
    if (again?.busy) return;
    const controller = new AbortController();
    againController.current = controller;
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, ORDER_AGAIN_TIMEOUT_MS);
    setAgain({ orderId, busy: true });
    try {
      const result = await orderAgain({ order, storage: localStorage, canonicalize: canonicalSmiles, signal: controller.signal, buildApiUrl: API_CONFIG.buildApiUrl, authToken: getAuthToken() });
      if (result.addedCount) window.dispatchEvent(new Event('cartUpdated'));
      if (result.unchanged) navigate('/dashboard/review-order');
      else setAgain({ orderId, result });
    } catch (failure) {
      if (controller.signal.aborted && !timedOut) return;
      setAgain({ orderId, error: timedOut ? 'Checking the catalog took too long. Your cart was not changed. Try again shortly.' : failure.message });
    } finally { window.clearTimeout(timeout); }
  };
  const params = new URLSearchParams(search);
  const canceled = params.get('canceled') === 'true';
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    let attempts = 0;
    const query = new URLSearchParams(search);
    const orderId = query.get('order_id');
    const sessionId = query.get('session_id');
    // One failed request while the payment is being confirmed must not end the checks.
    const checkAgain = () => { if (attempts++ < 10) timer = window.setTimeout(load, 3000); };
    const load = async () => {
      let lookupError = '';
      let temporary = false;
      try {
        let returnedOrder;
        if (orderId) {
          temporary = true;
          // A failed lookup must not hide the order list.
          try {
            const response = await fetch(API_CONFIG.buildApiUrl(`/compound-shop/orders/${encodeURIComponent(orderId)}${sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : ''}`), { signal: controller.signal, headers: { Authorization: `Bearer ${getAuthToken()}` } });
            const body = await response.json().catch(() => ({}));
            // 4xx is an answer (unknown order, wrong session); asking again cannot help.
            temporary = response.status >= 500;
            if (!response.ok) throw new Error(body.error || 'Unable to verify your order.');
            returnedOrder = body.order || body;
            const items = readShopCart(localStorage);
            let snapshot = [];
            try { snapshot = JSON.parse(localStorage.getItem(`compoundOrderCart:${orderId}`) || '[]'); } catch { /* keep cart */ }
            const remaining = cartAfterConfirmedOrder(items, returnedOrder, Array.isArray(snapshot) ? snapshot : []);
            if (remaining.length !== items.length) {
              writeShopCart(localStorage, remaining);
              window.dispatchEvent(new Event('cartUpdated'));
            }
          } catch (lookupFailure) { if (lookupFailure.name === 'AbortError') throw lookupFailure; returnedOrder = undefined; lookupError = lookupFailure.message; }
        }
        const response = await fetch(API_CONFIG.buildApiUrl('/compound-shop/orders'), { signal: controller.signal, headers: { Authorization: `Bearer ${getAuthToken()}` } });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || 'Unable to load compound orders.');
        if (controller.signal.aborted) return;
        const loaded = Array.isArray(body.orders) ? body.orders : [];
        const returnedId = returnedOrder?.orderId || returnedOrder?.id || returnedOrder?._id;
        setOrders(returnedOrder ? [returnedOrder, ...loaded.filter((order) => (order.orderId || order.id || order._id) !== returnedId)] : loaded);
        setError(lookupError);
        const pending = sessionId && returnedOrder ? !['paid', 'payment_authorized', 'canceled', 'expired', 'payment_failed', 'refunded'].includes(returnedOrder.status) : sessionId && temporary;
        setSlowConfirm(Boolean(pending) && attempts >= 10);
        if (pending) checkAgain();
      } catch (error) {
        if (error.name === 'AbortError') return;
        setError(error.message);
        if (sessionId) checkAgain();
      }
      finally { if (!controller.signal.aborted) setLoading(false); }
    };
    load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [search, refresh]);
  return <div className="mx-auto max-w-6xl space-y-6 py-6 text-slate-900 dark:text-slate-100">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-3xl font-bold">Compound orders</h1><p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Payment and fulfillment for your Pyxis compound purchases.</p></div>
      <div className="flex gap-3"><Link to="/dashboard/simulation" className="rounded-lg border border-teal-600 px-4 py-2">Find compounds</Link><button type="button" onClick={() => { setLoading(true); setRefresh((value) => value + 1); }} className="rounded-lg bg-teal-700 px-4 py-2 text-white">Refresh orders</button></div>
    </header>
    {canceled && <p role="status" className="rounded-lg border border-amber-400 p-4">Checkout was canceled. Your cart is still saved.</p>}
    {error && <p role="alert" className="rounded-lg border border-red-400 p-4 text-red-700 dark:text-red-300">{error}</p>}
    {slowConfirm && <p role="status" className="rounded-lg border border-amber-400 p-4">Payment confirmation is taking longer than usual. Use Refresh orders to check again.</p>}
    {loading && <p role="status">Loading orders…</p>}
    {!loading && !error && !orders.length && <p className="rounded-xl border border-slate-300 p-6 dark:border-slate-700">No compound orders yet. Choose a pack in the catalog and review your cart to get started.</p>}
    {orders.map((order) => { const orderId = order.orderId || order.id || order._id; return <article key={orderId} className="space-y-4 rounded-xl border border-slate-300 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <header className="flex flex-wrap justify-between gap-3"><div className="min-w-0"><h2 className="break-all font-semibold">Order {order.orderId || order.id || order._id}</h2><p className="text-sm text-slate-500 dark:text-slate-400">{order.createdAt ? new Date(order.createdAt).toLocaleString() : ''}</p></div><strong>{STATUS_LABELS[order.status] || String(order.status || 'Awaiting payment').replaceAll('_', ' ')}</strong></header>
      <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b border-slate-200 dark:border-slate-700"><th className="py-2">Structure</th><th className="py-2">Compound</th><th>Pack</th><th>Quantity</th><th className="text-right">Total {order.currency?.toUpperCase()}</th></tr></thead><tbody>
        {(order.items || []).map((item, index) => <tr key={index} className="border-b border-slate-100 dark:border-slate-800"><td className="py-3 pr-3">{item.smiles ? <CompoundStructure smiles={item.smiles} code={item.code} /> : '—'}</td><td className="py-3">{item.code}<p className="text-xs">{item.source === 'manual' ? 'Manual entry' : item.source ? collectionLabel(item.source) : item.catalogSource}</p></td><td>{item.amountMg} mg</td><td>{item.quantity}</td><td className="text-right">{order.totalCents == null ? '—' : shopMoney(item.lineTotalCents ?? item.totalCents ?? item.unitAmountCents * item.quantity, order.currency)}</td></tr>)}
      </tbody></table></div>
      {(order.status === 'paid' || order.orderMethod === 'manual') && <div className="grid gap-4 text-sm sm:grid-cols-2"><OrderContact title="Billing address" contact={order.customer} /><OrderContact title="Shipping address" contact={order.shipping} /></div>}
      <div className="flex flex-wrap justify-between gap-3"><p>Fulfillment: {String(order.fulfillmentStatus || 'pending').replaceAll('_', ' ')}</p><strong>{order.totalCents == null ? 'Price to be confirmed' : shopMoney(order.totalCents, order.currency)}</strong></div>
      <p className="text-sm text-slate-600 dark:text-slate-300">{order.shippingNote}</p>
      <div className="flex flex-wrap items-center gap-3">
        {canOrderAgain(order) && <button type="button" disabled={Boolean(again?.busy)} aria-label={`Order again: add order ${orderId} to the cart for review`} className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" onClick={() => handleOrderAgain(order, orderId)}>Order again</button>}
        <button type="button" className="rounded-lg border border-teal-600 px-4 py-2 text-sm" onClick={() => downloadCompoundCsv(order, 'pyxis-compound-order.csv')}>Download order CSV</button>
      </div>
      {canOrderAgain(order) && <div role="status" aria-live="polite">{again?.orderId === orderId && <>
        {again.busy && <p className="text-sm">Checking current availability and prices…</p>}
        {again.result && <OrderAgainResult result={again.result} />}
        {again.error && <p className="text-sm text-red-700 dark:text-red-300">{again.error}</p>}
      </>}</div>}
      <p className="text-xs text-slate-600 dark:text-slate-300">CSV includes compound codes, pack sizes and quantities, plus structures and prices when available. Spreadsheet-sensitive fields receive a leading apostrophe; remove that guard when reading raw SMILES.</p>
      {order.status === 'payment_authorized' && <p className="text-sm">Your card has been authorized. Payment has not yet been captured.</p>}
      {order.status === 'paid' && <p className="text-sm">Payment received. Fulfillment and delivery confirmation follow separately.</p>}
    </article>; })}
  </div>;
}
