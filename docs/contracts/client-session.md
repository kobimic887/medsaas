# Client session and browser storage

Read before changing auth state, sign-out, account switching or browser storage.
Update it in the same change as the behavior. Index: [AGENTS.md](../../AGENTS.md).

- Auth state: `client/src/context/auth.jsx` + `client/src/utils/authSession.js`.
  `accountIdentityOf` keys on `username`/`email` (falling back to `_id`/`id`/`userId`
  only when absent), `companyId`, and live/demo mode so `/api/validate-token`
  `_id` metadata enrichment keeps `sessionKey` stable on fresh login instead of
  remounting `<Dashboard />` or clearing caches; `isUserMatchingToken` compares
  demo mode as a boolean on both sides (catching torn `demo: true` vs omitted
  `demo` writes) and checks `companyId` mismatches. `AuthProvider` guards its
  initial mount sweep with `sessionsMatch` to avoid an unnecessary re-render.
  Cross-tab logout, account switch, token rotation, and user updates sync via
  `storage` events filtered with `matchStorageEventKey` (`client/src/utils/storageNamespace.js`,
  strictly isolated between prod and `/staging/` `pxstg__`). `storage` handlers
  never mutate shared `localStorage` (avoiding clobbering mid-login torn writes);
  they clear per-tab state (`clearTabPrivateStorage`) and remount `<Dashboard />`
  via `<Fragment key={sessionKey}>` in `App.jsx` (and reset `BrandingProvider`).
  `DashboardNavbar` validates sessions through token-scoped `validateSessionToken`
  (30 s TTL dedupe; bypassed on `/dashboard/company-admin` and `/dashboard/paid-plans`):
  `200 { valid: false }` or `401` signs out, while transient `5xx`/`429`/timeout/offline
  errors preserve the session. Viewer TTL expiry calls `clearViewerStorage()` only
  (preserving Spotlight recents and pinned baselines); auth resets call
  `clearSessionClientStorage()` / `clearTabPrivateStorage()`. Session logout
  interceptor (`client/src/utils/authInterceptor.js`) inspects effective request
  auth (`Request` + `init.headers` overrides) against live storage and ignores
  delayed same-origin 401s for superseded tokens or mid-login torn writes while
  preserving active-session 401 logout semantics.
  It also replaces the browser's "Failed to fetch" on same-origin requests with
  `OFFLINE_MESSAGE` (still a `TypeError`); aborts and other hosts are untouched.
- Password change: the server ends every earlier session, including the one that made the
  request (see [accounts-billing](accounts-billing.md)). No screen calls
  `POST /api/change-password` yet. One that does must pass the returned `token` with the
  current user to `login()` straight away, or the next request signs this device out.
  Other devices sign out through the usual `401` / `valid: false` paths.
- Credit balance: the navbar shows `simulationTokens` from auth state. When a metered
  request settles (docking, DiffDock, folding, molecule generation), on success or
  failure, the page calls `notifyCreditsChanged()` (`client/src/utils/sessionQueues.js`).
  `DashboardNavbar` waits 500 ms (`client/src/utils/creditRefresh.js`), drops the
  cached or in-flight validation, which may predate the charge, and re-reads through
  the same `validateSessionToken` → `syncUser` path. `sessionKey` stays the same, so
  nothing remounts, and transient errors never sign anyone out. It only reads: credits
  are still granted, charged and refunded by the server. New metered or
  credit-granting flows must call it.
- Return after sign-in: `RequireAuth` and the 401 interceptor send the user to
  `/auth/sign-in?next=<dashboard path + query>` (`client/src/utils/returnPath.js`).
  `next` is untrusted input: only `/dashboard/<page>` passes, and everything else
  becomes Home. Paths in `next` are app-level, without `/staging`; the router's
  basename or the interceptor adds the base. Read it only through `safeReturnPath` /
  `returnPathFromSearch`. `sign-in.jsx` and `GuestOnly` must agree, because `login()`
  re-renders `GuestOnly` first. Demo sign-in always opens Home. `next` is recorded for
  a missing or expired session, never when a live session ends (Sign Out in any tab,
  or `valid: false`), so one user's last page is not handed to the next.
  `RequireAuth` makes that call because its redirect lands after the navbar's own
  `navigate()`. Stripe's `session_id` is kept only for `compound-orders`, which needs
  it to confirm the payment.
- Scroll: `useRouteScroll()` (`client/src/hooks/useRouteScroll.js`) runs in the dashboard
  and public layouts. A new page opens at its top; Back, Forward and reload return to the
  old position and hold it while the page fills in, until the reader acts. Query and hash
  changes on the same page never move it. Positions are numbers in memory, plus one
  `sessionStorage` value for reload. The sticky top bar needs `overflow-x-clip` on
  `#dashboard-layout`: `overflow-x-hidden` makes that box a scroll container and the bar
  scrolls away.
