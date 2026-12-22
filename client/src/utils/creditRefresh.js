// Coalesces "credits changed" signals into one balance read. Zero React/DOM
// dependency so the timing is testable.

export const CREDIT_REFRESH_DELAY_MS = 500;

/**
 * `schedule()` runs `refresh(signal)` once, `delayMs` after the last call, so
 * several docks settling together make one request. A newer refresh aborts the
 * older one. `dispose()` cancels both the timer and a running refresh.
 */
export function createCreditRefresher({
  refresh,
  delayMs = CREDIT_REFRESH_DELAY_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  let timer = null;
  let controller = null;
  const cancelTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  return {
    schedule() {
      cancelTimer();
      timer = setTimer(() => {
        timer = null;
        controller?.abort();
        controller = new AbortController();
        refresh(controller.signal);
      }, delayMs);
    },
    dispose() {
      cancelTimer();
      controller?.abort();
      controller = null;
    },
  };
}
