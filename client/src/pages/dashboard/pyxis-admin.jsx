import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowPathIcon,
  BuildingOffice2Icon,
  CheckCircleIcon,
  CreditCardIcon,
  ExclamationTriangleIcon,
  LockClosedIcon,
  MagnifyingGlassIcon,
  ShieldCheckIcon,
  ShieldExclamationIcon,
  UserCircleIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { useAuth } from "@/context/auth";
import { usePyxisAdmin } from "@/context/pyxisAdmin";
import { API_CONFIG, getAuthToken } from "@/utils/constants";
import { collectionLabel } from "@/utils/ownedSearch";
import { canCommitPyxisAdminResponse } from "@/utils/pyxisAdminStatus";
import {
  applyAccountFilters,
  formatAddressLines,
  formatAdminMoney,
  formatPaymentStatus,
  getAccountStatusProtectionReason,
  getPyxisAdminAccount,
  getPyxisAdminAccountOrders,
  isAdminAccessRevokedError,
  isSelfAccount,
  isStaffAccount,
  listPyxisAdminAccounts,
  setPyxisAdminAccountActive,
  setPyxisAdminOrderFulfillment,
} from "@/utils/pyxisAdminApi";

const SEARCH_DEBOUNCE_MS = 250;
const DEFAULT_PAGE_SIZE = 20;

const EMPTY_PAGINATION = Object.freeze({
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE,
  total: 0,
  totalKnown: true,
  totalPages: 1,
  hasNextPage: false,
  hasPrevPage: false,
});

const PAYMENT_TONE_CLASSES = Object.freeze({
  emerald: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/50 dark:text-emerald-200",
  sky: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-500/30 dark:bg-sky-950/50 dark:text-sky-200",
  amber: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/50 dark:text-amber-200",
  rose: "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/50 dark:text-rose-200",
  violet: "border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-500/30 dark:bg-violet-950/50 dark:text-violet-200",
  slate: "border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200",
});

function formatDateTime(value) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not recorded";
  return date.toLocaleString();
}

function formatCredits(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  return Number(value).toLocaleString();
}

function formatMg(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  return `${Number(value).toLocaleString()} mg`;
}

function displayAccountName(account) {
  if (!account) return "Unknown account";
  return account.fullName || account.username || account.email || account.id;
}

function AddressBlock({ title, address }) {
  const lines = formatAddressLines(address);
  return (
    <section className="min-w-0 rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/40">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {title}
      </h4>
      {lines.length > 0 ? (
        <address className="mt-1.5 break-words text-sm not-italic leading-relaxed text-slate-800 dark:text-slate-200">
          {lines.map((line, index) => (
            <span key={index} className="block">
              {line}
            </span>
          ))}
        </address>
      ) : (
        <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">Not recorded</p>
      )}
    </section>
  );
}

