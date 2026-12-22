import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { OrderAddresses } from '@/components/OrderAddresses';
import CompoundStructure from '@/components/CompoundStructure';
import { API_CONFIG, getAuthToken } from '@/utils/constants';
import { IS_STAGING_BUILD } from '@/utils/appEnv';
import { basketSignature, isOwnedCartItem, readShopCart, shopMoney, shopUnitCents, writeShopCart } from '@/utils/compoundShop';
import { requestCompoundCheckout } from '@/utils/compoundCheckout';
import { downloadCompoundCsv } from '@/utils/compoundExport';
import { collectionLabel } from '@/utils/ownedSearch';
import { activeReviewedQuote, formatQuotedMg, shouldClearReviewedOnFailure, summarizeQuoteQuantities } from '@/utils/reviewOrderQuote';

function cartSignature(items) {
  try { return basketSignature(items); } catch { return JSON.stringify(items); }
}

export default function ReviewOrder() {
  const navigate = useNavigate();
  const [cart, setCart] = useState(() => readShopCart(localStorage));
  const [reviewed, setReviewed] = useState(null);
  const reviewedRef = useRef(null);
  const requestRef = useRef(null);
  const requestIdRef = useRef(0);
  const [busy, setBusy] = useState(false);
  // Only a submission locks the cart and addresses. A quote is replaced when the cart
  // changes, and disabling the control being used would drop keyboard focus.
  const [submitting, setSubmitting] = useState(false);
  // One message, shown once: beside the buttons when a button there caused it,
  // otherwise above the cart. The form is long, so the other place is off screen.
  const [notice, setNotice] = useState({ text: '', place: 'cart' });
  const setMessage = (text, place = 'cart') => setNotice({ text, place });
  const [addresses, setAddresses] = useState(null);
  const edited = useRef(false);
  const [prefilled, setPrefilled] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(API_CONFIG.buildApiUrl('/compound-shop/addresses'), {
      signal: controller.signal, headers: { Authorization: `Bearer ${getAuthToken()}` },
    }).then(async (response) => {
      if (!response.ok) return;
      const saved = await response.json();
      if (!controller.signal.aborted && !edited.current && (saved.billing || saved.shipping)) {
        setPrefilled(true);
        setAddresses({ billing: saved.billing || {}, shipping: saved.shipping || {} });
      }
    }).catch(() => { /* A missing profile never prevents manual entry. */ });
    return () => controller.abort();
  }, []);
  const signature = cartSignature(cart);
  const quote = activeReviewedQuote(reviewed, signature);
  const quoteSummary = summarizeQuoteQuantities(quote);

  const loadQuoteOrCheckout = async (reviewOnly = false, place = 'actions') => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    const requestId = ++requestIdRef.current;
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    if (reviewOnly) {
      reviewedRef.current = null;
      setReviewed(null);
    }
    setBusy(true);
    setSubmitting(!reviewOnly);
    setMessage('', place);
    try {
      const result = await requestCompoundCheckout({ storage: localStorage, manualAddresses: addresses ?? {}, reviewed: reviewedRef.current, reviewOnly, signal: controller.signal, buildApiUrl: API_CONFIG.buildApiUrl, authToken: getAuthToken() });
      if (requestId !== requestIdRef.current) return;
      if (result.kind === 'review' || result.kind === 'prices_changed') {
        if (!activeReviewedQuote(result.reviewed, signature)) {
          reviewedRef.current = null;
          setReviewed(null);
          setMessage(result.reviewed?.signature && result.reviewed.signature !== signature
            ? 'Your cart changed. Review the updated order before continuing.'
            : 'The quote response was incomplete. Refresh the quote to try again.', place);
          return;
        }
        reviewedRef.current = result.reviewed;
        setReviewed(result.reviewed);
        if (result.kind === 'prices_changed') setMessage('Prices changed. Review the new total, then select Submit order to accept it.', place);
      } else if (result.kind === 'expired') {
        reviewedRef.current = null;
        setReviewed(null);
        setMessage('The payment session expired. Your cart is saved. Refresh the quote before starting a new checkout.', place);
      } else if (result.kind === 'order') navigate(`/dashboard/compound-orders?order_id=${encodeURIComponent(result.orderId)}`);
      else if (result.kind === 'redirect') window.location.href = result.url;
    } catch (error) {
      if (requestId === requestIdRef.current) {
        if (shouldClearReviewedOnFailure({ reviewOnly, currentSignature: cartSignature(readShopCart(localStorage)), requestSignature: signature })) {
          reviewedRef.current = null;
          setReviewed(null);
        }
        setMessage(error.name === 'AbortError' ? 'The request timed out. Your cart is saved; please try again.' : error.message, place);
      }
    } finally {
      window.clearTimeout(timeout);
      if (requestId === requestIdRef.current) { requestRef.current = null; setBusy(false); setSubmitting(false); }
    }
  };

  useEffect(() => {
    const sync = () => {
      const next = readShopCart(localStorage);
      if (cartSignature(next) === signature) return;
      requestRef.current?.abort();
      ++requestIdRef.current;
      reviewedRef.current = null;
      setReviewed(null);
      setBusy(false);
      setSubmitting(false);
      setCart(next);
    };
    const onStorage = (event) => { if (event.key === null || event.key === (IS_STAGING_BUILD ? 'pxstg__moleculeCart' : 'moleculeCart')) sync(); };
    window.addEventListener('cartUpdated', sync);
    window.addEventListener('storage', onStorage);
    return () => { window.removeEventListener('cartUpdated', sync); window.removeEventListener('storage', onStorage); };
  }, [signature]);

  useEffect(() => {
    reviewedRef.current = null;
    setReviewed(null);
    if (cart.length && cart.every(isOwnedCartItem)) loadQuoteOrCheckout(true, 'cart');
    else { setBusy(false); setMessage(cart.length ? 'Remove unavailable legacy items before reviewing your order.' : ''); }
    return () => { requestRef.current?.abort(); ++requestIdRef.current; };
  }, [signature]);

  const updateCart = (items) => { writeShopCart(localStorage, items); window.dispatchEvent(new Event('cartUpdated')); };
  const downloadQuote = () => {
    if (!quote || cartSignature(readShopCart(localStorage)) !== reviewedRef.current?.signature) {
      reviewedRef.current = null;
      setReviewed(null);
      setMessage('Your cart changed. Refresh the quote before downloading it.');
      return;
    }
    downloadCompoundCsv(quote, 'pyxis-order-quote.csv');
  };

  return <div className="mx-auto max-w-6xl space-y-6 py-6 text-slate-900 dark:text-slate-100">
    <header className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-3xl font-bold">Review order</h1><p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Check the structures, packs, quoted quantities and server-verified prices before submitting.</p></div><Link to="/dashboard/simulation" className="rounded-lg border border-teal-600 px-4 py-2">Find compounds</Link></header>
    {notice.text && notice.place === 'cart' && <p role="alert" className="rounded-lg border border-amber-400 p-4">{notice.text}</p>}
    {busy && <p role="status">Checking your order…</p>}
    {!cart.length ? <p>Your cart is empty. Add a pack from Home to get started.</p> : <>
      <div className="space-y-3">{cart.map((item, index) => <article key={item.entryId || index} className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-300 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <div className="min-w-0 flex-1"><strong className="break-all">{item.code || item.name || 'Unavailable item'}</strong><p className="text-sm">{item.catalogSource ? `${collectionLabel(item.catalogSource)} · ` : ''}{item.amountMg || item.amount} mg per pack</p><div className="mt-2 flex items-center gap-3"><label className="text-sm">Quantity <select aria-label={`Quantity for ${item.code || item.name}${item.amountMg || item.amount ? ` (${item.amountMg || item.amount} mg)` : ''}`} value={item.quantity || 1} disabled={submitting} onChange={(event) => updateCart(readShopCart(localStorage).map((line) => line.entryId === item.entryId ? { ...line, quantity: Number(event.target.value) } : line))} className="ml-2 rounded border bg-white p-2 text-slate-900">{Array.from({ length: 10 }, (_, n) => <option key={n + 1}>{n + 1}</option>)}</select></label><button type="button" disabled={submitting} className="text-sm text-red-700 underline dark:text-red-300" onClick={() => updateCart(readShopCart(localStorage).filter((_, lineIndex) => lineIndex !== index))}>Remove</button></div></div>
      </article>)}</div>
      {quote && quoteSummary && <section aria-label="Verified order quote" className="space-y-4 rounded-xl border border-teal-500 p-4">
        <h2 className="text-xl font-semibold">Verified order quote</h2>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr><th className="p-2">Structure</th><th className="p-2">Compound</th><th className="p-2">Pack</th><th className="p-2">Quantity</th><th className="p-2">Quoted mg</th><th className="p-2">Unit price</th><th className="p-2">Line total</th></tr></thead><tbody>{quoteSummary.lines.map(({ item, key, amountMg, quantity, totalMg, madeToOrder }, index) => <tr key={key || index} className="border-t border-slate-200 dark:border-slate-700"><td className="p-2"><CompoundStructure smiles={item.smiles} code={item.code} /></td><td className="p-2"><strong>{item.code}</strong><p>{collectionLabel(item.source)}{madeToOrder ? ' · made to order' : ''}</p><details className="mt-2"><summary className="cursor-pointer">SMILES</summary><p className="max-w-sm break-all font-mono text-xs">{item.smiles}</p></details></td><td className="p-2">{item.amountMg} mg</td><td className="p-2">{item.quantity}</td><td className="p-2"><strong className="font-semibold">{formatQuotedMg(totalMg)}</strong>{totalMg !== null && <span className="block text-xs text-slate-600 dark:text-slate-300">{amountMg} mg × {quantity}</span>}</td><td className="p-2">{shopMoney(item.unitAmountCents, quote.currency)}{quote.currency === 'usd' && <span className="block text-xs">{shopMoney(shopUnitCents(item, 'eur'), 'eur')}</span>}</td><td className="p-2">{shopMoney(item.lineTotalCents ?? item.totalCents ?? item.unitAmountCents * item.quantity, quote.currency)}</td></tr>)}</tbody></table></div>
        {quoteSummary.combinedCompounds.length > 0 && <section aria-label="Combined quoted totals by compound" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-800/60">
          <h3 className="font-semibold">Combined quoted totals by compound</h3>
          <ul className="mt-2 space-y-1">{quoteSummary.combinedCompounds.map((compound) => <li key={compound.key} className="flex flex-wrap items-baseline justify-between gap-2">
            <span><strong>{compound.code}</strong><span className="text-slate-600 dark:text-slate-300">{' · '}{collectionLabel(compound.source)}{compound.needsRowId ? ` · row ${compound.rowId}` : ''}{compound.madeToOrder ? ' · made to order' : ''}</span></span>
            <span><strong>{formatQuotedMg(compound.totalMg)}</strong><span className="text-slate-600 dark:text-slate-300">{' '}({compound.lines.map((line) => `${line.amountMg} mg × ${line.quantity}`).join(' + ')}; {compound.packSizeCount} pack sizes, {compound.totalPacks} {compound.totalPacks === 1 ? 'pack' : 'packs'})</span></span>
          </li>)}</ul>
        </section>}
        <aside aria-label="Quoted quantities and stock availability" className="rounded-lg border border-slate-300 bg-slate-50 p-3 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200">
          <p className="font-semibold">{quoteSummary.inventoryNotice.title}</p>
          <p className="mt-1">{quoteSummary.inventoryNotice.body}</p>
        </aside>
        <p className="text-lg font-bold">Order total: {shopMoney(quote.totalCents, quote.currency)} {quote.currency === 'eur' ? 'EUR' : 'USD'}</p>
        <p>{quote.shippingNote || quote.config?.shippingNote || 'Shipping is included in the listed price.'}</p>

        <button type="button" disabled={busy} onClick={downloadQuote} className="rounded-lg border border-teal-600 px-4 py-2">Download quote CSV</button>
        <p className="text-xs text-slate-600 dark:text-slate-300">For approval before checkout. Offers expire 24 hours after search; prices and snapshot availability are rechecked at checkout. Spreadsheet-sensitive fields receive a leading apostrophe in the CSV; remove that guard when reading raw SMILES.</p>
      </section>}
      <form className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        if (quote && !busy) loadQuoteOrCheckout();
      }}>
        <fieldset disabled={submitting} className="min-w-0 rounded-xl border border-slate-300 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
          <legend className="px-2 font-semibold">Order addresses</legend>
          <OrderAddresses key={prefilled ? 'saved' : 'new'} value={addresses} onChange={(next) => { edited.current = true; setAddresses(next); }} />
        </fieldset>
        <p className="text-sm">Submit this order directly to Pyxis. No card is required and no payment will be taken. You can find the record under Compound orders.</p>
        {notice.text && notice.place === 'actions' && <p role="alert" className="font-medium text-red-700 dark:text-red-300">{notice.text}</p>}
        <div className="flex flex-wrap gap-3">
          <button type="button" disabled={busy || cart.some((item) => !isOwnedCartItem(item))} onClick={() => loadQuoteOrCheckout(true)} className="rounded-lg border border-teal-600 px-4 py-2">Refresh quote</button>
          <button type="submit" disabled={busy || !quote} className="rounded-lg bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-50">Submit order</button>
        </div>
      </form>
    </>}
  </div>;
}
