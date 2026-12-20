import { useEffect, useId, useRef, useState } from "react";
import { OrderAddresses } from "@/components/OrderAddresses";
import { API_CONFIG, getAuthToken } from "@/utils/constants";
import {
  formatAddressLines,
  getCustomerEditBlockReason,
  getOrderAddressBlockReason,
  isAdminAccessRevokedError,
  orderAddressesOf,
  updatePyxisAdminOrderAddresses,
  updatePyxisAdminProfile,
  validateAddressPair,
} from "@/utils/pyxisAdminApi";

// Staff-only address editing. Customer defaults and the addresses saved on one
// order are separate records: changing either never changes the other.

const FOCUS_CLASS =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500";
const SECONDARY_BUTTON = `rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 ${FOCUS_CLASS}`;
const PRIMARY_BUTTON = `rounded-lg bg-teal-700 px-4 py-1.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_CLASS}`;
const INPUT_CLASS =
  "w-full rounded-lg border border-slate-400 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 dark:border-slate-600 dark:bg-slate-800 dark:text-white";
const HINT_CLASS = "m-0 text-xs text-slate-600 dark:text-slate-300";

/** Draft, focus and save state shared by both editors. `draft` is null while closed. */
function useEditor({ onAccessRevoked, onSavingChange }) {
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null); // { message, conflict } | null
  const [notice, setNotice] = useState("");
  const formRef = useRef(null);
  const openButtonRef = useRef(null);
  const controllerRef = useRef(null);
  const isOpen = draft !== null;

  useEffect(() => () => controllerRef.current?.abort(), []);
  useEffect(() => {
    if (isOpen) formRef.current?.querySelector("input")?.focus();
  }, [isOpen]);

  const close = () => {
    setDraft(null);
    setError(null);
    window.requestAnimationFrame(() => openButtonRef.current?.focus());
  };

  const save = async (invalidMessage, send, onSuccess, successMessage) => {
    if (saving) return;
    if (invalidMessage) {
      setError({ message: invalidMessage, conflict: false });
      return;
    }
    const token = getAuthToken();
    const controller = new AbortController();
    controllerRef.current = controller;
    // Leaving the account, signing out or switching user must drop the response.
    const isStale = () => controller.signal.aborted || getAuthToken() !== token;
    setSaving(true);
    onSavingChange?.(true);
    setError(null);
    try {
      const result = await send({ token, signal: controller.signal, buildApiUrl: API_CONFIG.buildApiUrl });
      if (isStale()) return;
      close();
      setNotice(successMessage);
      onSuccess(result);
    } catch (saveError) {
      if (isStale()) return;
      if (isAdminAccessRevokedError(saveError)) {
        onAccessRevoked?.();
        return;
      }
      setError({ message: saveError?.message || "Could not save the changes.", conflict: saveError?.status === 409 });
    } finally {
      if (!controller.signal.aborted) {
        setSaving(false);
        onSavingChange?.(false);
      }
    }
  };

  return {
    draft,
    saving,
    error,
    notice,
    formRef,
    openButtonRef,
    close,
    save,
    open: (initial) => {
      setNotice("");
      setError(null);
      setDraft(initial);
    },
    update: (patch) => setDraft((current) => ({ ...current, ...patch })),
  };
}

