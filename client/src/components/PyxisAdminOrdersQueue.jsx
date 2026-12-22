import { useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import { MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import { formatDateTime, formatMg, PAYMENT_TONE_CLASSES } from "@/components/pyxisAdminOrderDisplay";
import { API_CONFIG, getAuthToken } from "@/utils/constants";
import { canCommitPyxisAdminResponse } from "@/utils/pyxisAdminStatus";
import {
  formatAdminMoney,
  formatPaymentStatus,
  getUnpaidCheckoutNote,
  isAdminAccessRevokedError,
  listPyxisAdminOrders,
} from "@/utils/pyxisAdminApi";

const SEARCH_DEBOUNCE_MS = 250;
const MAX_VISIBLE_LINES = 5;

const PAYMENT_OPTIONS = [
  { value: "needs_action", label: "Needs action: submitted or paid" },
  { value: "all", label: "All" },
  { value: "submitted", label: "Submitted (unpaid, manual)" },
  { value: "paid", label: "Paid" },
  { value: "awaiting_payment", label: "Not paid: checkout started" },
  { value: "payment_failed", label: "Not paid: payment failed" },
  { value: "expired", label: "Not paid: checkout expired" },
];

const FULFILLMENT_OPTIONS = [
  { value: "pending", label: "Pending" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
  { value: "all", label: "All" },
];

const DEFAULT_FILTERS = Object.freeze({ q: "", status: "needs_action", fulfillmentStatus: "pending", page: 1 });

const CHIP = "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold";
const SELECT =
  "mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100";
const LABEL = "block text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300";
const SECONDARY_BUTTON =
  "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700";

function QueueRow({ order, onOpenOrder }) {
  const { account } = order;
  const payment = formatPaymentStatus(order.paymentStatus);
  const unpaidNote = getUnpaidCheckoutNote(order);
  const hiddenLines = order.items.length - MAX_VISIBLE_LINES;
  const customer = account.username || order.billing?.name || order.shipping?.name || "Unknown customer";
  const organization = [account.companyName, account.email || order.billing?.email].filter(Boolean).join(" · ");

  return (
    <li
      data-unpaid-checkout={unpaidNote ? "true" : undefined}
      className={`rounded-xl border p-4 ${
        unpaidNote
          ? "border-dashed border-amber-400 bg-slate-50 dark:border-amber-500/50 dark:bg-slate-950/60"
          : "border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900"
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        {unpaidNote && (
          <span className={`${CHIP} ${PAYMENT_TONE_CLASSES.slate}`}>Not paid</span>
        )}
        <span className={`${CHIP} ${PAYMENT_TONE_CLASSES[payment.tone] || PAYMENT_TONE_CLASSES.slate}`}>
          Payment: {payment.label}
        </span>
        <span className={`${CHIP} ${PAYMENT_TONE_CLASSES.slate}`}>
          Fulfillment: <span className="ml-1 capitalize">{order.fulfillmentStatus}</span>
        </span>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          {formatDateTime(order.createdAt)}
          {order.recordedByStaff ? " · Recorded by Pyxis staff" : ""}
        </span>
      </div>

      {unpaidNote && (
        <p className="mb-0 mt-2 text-sm font-medium text-amber-900 dark:text-amber-200">{unpaidNote}</p>
      )}

      <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-start">
        <div className="min-w-0">
          <h3 className="m-0 break-words text-sm font-semibold text-slate-900 dark:text-slate-100">{customer}</h3>
          {organization && (
            <p className="m-0 break-words text-sm text-slate-600 dark:text-slate-300">{organization}</p>
          )}
          {account.userId && !account.active && (
            <p className="m-0 text-xs font-semibold text-red-700 dark:text-red-300">Account disabled</p>
          )}
          <p className="m-0 mt-1 break-all font-mono text-xs text-slate-500 dark:text-slate-400">{order.orderId}</p>
        </div>

        <ul className="m-0 min-w-0 list-none space-y-0.5 p-0 text-sm text-slate-700 dark:text-slate-300">
          {order.items.slice(0, MAX_VISIBLE_LINES).map((item, index) => (
            <li key={index} className="break-words">
              <span className="font-medium text-slate-900 dark:text-slate-100">{item.code}</span>
              {` · ${item.quantity} × ${formatMg(item.amountMg)}`}
            </li>
          ))}
          {hiddenLines > 0 && (
            <li className="text-xs text-slate-500 dark:text-slate-400">
              and {hiddenLines} more {hiddenLines === 1 ? "line" : "lines"}
            </li>
          )}
          {order.items.length === 0 && <li>No line items recorded.</li>}
        </ul>

        <div className="flex flex-wrap items-center justify-between gap-3 md:flex-col md:items-end">
          <p className="m-0 text-base font-bold tabular-nums text-slate-900 dark:text-slate-50">
            {order.isPriced && order.currency
              ? `${formatAdminMoney(order.totalCents, order.currency)} ${order.currency.toUpperCase()}`
              : "Unpriced"}
          </p>
          {account.userId ? (
            <button
              type="button"
              aria-label={`Open order ${order.orderId} in the account of ${customer}`}
              onClick={() => onOpenOrder(order)}
              className={SECONDARY_BUTTON}
            >
              Open order
            </button>
          ) : (
            <span className="text-xs text-slate-500 dark:text-slate-400">No matching account</span>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * Read-only list of compound orders across all customers, newest first.
 * Holds customer data in its own state only: the page keys it on the signed-in
 * account and unmounts it when access is lost.
 */
export function PyxisAdminOrdersQueue({ active, accountKey, reloadNonce, onOpenOrder, onAccessRevoked }) {
  const [searchInput, setSearchInput] = useState("");
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [retryNonce, setRetryNonce] = useState(0);
  const [result, setResult] = useState(null); // { orders, pagination } | null
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const seqRef = useRef(0);
  const accountKeyRef = useRef(accountKey);
  accountKeyRef.current = accountKey;

  useEffect(() => {
    const q = searchInput.trim();
    if (q === filters.q) return undefined;
    const timer = window.setTimeout(() => setFilters((current) => ({ ...current, q, page: 1 })), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput, filters.q]);

  // Loads on first open and again on each return, because an opened order may have changed.
  useEffect(() => {
    if (!active) return undefined;
    const token = getAuthToken();
    const requestAccountKey = accountKeyRef.current;
    if (!token || !requestAccountKey) return undefined;
    const controller = new AbortController();
    const requestSeq = ++seqRef.current;
    const canCommit = () =>
      canCommitPyxisAdminResponse({
        requestSeq,
        currentSeq: seqRef.current,
        requestAccountKey,
        currentAccountKey: accountKeyRef.current,
        requestToken: token,
        currentToken: getAuthToken(),
        aborted: controller.signal.aborted,
      });

    setLoading(true);
    setError("");
    listPyxisAdminOrders({
      ...filters,
      token,
      signal: controller.signal,
      buildApiUrl: API_CONFIG.buildApiUrl,
    })
      .then((next) => {
        if (!canCommit()) return;
        // The last page can empty out while staff complete orders.
        if (next.orders.length === 0 && filters.page > next.pagination.totalPages) {
          setFilters((current) => ({ ...current, page: next.pagination.totalPages }));
          return;
        }
        setResult(next);
        setLoading(false);
      })
      .catch((requestError) => {
        if (requestError?.name === "AbortError" || !canCommit()) return;
        // Never leave rows from the previous filters under the new ones.
        setResult(null);
        setLoading(false);
        if (isAdminAccessRevokedError(requestError)) {
          onAccessRevoked();
          return;
        }
        setError(requestError?.message || "Unable to load orders.");
      });
    return () => controller.abort();
  }, [active, filters, reloadNonce, retryNonce, onAccessRevoked]);

  const setFilter = (patch) => setFilters((current) => ({ ...current, page: 1, ...patch }));
  const orders = result?.orders || [];
  const pagination = result?.pagination;
  const firstShown = pagination ? (pagination.page - 1) * pagination.pageSize + 1 : 0;
  const isDefaultView = !filters.q
    && filters.status === DEFAULT_FILTERS.status
    && filters.fulfillmentStatus === DEFAULT_FILTERS.fulfillmentStatus;

  let summary = "";
  if (loading) summary = "Loading orders…";
  else if (pagination) {
    summary = pagination.total === 0
      ? "0 orders found"
      : `Showing ${firstShown}–${firstShown + orders.length - 1} of ${pagination.total.toLocaleString()} ${pagination.total === 1 ? "order" : "orders"}, newest first`;
  }

  return (
    <section
      aria-label="Orders from all customers"
      hidden={!active}
      className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 dark:border-slate-800 dark:bg-slate-900"
    >
      <div>
        <h2 className="m-0 text-lg font-bold text-slate-900 dark:text-slate-50">Orders from all customers</h2>
        <p className="mb-0 mt-1 text-sm text-slate-600 dark:text-slate-300">
          Starts with submitted and paid orders that are still pending. Choose another payment filter to see card checkouts nobody has paid; those say Not paid. Open an order to complete it or change its addresses.
        </p>
      </div>

      <search>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setFilter({ q: searchInput.trim() });
          }}
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-end"
        >
          <div className="min-w-0 sm:col-span-2 lg:col-span-1">
            <label htmlFor="pyxis-admin-order-search" className={LABEL}>Search orders</label>
            <div className="relative mt-1.5">
              <MagnifyingGlassIcon
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              />
              <input
                id="pyxis-admin-order-search"
                type="search"
                maxLength={100}
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Order number, compound code, customer…"
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-500 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-400"
              />
            </div>
          </div>
          <div className="min-w-0">
            <label htmlFor="pyxis-admin-order-fulfillment" className={LABEL}>Fulfillment</label>
            <select
              id="pyxis-admin-order-fulfillment"
              value={filters.fulfillmentStatus}
              onChange={(event) => setFilter({ fulfillmentStatus: event.target.value })}
              className={SELECT}
            >
              {FULFILLMENT_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor="pyxis-admin-order-payment" className={LABEL}>Payment</label>
            <select
              id="pyxis-admin-order-payment"
              value={filters.status}
              onChange={(event) => setFilter({ status: event.target.value })}
              className={SELECT}
            >
              {PAYMENT_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          <button
            type="submit"
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-brand-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
          >
            Search
          </button>
        </form>
      </search>

      <div className="flex min-h-[1.75rem] flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
        <span role="status" aria-live="polite">{summary}</span>
        {!isDefaultView && (
          <button
            type="button"
            onClick={() => {
              setSearchInput("");
              setFilters(DEFAULT_FILTERS);
            }}
            className="font-semibold text-brand-700 hover:underline dark:text-brand-300"
          >
            Reset filters
          </button>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-500/40 dark:bg-red-900/50 dark:text-red-200"
        >
          <span>{error}</span>
          <button type="button" onClick={() => setRetryNonce((value) => value + 1)} className={SECONDARY_BUTTON}>
            Retry
          </button>
        </div>
      )}

      {result && !loading && orders.length === 0 && (
        <p className="m-0 rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
          {isDefaultView ? "No orders need action." : "No orders match the current search or filters."}
        </p>
      )}

      {orders.length > 0 && (
        <ul aria-busy={loading} className={`m-0 list-none space-y-3 p-0 ${loading ? "opacity-60" : ""}`}>
          {orders.map((order) => <QueueRow key={order.orderId} order={order} onOpenOrder={onOpenOrder} />)}
        </ul>
      )}

      {pagination?.totalPages > 1 && (
        <nav
          aria-label="Orders queue pagination"
          className="flex items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800"
        >
          <button
            type="button"
            disabled={loading || !pagination.hasPrevPage}
            onClick={() => setFilter({ page: pagination.page - 1 })}
            className={SECONDARY_BUTTON}
          >
            Previous
          </button>
          <span className="text-xs font-medium tabular-nums text-slate-600 dark:text-slate-300">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <button
            type="button"
            disabled={loading || !pagination.hasNextPage}
            onClick={() => setFilter({ page: pagination.page + 1 })}
            className={SECONDARY_BUTTON}
          >
            Next
          </button>
        </nav>
      )}
    </section>
  );
}

QueueRow.propTypes = {
  order: PropTypes.object.isRequired,
  onOpenOrder: PropTypes.func.isRequired,
};

PyxisAdminOrdersQueue.propTypes = {
  active: PropTypes.bool.isRequired,
  accountKey: PropTypes.string.isRequired,
  reloadNonce: PropTypes.number.isRequired,
  onOpenOrder: PropTypes.func.isRequired,
  onAccessRevoked: PropTypes.func.isRequired,
};