function ConfirmStatusModal({ account, targetActive, saving, error, onConfirm, onCancel }) {
  const titleId = useId();
  const descriptionId = useId();
  const cancelButtonRef = useRef(null);
  const dialogRef = useRef(null);

  useEffect(() => {
    cancelButtonRef.current?.focus();
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !saving) {
        event.preventDefault();
        onCancel();
      }
      if (event.key === "Tab" && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll('button:not([disabled]), [tabindex]:not([tabindex="-1"])')
        );
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    const onPointerDown = (event) => {
      if (!saving && dialogRef.current && !dialogRef.current.contains(event.target)) {
        onCancel();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [onCancel, saving]);

  const disabling = !targetActive;

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
      >
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${
              disabling
                ? "bg-rose-100 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300"
                : "bg-teal-100 text-teal-700 dark:bg-teal-950/70 dark:text-teal-300"
            }`}
          >
            {disabling ? (
              <ExclamationTriangleIcon className="h-5 w-5" />
            ) : (
              <CheckCircleIcon className="h-5 w-5" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-lg font-semibold">
              {disabling ? "Disable customer account?" : "Enable customer account?"}
            </h2>
            <p id={descriptionId} className="mt-1.5 text-sm text-slate-600 dark:text-slate-300">
              {disabling
                ? "Disabling this account blocks sign-in and authenticated API requests until re-enabled."
                : "Enabling this account restores sign-in and authenticated API access."}
            </p>
          </div>
        </div>

        <dl className="mt-4 space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-sm dark:border-slate-800 dark:bg-slate-950/60">
          <div className="flex justify-between gap-3">
            <dt className="text-slate-500 dark:text-slate-400">Account</dt>
            <dd className="truncate font-medium text-slate-900 dark:text-slate-100">
              {account.username || displayAccountName(account)}
            </dd>
          </div>
          {account.email && (
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">Email</dt>
              <dd className="truncate text-slate-800 dark:text-slate-200">{account.email}</dd>
            </div>
          )}
          {account.organization && (
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">Organization</dt>
              <dd className="truncate text-slate-800 dark:text-slate-200">{account.organization}</dd>
            </div>
          )}
          <div className="flex justify-between gap-3">
            <dt className="text-slate-500 dark:text-slate-400">New status</dt>
            <dd className={`font-semibold ${disabling ? "text-rose-700 dark:text-rose-300" : "text-teal-700 dark:text-teal-300"}`}>
              {disabling ? "Disabled" : "Active"}
            </dd>
          </div>
        </dl>

        <p className="mt-3 rounded-lg border border-amber-200/90 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-200">
          Audited action: this status change is recorded in the Pyxis Admin audit log with your operator identity and timestamp.
        </p>

        {error && (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
          >
            {error}
          </div>
        )}

        <div className="mt-5 flex flex-wrap justify-end gap-2.5">
          <button
            ref={cancelButtonRef}
            type="button"
            disabled={saving}
            onClick={onCancel}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={onConfirm}
            className={`rounded-lg px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60 ${
              disabling
                ? "bg-rose-600 hover:bg-rose-700 focus-visible:outline-rose-500"
                : "bg-teal-700 hover:bg-teal-800 focus-visible:outline-teal-500"
            }`}
          >
            {saving
              ? disabling
                ? "Disabling account…"
                : "Enabling account…"
              : disabling
                ? "Confirm disable"
                : "Confirm enable"}
          </button>
        </div>
      </div>
    </div>
  );
}

function AdminOrderCard({ order, isSaving, error, onToggleFulfillment, onDismissError }) {
  const checkboxId = useId();
  const errorId = useId();
  const isCompleted = order.fulfillmentStatus === "completed";
  const payment = formatPaymentStatus(order.paymentStatus);
  const paymentTone = PAYMENT_TONE_CLASSES[payment.tone] || PAYMENT_TONE_CLASSES.slate;
  const currencyCode = String(order.currency || "usd").toUpperCase();

  return (
    <article
      aria-label={`Order ${order.orderId}`}
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/90"
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3 dark:border-slate-800">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="m-0 break-all font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
              {order.orderId}
            </h3>
            <span
              data-testid="order-payment-status"
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${paymentTone}`}
            >
              Payment: {payment.label}
            </span>
            <span
              data-testid="order-fulfillment-status"
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                isCompleted
                  ? "border-teal-200 bg-teal-50 text-teal-800 dark:border-teal-500/30 dark:bg-teal-950/60 dark:text-teal-200"
                  : "border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              Fulfillment: {isCompleted ? "Completed" : "Pending"}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Placed {formatDateTime(order.createdAt)}
            {order.paidAt ? ` · Paid ${formatDateTime(order.paidAt)}` : ""}
          </p>
        </div>

        <label
          htmlFor={checkboxId}
          className={`inline-flex shrink-0 select-none items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-semibold transition-colors ${
            isSaving ? "cursor-wait opacity-70" : "cursor-pointer"
          } ${
            isCompleted
              ? "border-teal-500 bg-teal-50 text-teal-900 hover:bg-teal-100 dark:border-teal-400/60 dark:bg-teal-950/70 dark:text-teal-100 dark:hover:bg-teal-950"
              : "border-slate-300 bg-white text-slate-800 hover:border-slate-400 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:border-slate-600 dark:hover:bg-slate-800"
          }`}
        >
          <input
            id={checkboxId}
            type="checkbox"
            checked={isCompleted}
            disabled={isSaving}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => onToggleFulfillment(order, event.target.checked)}
            className="h-4 w-4 rounded border-slate-400 text-teal-600 accent-teal-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
          />
          <span>{isSaving ? "Saving…" : "✓ Completed"}</span>
          <span className="sr-only"> for order {order.orderId}</span>
        </label>
      </header>

      {error && (
        <div
          id={errorId}
          role="alert"
          className="flex items-start justify-between gap-3 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
        >
          <span>{error}</span>
          <button
            type="button"
            aria-label={`Dismiss error for order ${order.orderId}`}
            onClick={() => onDismissError(order.orderId)}
            className="grid h-6 w-6 shrink-0 place-items-center rounded text-current hover:bg-rose-200/60 dark:hover:bg-rose-900/60"
          >
            <XMarkIcon className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[32rem] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <th className="py-2 pr-3 font-semibold">Compound</th>
              <th className="px-2 py-2 font-semibold">Pack</th>
              <th className="px-2 py-2 font-semibold">Qty</th>
              <th className="px-2 py-2 font-semibold">Total mg</th>
              <th className="px-2 py-2 text-right font-semibold">Unit</th>
              <th className="py-2 pl-2 text-right font-semibold">Line total</th>
            </tr>
          </thead>
          <tbody>
            {order.items.length > 0 ? (
              order.items.map((item, index) => (
                <tr
                  key={`${item.key || index}-${index}`}
                  className="border-b border-slate-100 align-top last:border-b-0 dark:border-slate-800/80"
                >
                  <td className="py-2.5 pr-3">
                    <div className="font-medium text-slate-900 dark:text-slate-100">{item.code}</div>
                    {item.source && (
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {collectionLabel(item.source)}
                      </div>
                    )}
                    {item.smiles && (
                      <details className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        <summary className="cursor-pointer select-none hover:text-slate-700 dark:hover:text-slate-200">
                          SMILES
                        </summary>
                        <code className="mt-1 block max-w-xs break-all font-mono text-[11px] text-slate-700 dark:text-slate-300">
                          {item.smiles}
                        </code>
                      </details>
                    )}
                  </td>
                  <td className="px-2 py-2.5 tabular-nums text-slate-700 dark:text-slate-300">
                    {formatMg(item.amountMg)}
                  </td>
                  <td className="px-2 py-2.5 tabular-nums text-slate-700 dark:text-slate-300">
                    {item.quantity}
                  </td>
                  <td className="px-2 py-2.5 font-medium tabular-nums text-slate-900 dark:text-slate-100">
                    {formatMg(item.totalMg)}
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-slate-600 dark:text-slate-300">
                    {formatAdminMoney(item.unitAmountCents, order.currency)}
                  </td>
                  <td className="py-2.5 pl-2 text-right font-medium tabular-nums text-slate-900 dark:text-slate-100">
                    {formatAdminMoney(item.lineTotalCents, order.currency)}
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={6} className="py-3 text-center text-sm text-slate-500 dark:text-slate-400">
                  No line items recorded on this order.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <AddressBlock title="Billing address" address={order.billing} />
        <AddressBlock title="Shipping address" address={order.shipping} />
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-sm dark:border-slate-800">
        <div className="text-xs text-slate-600 dark:text-slate-300">
          <span>
            {order.items.length} {order.items.length === 1 ? "line" : "lines"} · {order.totalPacks}{" "}
            {order.totalPacks === 1 ? "pack" : "packs"}
            {order.totalMg !== null ? ` · ${formatMg(order.totalMg)} total` : ""}
          </span>
          {order.fulfilledAt && isCompleted && (
            <span className="block text-teal-700 dark:text-teal-300">
              Marked completed {formatDateTime(order.fulfilledAt)}
              {order.fulfilledBy ? ` by ${order.fulfilledBy}` : ""}
            </span>
          )}
          {order.shippingNote && (
            <span className="block text-slate-500 dark:text-slate-400">{order.shippingNote}</span>
          )}
        </div>
        <div className="text-right">
          <span className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Order total
          </span>
          <p className="m-0 text-base font-bold tabular-nums text-slate-900 dark:text-slate-50">
            {formatAdminMoney(order.totalCents, order.currency)} {currencyCode}
          </p>
        </div>
      </footer>
    </article>
  );
}

export function PyxisAdmin() {
  const { user: authUser, isAdmin: isCompanyAdmin } = useAuth();
  const {
    status: adminStatus,
    isPyxisAdmin,
    actor: statusActor,
    error: statusError,
    accountKey,
    refreshStatus,
    markDenied,
  } = usePyxisAdmin();

  const [searchInput, setSearchInput] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all"); // 'all' | 'active' | 'disabled'
  const [typeFilter, setTypeFilter] = useState("all"); // 'all' | 'customer' | 'staff'
  const [page, setPage] = useState(1);
  const [listReloadNonce, setListReloadNonce] = useState(0);

  const [accounts, setAccounts] = useState([]);
  const [pagination, setPagination] = useState(EMPTY_PAGINATION);
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [accountsError, setAccountsError] = useState("");

  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [selectedAccount, setSelectedAccount] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailReloadNonce, setDetailReloadNonce] = useState(0);

  const [orders, setOrders] = useState([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState("");
  const [ordersFilter, setOrdersFilter] = useState("all"); // 'all' | 'pending' | 'completed'

  const [confirmState, setConfirmState] = useState(null); // { account, targetActive } | null
  const [statusToggleSaving, setStatusToggleSaving] = useState(false);
  const [statusToggleError, setStatusToggleError] = useState("");
  const [actionBanner, setActionBanner] = useState(null); // { tone: 'success' | 'error', text: string }

  const [savingOrders, setSavingOrders] = useState({});
  const [orderErrors, setOrderErrors] = useState({});
  const [fulfillmentAnnouncement, setFulfillmentAnnouncement] = useState("");

  const currentAccountKeyRef = useRef(accountKey);
  const selectedAccountIdRef = useRef(selectedAccountId);
  const accountsControllerRef = useRef(null);
  const accountsSeqRef = useRef(0);
  const detailControllerRef = useRef(null);
  const detailSeqRef = useRef(0);
  const ordersControllerRef = useRef(null);
  const ordersSeqRef = useRef(0);
  const statusToggleControllerRef = useRef(null);
  const statusToggleSeqRef = useRef(0);
  const fulfillmentControllersRef = useRef(new Map());
  const fulfillmentSeqRef = useRef(new Map());
  const statusActionButtonRef = useRef(null);

  currentAccountKeyRef.current = accountKey;
  selectedAccountIdRef.current = selectedAccountId;

  const abortAllRequests = useCallback(() => {
    accountsControllerRef.current?.abort();
    accountsControllerRef.current = null;
    accountsSeqRef.current += 1;

    detailControllerRef.current?.abort();
    detailControllerRef.current = null;
    detailSeqRef.current += 1;

    ordersControllerRef.current?.abort();
    ordersControllerRef.current = null;
    ordersSeqRef.current += 1;

    statusToggleControllerRef.current?.abort();
    statusToggleControllerRef.current = null;
    statusToggleSeqRef.current += 1;

    for (const controller of fulfillmentControllersRef.current.values()) {
      controller.abort();
    }
    fulfillmentControllersRef.current.clear();
    fulfillmentSeqRef.current.clear();
  }, []);

  // Immediately clear all in-memory customer/order data on account switch,
  // logout, or revocation of Pyxis Admin access.
  useEffect(() => {
    abortAllRequests();
    setAccounts([]);
    setPagination(EMPTY_PAGINATION);
    setAccountsLoading(false);
    setAccountsError("");
    setSelectedAccountId("");
    setSelectedAccount(null);
    setDetailLoading(false);
    setDetailError("");
    setOrders([]);
    setOrdersLoading(false);
    setOrdersError("");
    setOrdersFilter("all");
    setConfirmState(null);
    setStatusToggleSaving(false);
    setStatusToggleError("");
    setActionBanner(null);
    setSavingOrders({});
    setOrderErrors({});
    setFulfillmentAnnouncement("");
    setSearchInput("");
    setAppliedQuery("");
    setStatusFilter("all");
    setTypeFilter("all");
    setPage(1);
    return abortAllRequests;
  }, [accountKey, isPyxisAdmin, abortAllRequests]);

  // Debounce search text into appliedQuery and reset to page 1.
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === appliedQuery) return undefined;
    const timer = window.setTimeout(() => {
      setAppliedQuery(trimmed);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput, appliedQuery]);

  // Load paginated accounts ONLY after server-verified Pyxis Admin status.
  useEffect(() => {
    if (adminStatus !== "authorized" || !isPyxisAdmin) return undefined;
    const token = getAuthToken();
    const requestAccountKey = currentAccountKeyRef.current;
    if (!token || !requestAccountKey) return undefined;

    accountsControllerRef.current?.abort();
    const controller = new AbortController();
    accountsControllerRef.current = controller;
    const requestSeq = ++accountsSeqRef.current;

    setAccountsLoading(true);
    setAccountsError("");

    listPyxisAdminAccounts({
      q: appliedQuery,
      page,
      status: statusFilter === "all" ? "" : statusFilter,
      token,
      signal: controller.signal,
      buildApiUrl: API_CONFIG.buildApiUrl,
    })
      .then((result) => {
        if (
          !canCommitPyxisAdminResponse({
            requestSeq,
            currentSeq: accountsSeqRef.current,
            requestAccountKey,
            currentAccountKey: currentAccountKeyRef.current,
            requestToken: token,
            currentToken: getAuthToken(),
            aborted: controller.signal.aborted,
          })
        ) {
          return;
        }
        setAccounts(result.accounts);
        setPagination(result.pagination);
        setAccountsLoading(false);
      })
      .catch((error) => {
        if (error?.name === "AbortError") return;
        if (
          !canCommitPyxisAdminResponse({
            requestSeq,
            currentSeq: accountsSeqRef.current,
            requestAccountKey,
            currentAccountKey: currentAccountKeyRef.current,
            requestToken: token,
            currentToken: getAuthToken(),
            aborted: controller.signal.aborted,
          })
        ) {
          return;
        }
        if (isAdminAccessRevokedError(error)) {
          markDenied();
          return;
        }
        setAccountsError(error?.message || "Unable to load accounts.");
        setAccountsLoading(false);
      });

    return () => {
      controller.abort();
      if (accountsControllerRef.current === controller) {
        accountsControllerRef.current = null;
      }
    };
  }, [adminStatus, isPyxisAdmin, appliedQuery, page, statusFilter, listReloadNonce, markDenied]);

  // Load selected account details and orders independently in parallel.
  useEffect(() => {
    if (adminStatus !== "authorized" || !isPyxisAdmin || !selectedAccountId) return undefined;
    const token = getAuthToken();
    const requestAccountKey = currentAccountKeyRef.current;
    if (!token || !requestAccountKey) return undefined;

    detailControllerRef.current?.abort();
    ordersControllerRef.current?.abort();
    for (const controller of fulfillmentControllersRef.current.values()) {
      controller.abort();
    }
    fulfillmentControllersRef.current.clear();

    const detailController = new AbortController();
    const ordersController = new AbortController();
    detailControllerRef.current = detailController;
    ordersControllerRef.current = ordersController;
    const detailSeq = ++detailSeqRef.current;
    const ordersSeq = ++ordersSeqRef.current;
    const targetId = selectedAccountId;

    setDetailLoading(true);
    setDetailError("");
    setOrdersLoading(true);
    setOrdersError("");
    setOrders([]);
    setOrderErrors({});
    setSavingOrders({});
    setConfirmState(null);
    setStatusToggleError("");

    getPyxisAdminAccount(targetId, {
      token,
      signal: detailController.signal,
      buildApiUrl: API_CONFIG.buildApiUrl,
    })
      .then(({ account }) => {
        if (
          selectedAccountIdRef.current !== targetId
          || !canCommitPyxisAdminResponse({
            requestSeq: detailSeq,
            currentSeq: detailSeqRef.current,
            requestAccountKey,
            currentAccountKey: currentAccountKeyRef.current,
            requestToken: token,
            currentToken: getAuthToken(),
            aborted: detailController.signal.aborted,
          })
        ) {
          return;
        }
        setSelectedAccount(account);
        setAccounts((previous) =>
          previous.map((item) => (item.id === account.id ? { ...item, ...account } : item))
        );
        setDetailLoading(false);
      })
      .catch((error) => {
        if (error?.name === "AbortError") return;
        if (
          selectedAccountIdRef.current !== targetId
          || !canCommitPyxisAdminResponse({
            requestSeq: detailSeq,
            currentSeq: detailSeqRef.current,
            requestAccountKey,
            currentAccountKey: currentAccountKeyRef.current,
            requestToken: token,
            currentToken: getAuthToken(),
            aborted: detailController.signal.aborted,
          })
        ) {
          return;
        }
        if (isAdminAccessRevokedError(error)) {
          markDenied();
          return;
        }
        setDetailError(error?.message || "Unable to load account details.");
        setDetailLoading(false);
      });

    getPyxisAdminAccountOrders(targetId, {
      token,
      signal: ordersController.signal,
      buildApiUrl: API_CONFIG.buildApiUrl,
    })
      .then(({ orders: loadedOrders }) => {
        if (
          selectedAccountIdRef.current !== targetId
          || !canCommitPyxisAdminResponse({
            requestSeq: ordersSeq,
            currentSeq: ordersSeqRef.current,
            requestAccountKey,
            currentAccountKey: currentAccountKeyRef.current,
            requestToken: token,
            currentToken: getAuthToken(),
            aborted: ordersController.signal.aborted,
          })
        ) {
          return;
        }
        setOrders(loadedOrders);
        setOrdersLoading(false);
      })
      .catch((error) => {
        if (error?.name === "AbortError") return;
        if (
          selectedAccountIdRef.current !== targetId
          || !canCommitPyxisAdminResponse({
            requestSeq: ordersSeq,
            currentSeq: ordersSeqRef.current,
            requestAccountKey,
            currentAccountKey: currentAccountKeyRef.current,
            requestToken: token,
            currentToken: getAuthToken(),
            aborted: ordersController.signal.aborted,
          })
        ) {
          return;
        }
        if (isAdminAccessRevokedError(error)) {
          markDenied();
          return;
        }
        setOrdersError(error?.message || "Unable to load orders for this account.");
        setOrdersLoading(false);
      });

    return () => {
      detailController.abort();
      ordersController.abort();
    };
  }, [adminStatus, isPyxisAdmin, selectedAccountId, detailReloadNonce, markDenied]);

  const visibleAccounts = useMemo(
    () => applyAccountFilters(accounts, { statusFilter, typeFilter }),
    [accounts, statusFilter, typeFilter]
  );

  const selectedSummary = useMemo(
    () => accounts.find((item) => item.id === selectedAccountId) || null,
    [accounts, selectedAccountId]
  );

  const activeAccount = selectedAccount && selectedAccount.id === selectedAccountId
    ? selectedAccount
    : selectedSummary;

  const statusProtectionReason = useMemo(
    () => (activeAccount ? getAccountStatusProtectionReason(activeAccount, authUser, statusActor) : null),
    [activeAccount, authUser, statusActor]
  );

  const orderCounts = useMemo(() => {
    let completed = 0;
    let pending = 0;
    for (const order of orders) {
      if (order.fulfillmentStatus === "completed") completed += 1;
      else pending += 1;
    }
    return { total: orders.length, completed, pending };
  }, [orders]);

  const filteredOrders = useMemo(() => {
    if (ordersFilter === "completed") {
      return orders.filter((order) => order.fulfillmentStatus === "completed");
    }
    if (ordersFilter === "pending") {
      return orders.filter((order) => order.fulfillmentStatus !== "completed");
    }
    return orders;
  }, [orders, ordersFilter]);

  const handleSelectAccount = (account) => {
    if (!account?.id) return;
    setActionBanner(null);
    setOrdersFilter("all");
    if (account.id === selectedAccountId) {
      setDetailReloadNonce((value) => value + 1);
      return;
    }
    setSelectedAccountId(account.id);
    setSelectedAccount(account);
  };

  const handleOpenStatusConfirmation = () => {
    if (!activeAccount || statusProtectionReason) return;
    setStatusToggleError("");
    setConfirmState({
      account: activeAccount,
      targetActive: !activeAccount.active,
    });
  };

  const handleCloseStatusConfirmation = useCallback(() => {
    if (statusToggleSaving) return;
    setConfirmState(null);
    setStatusToggleError("");
    window.requestAnimationFrame(() => {
      statusActionButtonRef.current?.focus();
    });
  }, [statusToggleSaving]);

  const handleConfirmAccountStatus = async () => {
    if (!confirmState?.account || statusToggleSaving) return;
    const { account, targetActive } = confirmState;
    const protection = getAccountStatusProtectionReason(account, authUser, statusActor);
    if (protection) {
      setStatusToggleError(protection);
      return;
    }

    const token = getAuthToken();
    const requestAccountKey = currentAccountKeyRef.current;
    if (!token || !requestAccountKey) return;

    statusToggleControllerRef.current?.abort();
    const controller = new AbortController();
    statusToggleControllerRef.current = controller;
    const requestSeq = ++statusToggleSeqRef.current;

    setStatusToggleSaving(true);
    setStatusToggleError("");
    setActionBanner(null);

    try {
      const { account: updated, audit } = await setPyxisAdminAccountActive(account.id, targetActive, {
        existingAccount: account,
        token,
        signal: controller.signal,
        buildApiUrl: API_CONFIG.buildApiUrl,
      });

      if (
        !canCommitPyxisAdminResponse({
          requestSeq,
          currentSeq: statusToggleSeqRef.current,
          requestAccountKey,
          currentAccountKey: currentAccountKeyRef.current,
          requestToken: token,
          currentToken: getAuthToken(),
          aborted: controller.signal.aborted,
        })
      ) {
        return;
      }

      setAccounts((previous) =>
        previous.map((item) => (item.id === updated.id ? { ...item, ...updated } : item))
      );
      if (selectedAccountIdRef.current === updated.id) {
        setSelectedAccount(updated);
      }
      setConfirmState(null);
      const auditSuffix = audit?.id ? ` (Audit #${audit.id})` : "";
      setActionBanner({
        tone: "success",
        text: `Account ${updated.username || displayAccountName(updated)} ${updated.active ? "enabled" : "disabled"}. Audited change recorded${auditSuffix}.`,
      });
      window.requestAnimationFrame(() => {
        statusActionButtonRef.current?.focus();
      });
    } catch (error) {
      if (error?.name === "AbortError") return;
      if (
        !canCommitPyxisAdminResponse({
          requestSeq,
          currentSeq: statusToggleSeqRef.current,
          requestAccountKey,
          currentAccountKey: currentAccountKeyRef.current,
          requestToken: token,
          currentToken: getAuthToken(),
          aborted: controller.signal.aborted,
        })
      ) {
        return;
      }
      if (isAdminAccessRevokedError(error, { allowTargetProtection: true })) {
        markDenied();
        return;
      }
      setStatusToggleError(error?.message || "Could not update account status.");
    } finally {
      if (statusToggleSeqRef.current === requestSeq) {
        statusToggleControllerRef.current = null;
        setStatusToggleSaving(false);
      }
    }
  };

  const handleToggleFulfillment = async (order, nextCompleted) => {
    const orderId = order?.orderId;
    if (!orderId || savingOrders[orderId]) return;

    const nextStatus = nextCompleted ? "completed" : "pending";
    const token = getAuthToken();
    const requestAccountKey = currentAccountKeyRef.current;
    const targetAccountId = selectedAccountIdRef.current;
    if (!token || !requestAccountKey || !targetAccountId) return;

    fulfillmentControllersRef.current.get(orderId)?.abort();
    const controller = new AbortController();
    fulfillmentControllersRef.current.set(orderId, controller);
    const requestSeq = (fulfillmentSeqRef.current.get(orderId) || 0) + 1;
    fulfillmentSeqRef.current.set(orderId, requestSeq);

    setSavingOrders((previous) => ({ ...previous, [orderId]: true }));
    setOrderErrors((previous) => {
      if (!previous[orderId]) return previous;
      const next = { ...previous };
      delete next[orderId];
      return next;
    });

    try {
      const { order: updatedOrder } = await setPyxisAdminOrderFulfillment(orderId, nextStatus, {
        existingOrder: order,
        token,
        signal: controller.signal,
        buildApiUrl: API_CONFIG.buildApiUrl,
      });

      if (
        selectedAccountIdRef.current !== targetAccountId
        || !canCommitPyxisAdminResponse({
          requestSeq,
          currentSeq: fulfillmentSeqRef.current.get(orderId),
          requestAccountKey,
          currentAccountKey: currentAccountKeyRef.current,
          requestToken: token,
          currentToken: getAuthToken(),
          aborted: controller.signal.aborted,
        })
      ) {
        return;
      }

      setOrders((previous) =>
        previous.map((item) => (item.orderId === orderId ? updatedOrder : item))
      );
      setFulfillmentAnnouncement(
        `Order ${orderId} marked ${updatedOrder.fulfillmentStatus === "completed" ? "completed" : "pending"}.`
      );
    } catch (error) {
      if (error?.name === "AbortError") return;
      if (
        selectedAccountIdRef.current !== targetAccountId
        || !canCommitPyxisAdminResponse({
          requestSeq,
          currentSeq: fulfillmentSeqRef.current.get(orderId),
          requestAccountKey,
          currentAccountKey: currentAccountKeyRef.current,
          requestToken: token,
          currentToken: getAuthToken(),
          aborted: controller.signal.aborted,
        })
      ) {
        return;
      }
      if (isAdminAccessRevokedError(error, { allowTargetProtection: true })) {
        markDenied();
        return;
      }
      setOrderErrors((previous) => ({
        ...previous,
        [orderId]: error?.message || "Could not update order fulfillment status.",
      }));
    } finally {
      if (fulfillmentSeqRef.current.get(orderId) === requestSeq) {
        fulfillmentControllersRef.current.delete(orderId);
        setSavingOrders((previous) => {
          if (!previous[orderId]) return previous;
          const next = { ...previous };
          delete next[orderId];
          return next;
        });
      }
    }
  };

  const handleDismissOrderError = useCallback((orderId) => {
    setOrderErrors((previous) => {
      if (!previous[orderId]) return previous;
      const next = { ...previous };
      delete next[orderId];
      return next;
    });
  }, []);

  const handleSearchSubmit = (event) => {
    event.preventDefault();
    const trimmed = searchInput.trim();
    setAppliedQuery(trimmed);
    setPage(1);
    if (trimmed === appliedQuery && page === 1) {
      setListReloadNonce((value) => value + 1);
    }
  };

  const handleResetFilters = () => {
    setSearchInput("");
    setAppliedQuery("");
    setStatusFilter("all");
    setTypeFilter("all");
    setPage(1);
  };

  // --- Gate 1: Status verification in flight ---
  if (adminStatus === "idle" || adminStatus === "loading") {
    return (
      <div className="mx-auto max-w-2xl py-12">
        <section
          role="status"
          aria-live="polite"
          className="flex items-center gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900"
        >
          <span
            aria-hidden="true"
            className="h-6 w-6 shrink-0 animate-spin rounded-full border-2 border-brand-500 border-t-transparent"
          />
          <div>
            <h1 className="m-0 text-lg font-semibold text-slate-900 dark:text-slate-100">
              Checking Pyxis Admin access…
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              Verifying operator permissions for the active session.
            </p>
          </div>
        </section>
      </div>
    );
  }

  // --- Gate 2: Direct route denial or verification failure ---
  if (adminStatus !== "authorized" || !isPyxisAdmin) {
    const isError = adminStatus === "error";
    const companyAdminAllowed = isCompanyAdmin();
    return (
      <div className="mx-auto max-w-2xl py-12">
        <section
          role={isError ? "alert" : "region"}
          aria-labelledby="pyxis-admin-denied-heading"
          className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-start gap-4">
            <span
              aria-hidden="true"
              className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl ${
                isError
                  ? "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-200"
                  : "bg-rose-100 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300"
              }`}
            >
              <ShieldExclamationIcon className="h-6 w-6" />
            </span>
            <div className="min-w-0 flex-1">
              <h1
                id="pyxis-admin-denied-heading"
                className="m-0 text-xl font-bold text-slate-900 dark:text-slate-50"
              >
                {isError ? "Unable to verify Pyxis Admin access" : "Pyxis Admin access required"}
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                {isError
                  ? statusError || "The server did not confirm Pyxis Admin access for this session."
                  : "This screen is restricted to authorized Pyxis Admin operators. It is separate from company admin settings."}
              </p>
              {!isError && companyAdminAllowed && (
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                  Your account has legacy Company Admin access, which manages company settings only and does not grant Pyxis Admin access.
                </p>
              )}
              <div className="mt-5 flex flex-wrap gap-3">
                <Link
                  to="/dashboard/simulation"
                  className="inline-flex items-center rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white no-underline transition-colors hover:bg-brand-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
                >
                  Return to Home
                </Link>
                {!isError && companyAdminAllowed && (
                  <Link
                    to="/dashboard/company-admin"
                    className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 no-underline transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                  >
                    Open Company Admin
                  </Link>
                )}
                {isError && (
                  <button
                    type="button"
                    onClick={refreshStatus}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                  >
                    <ArrowPathIcon className="h-4 w-4" aria-hidden="true" />
                    Retry verification
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>
    );
  }

  const startIndex = pagination.total === 0 ? 0 : (pagination.page - 1) * pagination.pageSize + 1;
  const endIndex = pagination.total === 0
    ? 0
    : pagination.totalKnown
      ? Math.min(pagination.total, startIndex + Math.max(accounts.length - 1, 0))
      : startIndex + Math.max(accounts.length - 1, 0);

  return (
    <div className="mx-auto max-w-7xl space-y-6 py-4 text-slate-900 dark:text-slate-100">
      {/* Live region for screen-reader fulfillment announcements */}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {fulfillmentAnnouncement}
      </div>

      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-xs font-semibold text-teal-800 dark:border-teal-500/30 dark:bg-teal-950/60 dark:text-teal-200">
            <ShieldCheckIcon className="h-3.5 w-3.5" aria-hidden="true" />
            Platform Operations · Distinct from Company Admin
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl dark:text-slate-50">
            Pyxis Admin
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600 dark:text-slate-300">
            Review customer accounts, business profiles, and credit balances, perform audited enable/disable updates, and track compound order fulfillment.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {(statusActor?.username || authUser?.username) && (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300">
              <UserCircleIcon className="h-4 w-4 text-slate-500 dark:text-slate-400" aria-hidden="true" />
              Operator: {statusActor?.username || authUser?.username}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setListReloadNonce((value) => value + 1);
              if (selectedAccountId) setDetailReloadNonce((value) => value + 1);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
          >
            <ArrowPathIcon className="h-4 w-4" aria-hidden="true" />
            Refresh
          </button>
        </div>
      </header>

      {/* Master-detail responsive workspace */}
      <div className="grid gap-6 lg:grid-cols-[minmax(320px,400px)_1fr] lg:items-start">
        {/* Accounts directory panel */}
        <section
          aria-label="Customer accounts"
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900"
        >
          <search>
            <form onSubmit={handleSearchSubmit} className="space-y-3">
            <div>
              <label
                htmlFor="pyxis-admin-account-search"
                className="block text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300"
              >
                Search accounts
              </label>
              <div className="mt-1.5 flex gap-2">
                <div className="relative min-w-0 flex-1">
                  <MagnifyingGlassIcon
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  />
                  <input
                    id="pyxis-admin-account-search"
                    type="search"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    placeholder="Name, email, organization, ID…"
                    className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-8 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                  />
                  {searchInput && (
                    <button
                      type="button"
                      aria-label="Clear account search"
                      onClick={() => {
                        setSearchInput("");
                        setAppliedQuery("");
                        setPage(1);
                      }}
                      className="absolute right-2 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    >
                      <XMarkIcon className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
                <button
                  type="submit"
                  className="shrink-0 rounded-lg bg-brand-600 px-3.5 py-2 text-sm font-semibold text-white transition-colors hover:bg-brand-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
                >
                  Search
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-950">
                {[
                  { key: "all", label: "All" },
                  { key: "active", label: "Active" },
                  { key: "disabled", label: "Disabled" },
                ].map((option) => (
                  <button
                    key={option.key}
                    type="button"
                    aria-pressed={statusFilter === option.key}
                    onClick={() => {
                      setStatusFilter(option.key);
                      setPage(1);
                    }}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${
                      statusFilter === option.key
                        ? "bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <label
                  htmlFor="pyxis-admin-type-filter"
                  className="text-xs font-medium text-slate-500 dark:text-slate-400"
                >
                  Type
                </label>
                <select
                  id="pyxis-admin-type-filter"
                  value={typeFilter}
                  onChange={(event) => setTypeFilter(event.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="all">All accounts</option>
                  <option value="customer">Customers</option>
                  <option value="staff">Staff &amp; admin</option>
                </select>
              </div>
            </div>
            </form>
          </search>

          <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <span role="status" aria-live="polite">
              {accountsLoading
                ? "Loading accounts…"
                : pagination.totalKnown
                  ? pagination.total === 0
                    ? "0 accounts found"
                    : `Showing ${startIndex}–${endIndex} of ${pagination.total.toLocaleString()} accounts`
                  : `${visibleAccounts.length} accounts on page ${pagination.page}`}
            </span>
            {(appliedQuery || statusFilter !== "all" || typeFilter !== "all") && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="font-semibold text-brand-700 hover:underline dark:text-brand-300"
              >
                Reset filters
              </button>
            )}
          </div>

          {accountsError && (
            <div
              role="alert"
              className="space-y-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
            >
              <p className="m-0">{accountsError}</p>
              <button
                type="button"
                onClick={() => setListReloadNonce((value) => value + 1)}
                className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-50 dark:border-rose-500/40 dark:bg-slate-900 dark:text-rose-200"
              >
                Retry
              </button>
            </div>
          )}

          {!accountsLoading && !accountsError && visibleAccounts.length === 0 && (
            <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
              No accounts match the current search or filter.
            </div>
          )}

          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {visibleAccounts.map((account) => {
              const isSelected = account.id === selectedAccountId;
              const selfFlag = isSelfAccount(account, authUser, statusActor);
              const staffFlag = isStaffAccount(account);
              return (
                <li key={account.id}>
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => handleSelectAccount(account)}
                    className={`w-full rounded-xl border p-3 text-left transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 ${
                      isSelected
                        ? "border-brand-500 bg-brand-50/70 shadow-sm dark:border-brand-400 dark:bg-slate-800/90"
                        : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/80 dark:border-slate-800 dark:bg-slate-950/40 dark:hover:border-slate-700 dark:hover:bg-slate-800/50"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="m-0 truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {displayAccountName(account)}
                        </p>
                        {account.username && account.fullName && account.fullName !== account.username && (
                          <p className="m-0 truncate text-xs text-slate-500 dark:text-slate-400">
                            @{account.username}
                          </p>
                        )}
                      </div>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                          account.active
                            ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-200"
                            : "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/60 dark:text-rose-200"
                        }`}
                      >
                        {account.active ? "Active" : "Disabled"}
                      </span>
                    </div>

                    {account.email && (
                      <p className="mt-1 truncate text-xs text-slate-600 dark:text-slate-300">
                        {account.email}
                      </p>
                    )}

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="truncate">
                        {account.organization || "No organization listed"}
                      </span>
                      <span className="shrink-0 font-medium tabular-nums text-slate-700 dark:text-slate-200">
                        {formatCredits(account.credits)} credits
                      </span>
                    </div>

                    {(selfFlag || staffFlag || (account.role && account.role !== "member") || account.orderCount !== null) && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {selfFlag && (
                          <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800 dark:bg-sky-950/70 dark:text-sky-200">
                            You
                          </span>
                        )}
                        {staffFlag && (
                          <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-semibold text-violet-800 dark:bg-violet-950/70 dark:text-violet-200">
                            {account.isPyxisAdmin ? "Pyxis Admin" : "Staff"}
                          </span>
                        )}
                        {!staffFlag && account.role && account.role !== "member" && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            Legacy {account.role}
                          </span>
                        )}
                        {account.orderCount !== null && (
                          <span className="ml-auto text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                            {account.orderCount} {account.orderCount === 1 ? "order" : "orders"}
                          </span>
                        )}
                      </div>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>

          {/* Pagination */}
          <nav
            aria-label="Accounts pagination"
            className="flex items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800"
          >
            <button
              type="button"
              disabled={accountsLoading || !pagination.hasPrevPage}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              Previous
            </button>
            <span className="text-xs font-medium tabular-nums text-slate-600 dark:text-slate-300">
              Page {pagination.page}
              {pagination.totalKnown ? ` of ${pagination.totalPages}` : ""}
            </span>
            <button
              type="button"
              disabled={accountsLoading || !pagination.hasNextPage}
              onClick={() => setPage((current) => current + 1)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              Next
            </button>
          </nav>
        </section>

        {/* Selected account detail & orders workspace */}
        <section aria-label="Account details and orders" className="min-w-0 space-y-6">
          {!selectedAccountId || !activeAccount ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
              <UserCircleIcon
                aria-hidden="true"
                className="mx-auto h-10 w-10 text-slate-400 dark:text-slate-500"
              />
              <h2 className="mt-3 text-lg font-semibold text-slate-900 dark:text-slate-100">
                Select an account to inspect
              </h2>
              <p className="mx-auto mt-1 max-w-md text-sm text-slate-600 dark:text-slate-300">
                Choose a user from the directory to review contact details, organization profile, credit balance, audited account status controls, and compound order fulfillment.
              </p>
            </div>
          ) : (
            <>
              {/* Account details & audited status card */}
              <article className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4 dark:border-slate-800">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="m-0 text-xl font-bold text-slate-900 dark:text-slate-50">
                        {displayAccountName(activeAccount)}
                      </h2>
                      <span
                        data-testid="detail-account-status"
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                          activeAccount.active
                            ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-200"
                            : "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/60 dark:text-rose-200"
                        }`}
                      >
                        {activeAccount.active ? "Active" : "Disabled"}
                      </span>
                      {isSelfAccount(activeAccount, authUser, statusActor) && (
                        <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-semibold text-sky-800 dark:bg-sky-950/70 dark:text-sky-200">
                          Your account
                        </span>
                      )}
                      {isStaffAccount(activeAccount) && (
                        <span className="rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-semibold text-violet-800 dark:bg-violet-950/70 dark:text-violet-200">
                          {activeAccount.isPyxisAdmin ? "Pyxis Admin" : "Staff"}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 font-mono text-xs text-slate-500 dark:text-slate-400">
                      ID: {activeAccount.id}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setDetailReloadNonce((value) => value + 1)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    <ArrowPathIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    Reload account
                  </button>
                </header>

                {detailLoading && (
                  <p role="status" className="text-sm text-slate-600 dark:text-slate-300">
                    Loading full account profile…
                  </p>
                )}

                {detailError && (
                  <div
                    role="alert"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
                  >
                    <span>{detailError}</span>
                    <button
                      type="button"
                      onClick={() => setDetailReloadNonce((value) => value + 1)}
                      className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-semibold text-rose-800 dark:border-rose-500/40 dark:bg-slate-900 dark:text-rose-200"
                    >
                      Retry
                    </button>
                  </div>
                )}

                {actionBanner && (
                  <div
                    role={actionBanner.tone === "error" ? "alert" : "status"}
                    className={`flex items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-sm ${
                      actionBanner.tone === "error"
                        ? "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
                        : "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-950/50 dark:text-emerald-200"
                    }`}
                  >
                    <span>{actionBanner.text}</span>
                    <button
                      type="button"
                      aria-label="Dismiss status notification"
                      onClick={() => setActionBanner(null)}
                      className="grid h-6 w-6 shrink-0 place-items-center rounded hover:bg-black/5 dark:hover:bg-white/10"
                    >
                      <XMarkIcon className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                )}

                {/* Contact, Organization & Credits cards */}
                <div className="grid gap-4 md:grid-cols-3">
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      <UserCircleIcon className="h-4 w-4" aria-hidden="true" />
                      Contact
                    </div>
                    <dl className="mt-3 space-y-2 text-sm">
                      <div>
                        <dt className="text-xs text-slate-500 dark:text-slate-400">Username</dt>
                        <dd className="m-0 break-all font-medium text-slate-900 dark:text-slate-100">
                          {activeAccount.username || "Not recorded"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-500 dark:text-slate-400">Email</dt>
                        <dd className="m-0 break-all text-slate-800 dark:text-slate-200">
                          {activeAccount.email || "Not recorded"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-500 dark:text-slate-400">Phone</dt>
                        <dd className="m-0 text-slate-800 dark:text-slate-200">
                          {activeAccount.phone || "Not recorded"}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      <BuildingOffice2Icon className="h-4 w-4" aria-hidden="true" />
                      Business profile
                    </div>
                    <dl className="mt-3 space-y-2 text-sm">
                      <div>
                        <dt className="text-xs text-slate-500 dark:text-slate-400">Organization</dt>
                        <dd className="m-0 break-words font-medium text-slate-900 dark:text-slate-100">
                          {activeAccount.organization || "Not recorded"}
                        </dd>
                      </div>
                      {activeAccount.companyId && (
                        <div>
                          <dt className="text-xs text-slate-500 dark:text-slate-400">Company ID</dt>
                          <dd className="m-0 break-all font-mono text-xs text-slate-700 dark:text-slate-300">
                            {activeAccount.companyId}
                          </dd>
                        </div>
                      )}
                      {activeAccount.role && (
                        <div>
                          <dt className="text-xs text-slate-500 dark:text-slate-400">Legacy role</dt>
                          <dd className="m-0 capitalize text-slate-800 dark:text-slate-200">
                            {activeAccount.role.replaceAll("_", " ")}
                          </dd>
                        </div>
                      )}
                    </dl>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      <CreditCardIcon className="h-4 w-4" aria-hidden="true" />
                      Credits &amp; activity
                    </div>
                    <dl className="mt-3 space-y-2 text-sm">
                      <div>
                        <dt className="text-xs text-slate-500 dark:text-slate-400">Simulation credits</dt>
                        <dd className="m-0 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-50">
                          {formatCredits(activeAccount.credits)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-500 dark:text-slate-400">Created</dt>
                        <dd className="m-0 text-xs text-slate-700 dark:text-slate-300">
                          {formatDateTime(activeAccount.createdAt)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-500 dark:text-slate-400">Last active</dt>
                        <dd className="m-0 text-xs text-slate-700 dark:text-slate-300">
                          {formatDateTime(activeAccount.lastLoginAt || activeAccount.updatedAt)}
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>

                {activeAccount.contactAddress && (
                  <AddressBlock title="Profile address" address={activeAccount.contactAddress} />
                )}

                {/* Audited Enable / Disable control */}
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-800 dark:bg-slate-950/50">
                  <div className="min-w-0 flex-1">
                    <h3 className="m-0 text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Account access (audited)
                    </h3>
                    {statusProtectionReason ? (
                      <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                        <LockClosedIcon className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                        <span>{statusProtectionReason}</span>
                      </p>
                    ) : (
                      <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                        {activeAccount.active
                          ? "Disable this login if the account must be suspended. Requires confirmation and writes an audit log entry."
                          : "This login is currently disabled. Re-enable to restore access; confirmation is logged."}
                      </p>
                    )}
                    {!activeAccount.active && (activeAccount.disabledAt || activeAccount.disabledBy) && (
                      <p className="mt-1 text-xs text-rose-700 dark:text-rose-300">
                        Disabled {activeAccount.disabledAt ? formatDateTime(activeAccount.disabledAt) : ""}
                        {activeAccount.disabledBy ? ` by ${activeAccount.disabledBy}` : ""}
                      </p>
                    )}
                  </div>

                  <button
                    ref={statusActionButtonRef}
                    type="button"
                    disabled={Boolean(statusProtectionReason) || detailLoading || statusToggleSaving}
                    onClick={handleOpenStatusConfirmation}
                    className={`shrink-0 rounded-lg px-4 py-2 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${
                      statusProtectionReason || detailLoading
                        ? "border border-slate-300 bg-slate-100 text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
                        : activeAccount.active
                          ? "bg-rose-600 text-white hover:bg-rose-700 focus-visible:outline-rose-500"
                          : "bg-teal-700 text-white hover:bg-teal-800 focus-visible:outline-teal-500"
                    }`}
                  >
                    {activeAccount.active ? "Disable account" : "Enable account"}
                  </button>
                </div>
              </article>

              {/* Orders & Fulfillment card */}
              <section
                aria-label="Account orders"
                className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900"
              >
                <header className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="m-0 text-lg font-bold text-slate-900 dark:text-slate-50">
                      Orders ({orderCounts.total})
                    </h2>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                      Use the ✓ Completed checkbox to toggle order fulfillment independently of payment status. Payment actions are not available on this screen.
                    </p>
                  </div>

                  <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-950">
                    {[
                      { key: "all", label: `All (${orderCounts.total})` },
                      { key: "pending", label: `Pending (${orderCounts.pending})` },
                      { key: "completed", label: `Completed (${orderCounts.completed})` },
                    ].map((option) => (
                      <button
                        key={option.key}
                        type="button"
                        aria-pressed={ordersFilter === option.key}
                        onClick={() => setOrdersFilter(option.key)}
                        className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${
                          ordersFilter === option.key
                            ? "bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white"
                            : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                        }`}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </header>

                {ordersLoading && (
                  <p role="status" className="text-sm text-slate-600 dark:text-slate-300">
                    Loading orders…
                  </p>
                )}

                {ordersError && (
                  <div
                    role="alert"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
                  >
                    <span>{ordersError}</span>
                    <button
                      type="button"
                      onClick={() => setDetailReloadNonce((value) => value + 1)}
                      className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-semibold text-rose-800 dark:border-rose-500/40 dark:bg-slate-900 dark:text-rose-200"
                    >
                      Retry
                    </button>
                  </div>
                )}

                {!ordersLoading && !ordersError && orders.length === 0 && (
                  <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
                    No compound orders recorded for this account.
                  </div>
                )}

                {!ordersLoading && !ordersError && orders.length > 0 && filteredOrders.length === 0 && (
                  <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
                    No orders match the {ordersFilter} fulfillment filter.
                  </div>
                )}

                <div className="space-y-4">
                  {filteredOrders.map((order) => (
                    <AdminOrderCard
                      key={order.orderId}
                      order={order}
                      isSaving={Boolean(savingOrders[order.orderId])}
                      error={orderErrors[order.orderId] || ""}
                      onToggleFulfillment={handleToggleFulfillment}
                      onDismissError={handleDismissOrderError}
                    />
                  ))}
                </div>
              </section>
            </>
          )}
        </section>
      </div>

      {confirmState && (
        <ConfirmStatusModal
          account={confirmState.account}
          targetActive={confirmState.targetActive}
          saving={statusToggleSaving}
          error={statusToggleError}
          onConfirm={handleConfirmAccountStatus}
          onCancel={handleCloseStatusConfirmation}
        />
      )}
    </div>
  );
}

export default PyxisAdmin;