function EditorActions({ editor, submitLabel, disabled, onReload }) {
  const { saving, error, close } = editor;
  return (
    <>
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm font-medium text-red-700 dark:text-red-300">
          <span>{error.message}</span>
          {error.conflict && (
            <button
              type="button"
              className={SECONDARY_BUTTON}
              onClick={() => {
                close();
                onReload();
              }}
            >
              Discard my edits and load latest
            </button>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={saving || disabled} className={PRIMARY_BUTTON}>
          {saving ? "Saving…" : submitLabel}
        </button>
        <button type="button" disabled={saving} onClick={close} className={SECONDARY_BUTTON}>
          Cancel
        </button>
      </div>
    </>
  );
}

function DefaultAddress({ title, contact }) {
  const lines = formatAddressLines({ ...contact, postalCode: contact?.postal_code });
  return (
    <div className="min-w-0">
      <h4 className="m-0 text-xs font-semibold text-slate-500 dark:text-slate-400">{title}</h4>
      <p className="m-0 mt-1 whitespace-pre-line break-words text-sm text-slate-800 dark:text-slate-200">
        {lines.length ? lines.join("\n") : "Not recorded"}
      </p>
    </div>
  );
}

export function PyxisAdminCustomerProfile({ account, profile, disabled = false, onSaved, onReload, onAccessRevoked }) {
  const id = useId();
  const editor = useEditor({ onAccessRevoked });
  const { draft, saving } = editor;
  const [addressFormKey, setAddressFormKey] = useState(0);
  const blockReason =
    getCustomerEditBlockReason(account) ||
    (profile && !profile.profileVersion ? "Editing customer details is not available right now." : "");

  const clearAddress = (kind) => {
    editor.update({ addresses: { ...draft.addresses, [kind]: {} } });
    // "Same as billing" is decided on mount, so remount to keep the other address.
    setAddressFormKey((value) => value + 1);
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    editor.save(
      validateAddressPair(draft.addresses, { optional: true }),
      (request) =>
        updatePyxisAdminProfile(
          account.id,
          {
            profileVersion: draft.profileVersion,
            contactName: draft.contactName,
            phone: draft.phone,
            ...draft.addresses,
          },
          request,
        ),
      onSaved,
      "Customer details saved. Existing orders were not changed.",
    );
  };

  return (
    <section
      aria-labelledby={`${id}-title`}
      data-testid="customer-profile-editor"
      className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-800 dark:bg-slate-900/50"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 id={`${id}-title`} className="m-0 text-sm font-semibold text-slate-900 dark:text-slate-100">
            Customer contact and default addresses
          </h3>
          <p id={`${id}-scope`} className={`${HINT_CLASS} mt-1`}>
            Used to prefill new orders. Saved orders keep their own addresses. Sign-in email, credits and billing
            records stay unchanged.
          </p>
        </div>
        {!draft && (
          <button
            ref={editor.openButtonRef}
            type="button"
            aria-describedby={`${id}-scope`}
            disabled={disabled || !profile || Boolean(blockReason)}
            onClick={() =>
              editor.open({
                // Kept from opening time, so a change saved elsewhere is reported, not overwritten.
                profileVersion: profile.profileVersion,
                contactName: account.fullName,
                phone: account.phone,
                addresses: profile.orderAddresses,
              })
            }
            className={SECONDARY_BUTTON}
          >
            Edit customer details
          </button>
        )}
      </div>

      {blockReason && <p className={HINT_CLASS}>{blockReason}</p>}
      <p role="status" className={editor.notice ? "m-0 text-sm font-medium text-green-800 dark:text-green-300" : "sr-only"}>
        {editor.notice}
      </p>

      {!draft && profile && (
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="min-w-0">
            <h4 className="m-0 text-xs font-semibold text-slate-500 dark:text-slate-400">Contact name</h4>
            <p className="m-0 mt-1 break-words text-sm text-slate-800 dark:text-slate-200">
              {account.fullName || "Not recorded"}
            </p>
          </div>
          <DefaultAddress title="Default billing address" contact={profile.orderAddresses.billing} />
          <DefaultAddress title="Default shipping address" contact={profile.orderAddresses.shipping} />
        </div>
      )}

      {draft && (
        <form ref={editor.formRef} onSubmit={handleSubmit} noValidate aria-labelledby={`${id}-title`} className="space-y-4">
          <fieldset disabled={saving} className="m-0 min-w-0 space-y-4 border-0 p-0">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor={`${id}-name`} className="mb-1 block text-sm font-medium">
                  Contact name (optional)
                </label>
                <input
                  id={`${id}-name`}
                  className={INPUT_CLASS}
                  value={draft.contactName}
                  maxLength={120}
                  autoComplete="off"
                  onChange={(event) => editor.update({ contactName: event.target.value })}
                />
              </div>
              <div>
                <label htmlFor={`${id}-phone`} className="mb-1 block text-sm font-medium">
                  Phone (optional)
                </label>
                <input
                  id={`${id}-phone`}
                  type="tel"
                  className={INPUT_CLASS}
                  value={draft.phone}
                  maxLength={40}
                  autoComplete="off"
                  onChange={(event) => editor.update({ phone: event.target.value })}
                />
              </div>
            </div>
            <p className={HINT_CLASS}>Either address can be left blank. A started address must be complete.</p>
            <OrderAddresses
              key={addressFormKey}
              value={draft.addresses}
              onChange={(addresses) => editor.update({ addresses })}
              required={false}
              appearance="app"
            />
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => clearAddress("billing")} className={SECONDARY_BUTTON}>
                Clear billing address
              </button>
              <button type="button" onClick={() => clearAddress("shipping")} className={SECONDARY_BUTTON}>
                Clear shipping address
              </button>
            </div>
          </fieldset>
          <EditorActions editor={editor} submitLabel="Save customer details" disabled={disabled || Boolean(blockReason)} onReload={onReload} />
        </form>
      )}
    </section>
  );
}

export function PyxisAdminOrderAddresses({
  order,
  account,
  disabled = false,
  onSavingChange,
  onSaved,
  onReload,
  onAccessRevoked,
}) {
  const id = useId();
  const editor = useEditor({ onAccessRevoked, onSavingChange });
  const { draft, saving } = editor;
  const blockReason = getOrderAddressBlockReason(order, account);

  const handleSubmit = (event) => {
    event.preventDefault();
    editor.save(
      validateAddressPair(draft.addresses),
      (request) =>
        updatePyxisAdminOrderAddresses(order.orderId, { addressVersion: draft.addressVersion, ...draft.addresses }, request),
      onSaved,
      "Order addresses saved. Customer defaults were not changed.",
    );
  };

  return (
    <div data-testid="order-address-editor" className="space-y-3">
      {!draft && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            ref={editor.openButtonRef}
            type="button"
            aria-label={`Edit addresses for order ${order.orderId}`}
            aria-describedby={`${id}-scope`}
            disabled={disabled || Boolean(blockReason)}
            onClick={() => editor.open({ addressVersion: order.addressVersion, addresses: orderAddressesOf(order) })}
            className={SECONDARY_BUTTON}
          >
            Edit addresses
          </button>
          <p id={`${id}-scope`} className={HINT_CLASS}>
            {blockReason || "Changes this order only, not the customer's defaults."}
          </p>
        </div>
      )}
      <p role="status" className={editor.notice ? "m-0 text-sm font-medium text-green-800 dark:text-green-300" : "sr-only"}>
        {editor.notice}
      </p>
      {draft && (
        <form
          ref={editor.formRef}
          onSubmit={handleSubmit}
          noValidate
          aria-label={`Addresses for order ${order.orderId}`}
          className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-800 dark:bg-slate-900/50"
        >
          <p className={HINT_CLASS}>
            Changes this order only. Customer defaults, items, price, payment and fulfillment stay unchanged.
          </p>
          <fieldset disabled={saving} className="m-0 min-w-0 border-0 p-0">
            <OrderAddresses value={draft.addresses} onChange={(addresses) => editor.update({ addresses })} />
          </fieldset>
          <EditorActions editor={editor} submitLabel="Save order addresses" disabled={disabled || Boolean(blockReason)} onReload={onReload} />
        </form>
      )}
    </div>
  );
}
