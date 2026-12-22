import { useRef, useState } from "react";
import { PlusIcon, TrashIcon } from "@heroicons/react/24/outline";
import { OrderAddresses, isOrderAddressesBlank } from "@/components/OrderAddresses";
import { API_CONFIG, getAuthToken } from "@/utils/constants";
import {
  createPyxisAdminManualOrder,
  isAdminAccessRevokedError,
  validateManualOrderLines,
} from "@/utils/pyxisAdminApi";

// Staff-only: records an unpriced, unpaid manual order for the selected account
// (status "submitted"). No price, payment, Stripe or credit field is involved.

function newLine() {
  return { id: Math.random().toString(36).slice(2), code: "", amountMg: "", quantity: "1" };
}

function newIdempotencyKey() {
  const random = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `staff-${random}`;
}

const INPUT_CLASS =
  "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100";

export function PyxisAdminManualOrder({ account, defaultAddresses = null, disabled = false, onCreated, onAccessRevoked }) {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState(() => [newLine()]);
  // null until staff edit an address, so the customer's saved defaults show through.
  const [addressDraft, setAddressDraft] = useState(null);
  const addresses = addressDraft || defaultAddresses || {};
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  // Stable across retries of one order so a lost response cannot create a duplicate.
  const keyRef = useRef(newIdempotencyKey());

  const reasonBlocked = !account.active
    ? "Enable this account before recording an order."
    : account.isPyxisAdmin || account.isDemoAccount
      ? "Orders cannot be recorded on staff or demo accounts."
      : "";

  function updateLine(id, patch) {
    setLines((current) => current.map((line) => (line.id === id ? { ...line, ...patch } : line)));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (saving) return;
    setSuccess("");
    const lineError = validateManualOrderLines(lines);
    if (lineError) {
      setError(lineError);
      return;
    }
    const token = getAuthToken();
    setSaving(true);
    setError("");
    try {
      const { order, idempotent } = await createPyxisAdminManualOrder(
        account.id,
        {
          idempotencyKey: keyRef.current,
          items: lines.map((line) => ({
            code: line.code.trim(),
            amountMg: Number(line.amountMg),
            quantity: Number(line.quantity),
          })),
          billing: addresses.billing || {},
          shipping: addresses.shipping || {},
        },
        { token, buildApiUrl: API_CONFIG.buildApiUrl },
      );
      setSuccess(
        idempotent
          ? `Order ${order.orderId} was already recorded.`
          : `Order ${order.orderId} recorded as submitted. No payment or credits were changed.`,
      );
      keyRef.current = newIdempotencyKey();
      setLines([newLine()]);
      setAddressDraft(null);
      setOpen(false);
      onCreated?.(order);
    } catch (submitError) {
      if (isAdminAccessRevokedError(submitError)) {
        onAccessRevoked?.();
        return;
      }
      // A definite rejection means nothing was stored: edited input gets a fresh key.
      // Network, timeout and 5xx failures keep the key so a retry cannot duplicate.
      const status = submitError?.status || 0;
      if (status >= 400 && status < 500 && status !== 409) keyRef.current = newIdempotencyKey();
      if (submitError?.code === "IDEMPOTENCY_CONFLICT") {
        // An earlier attempt got through although its answer was lost, and the form
        // was edited since. Say so, and let a deliberate next submit go ahead.
        keyRef.current = newIdempotencyKey();
        setError("An earlier version of this order was already recorded. Refresh this account and check its orders first. Record again only if you need a second order.");
        return;
      }
      setError(submitError?.message || "Could not record the order.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-label="Record manual order"
      className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-800 dark:bg-slate-900/50"
      data-testid="staff-manual-order"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="m-0 text-sm font-semibold text-slate-900 dark:text-slate-100">Record a manual order</h3>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
            Enter compound codes, amounts and delivery details taken outside the app. The order is saved as
            submitted without a price. No payment is taken and credits stay unchanged.
          </p>
        </div>
        <button
          type="button"
          aria-expanded={open}
          disabled={disabled || Boolean(reasonBlocked)}
          onClick={() => setOpen((value) => !value)}
          className="shrink-0 rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {open ? "Cancel" : "New manual order"}
        </button>
      </div>

      {reasonBlocked && <p className="m-0 text-xs text-slate-600 dark:text-slate-300">{reasonBlocked}</p>}
      {success && (
        <p role="status" className="m-0 text-sm font-medium text-green-800 dark:text-green-300">
          {success}
        </p>
      )}

      {open && (
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <fieldset className="m-0 space-y-2 border-0 p-0">
            <legend className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Compounds
            </legend>
            {lines.map((line, index) => (
              <div key={line.id} className="grid grid-cols-2 sm:grid-cols-[minmax(0,1fr)_6rem_5rem_auto] items-end gap-2">
                <label className="text-xs text-slate-600 dark:text-slate-300">
                  Code
                  <input
                    className={INPUT_CLASS}
                    value={line.code}
                    maxLength={64}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => updateLine(line.id, { code: event.target.value })}
                  />
                </label>
                <label className="text-xs text-slate-600 dark:text-slate-300">
                  mg
                  <input
                    className={INPUT_CLASS}
                    value={line.amountMg}
                    inputMode="decimal"
                    onChange={(event) => updateLine(line.id, { amountMg: event.target.value })}
                  />
                </label>
                <label className="text-xs text-slate-600 dark:text-slate-300">
                  Qty
                  <input
                    className={INPUT_CLASS}
                    value={line.quantity}
                    inputMode="numeric"
                    onChange={(event) => updateLine(line.id, { quantity: event.target.value })}
                  />
                </label>
                <button
                  type="button"
                  aria-label={`Remove line ${index + 1}`}
                  disabled={lines.length === 1}
                  onClick={() => setLines((current) => current.filter((entry) => entry.id !== line.id))}
                  className="grid h-8 w-8 place-items-center rounded-lg text-slate-600 hover:bg-slate-200 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <TrashIcon className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            ))}
            <button
              type="button"
              disabled={lines.length >= 25}
              onClick={() => setLines((current) => [...current, newLine()])}
              className="inline-flex items-center gap-1 text-xs font-semibold text-teal-700 hover:underline disabled:opacity-50 dark:text-teal-300"
            >
              <PlusIcon className="h-4 w-4" aria-hidden="true" /> Add line
            </button>
          </fieldset>

          <p className="m-0 text-xs text-slate-600 dark:text-slate-300">
            {isOrderAddressesBlank(defaultAddresses)
              ? "This customer has no saved address defaults. "
              : "Prefilled from this customer's saved defaults. "}
            Changes here apply to this order only.
          </p>
          {/* Remount when defaults reload: "same as billing" is decided on mount. */}
          <OrderAddresses key={JSON.stringify(defaultAddresses)} value={addresses} onChange={setAddressDraft} />

          {error && (
            <p role="alert" className="m-0 text-sm font-medium text-red-700 dark:text-red-300">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500 disabled:cursor-wait disabled:opacity-60"
          >
            {saving ? "Recording…" : "Record order"}
          </button>
        </form>
      )}
    </section>
  );
}

export default PyxisAdminManualOrder;
