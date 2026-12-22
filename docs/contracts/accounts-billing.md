# Accounts, credits, billing and staff

Read before changing credits, Stripe, signup, demo access or Pyxis Admin.
Update it in the same change as the behavior. Index: [AGENTS.md](../../AGENTS.md).

- Metered error responses refund at `res.end()` as well as `finish`: Bun may emit
  neither response `finish` nor `close` after a disconnect. Request `close` is not
  a disconnect signal. Preserve `/api/simulation`'s `refundOnDisconnect: false`
  because its results are cached; explicit refunds clear the charge flag first.
- Keep the Stripe checkout receipt in `creditedCheckoutKeys` atomic with the credit
  increment. Exclude it and `lastStripeSessionId` from public user responses.
  Paid compound retries may fill missing addresses from the same verified session.
  Preserve recorded destinations and show the order-time row ID to staff because
  different compounds can share a display code.
- Credits are granted server-side from the Stripe webhook, never from the client.
  Credit packs are one-time purchases. Both plan checkout routes must use
  `server/utils/planCheckout.js`; do not duplicate the catalog or restore recurring billing.
- Demo JWTs and the shared `DEMO_USERNAME` account cannot use billing or
  compound orders (403). Clear carts, checkout attempts and order snapshots
  on logout, session expiry or account switch, preserving the other build's storage.
- `ALLOW_PUBLIC_SIGNUP=true` creates a private, single-member customer company
  with 50 signup credits, never joining by name. The 4-credit Trial is separate.
  Account creation requires the normalized identity and isolated tenant indexes.
  `PYXIS_ADMIN_USER_IDS` grants staff access by active, verified Mongo user ID
  only, never by username or company role. Ship `server/routes/pyxisAdmin.js`
  and `server/utils/{customerSignup,pyxisAdmin}.js` with the API. Staff may
  toggle fulfillment on paid, non-cancelled orders without changing payment.
  Run `bun --cwd=server run test:pyxis-admin`.
  The staff screen is `/dashboard/pyxis-admin` (`client/src/pages/dashboard/pyxis-admin.jsx`,
  adapter `client/src/utils/pyxisAdminApi.js`), linked only after the server's
  `/api/pyxis-admin/status` says so. Key its access check on `accountIdentityOf`,
  never the user object: token validation replaces that object and a re-check
  wipes the open screen. Run `bun run test:pyxis-admin` (uses the server serializers).
  Its Orders view (`client/src/components/PyxisAdminOrdersQueue.jsx`) lists orders of
  all customers and is read-only: fulfillment and address edits stay on the account's
  order card, the single write path. Card checkouts are stored as pending before
  payment. The queue therefore opens on `status=needs_action` (submitted or paid, pending
  fulfillment), which `orderStatusCondition` in `server/utils/pyxisAdmin.js` expands; an
  older API answers 400, so ship server and client together. Rows with
  `awaiting_payment`, `payment_failed` or `expired` must stay marked "Not paid". The queue is keyed on the account identity and unmounts on 403,
  which is what clears customer data; do not lift its orders into the page.
- User and company state is read fresh on every authenticated request, so a disabled
  user or company is refused on the next one; never cache it. `getCompanyRecord` omits
  the logo and ligand-file bytes by default, and `req.company` is that trimmed record.
  Pass `{ includeBlobs: true }` before writing `branding` or `ligandUpload` back, or
  the stored logo is erased. Run `test:request-path` and `test:branding`.
- The public contact form (`POST /api/send-email`) must stay above
  `app.use('/api', …, scientificServicesRouter)` in `server/index.js`: that mount
  authenticates every `/api` route declared after it, and a guest's 401 also sends
  them to sign-in. `test:request-path` covers it.
- Company Admin says when data did not load instead of showing zeros or an empty team,
  and a failed reload after a save is reported as saved. Its message stays in view.
- Company Admin (`client/src/pages/dashboard/company-admin.jsx`) reloads all members
  and settings after every save. Merge that reload through
  `client/src/utils/companyAdminDrafts.js`: it keeps fields still being edited and
  takes the server value for the rest, so an untouched row never restores an old
  credit balance. Keep the tab content mounted during a refresh, and apply audit
  filters only from the Filter button. The audit action filter matches any part of the
  action as the table shows it: letter case is ignored, and spaces, dots and underscores
  are the same. Run `bun run test:company-admin`.
