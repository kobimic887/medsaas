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
  are the same. A failed first load shows its error and a retry, never 0 accounts or an
  empty audit log, and credit edits call `notifyCreditsChanged()`.
  Run `bun run test:company-admin`.
- A session belongs to the account it was issued for: `sessionMatchesAccount` compares the
  token's `userId` with the Mongo `_id`, because a removed member's username can be reused.
  Ownership by username must also check the company, and orders must match `userId` when they
  carry one (`orderReader`, `buildAccountOrdersFilter`, `buildTenantFilter`). Password-reset
  tokens are signed with the same secret and are refused as sessions (`verifySessionToken`).
- A password change or reset ends every earlier session of that account. Sessions carry `pwv`,
  the tag of the password they were issued for, and `sessionPasswordIsCurrent`
  (`server/utils/customerSignup.js`) compares it on every authenticated request in
  `requireActiveUser`, `requireCompanyAdmin` and `/api/validate-token`. `authenticateToken`
  alone does not check it. A revoked session is a dead session: `401`, or `valid: false`.
  Issue sessions only through `signSessionToken`, from the record whose password was verified.
  Sessions without `pwv` come from an older build and end when `passwordChangedAt` is later
  than their issue time, so any code that writes `password` must also set `passwordChangedAt`.
  `POST /api/change-password` returns a new `token` for the device that made the change;
  a reset returns none. The hash is read only for this check and removed before
  `req.dbUser` or a response is built. Production and full staging share accounts, so ship
  `server/index.js` and `customerSignup.js` to both: an older build keeps accepting
  revoked sessions. Run `bun --cwd=server run test:password-sessions`.
- Accounts are created verified, but older ones are not, and sign-in refuses them with
  `403` and `code: EMAIL_NOT_VERIFIED`, only after the password matched. They get a link from
  `POST /api/verify-email/request` (sign-in page, or `/auth/sign-in?verifyEmail=1`). It answers
  the same for every identifier and before mail is sent, so never await the send or report
  its result there: failures are in the server log only. Limits: 10 requests per 15 minutes per caller, and one
  mail per 5 minutes and 5 per day per account, reserved atomically in the user's
  `verificationEmailSends` and given back when sending fails. Links last 24 hours, name one account
  ID and address, and are never a session; sessions and reset links never verify an address.
  Ship `server/utils/emailVerification.js` with `server/index.js`, and the client with them.
  Run `bun --cwd=server run test:email-verification`.
- Express 4 does not catch a rejected async handler, and the rejection ends the process.
  Wrap a route in `asyncRoute` unless its whole body is inside `try`.
- Every charged request stays in `unfinishedCharges` until it answers or its result is saved.
  `SIGTERM` waits up to 3 seconds for short requests, then refunds the rest and exits; a new
  route that saves a result before answering must call `markWorkDelivered(req)` after the save.
- Never close the shared Mongo client on a failed ping: that fails every other request.
- Credit balances, defaults and the monthly cap must be whole numbers. Blank, `null` and text
  values are 400, never 0 or a default. Changing shared search datasets
  (`/tanimoto/v1/upload`, `DELETE /tanimoto/v1/datasets/:id`) is Pyxis staff only.
- The public contact form `/api/send-email` must stay above the authenticated
  `app.use('/api', …)` mount in `server/index.js`; below it signed-out visitors get 401.
- `server/test/account-safety.test.mjs` covers these rules and runs inside
  `bun --cwd=server run test:pyxis-admin`.
