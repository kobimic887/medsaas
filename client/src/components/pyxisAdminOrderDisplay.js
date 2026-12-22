// Display helpers shared by the Pyxis Admin order cards and the Orders queue.

export const PAYMENT_TONE_CLASSES = Object.freeze({
  emerald: "border-green-200 bg-green-50 text-green-800 dark:border-green-500/30 dark:bg-green-900/50 dark:text-green-200",
  sky: "border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-500/30 dark:bg-blue-900/50 dark:text-blue-200",
  amber: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-900/50 dark:text-amber-200",
  rose: "border-red-200 bg-red-50 text-red-800 dark:border-red-500/30 dark:bg-red-900/50 dark:text-red-200",
  violet: "border-purple-200 bg-purple-50 text-purple-800 dark:border-purple-500/30 dark:bg-purple-900/50 dark:text-purple-200",
  slate: "border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200",
});

export function formatDateTime(value) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not recorded";
  return date.toLocaleString();
}

export function formatMg(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  return `${Number(value).toLocaleString()} mg`;
}
