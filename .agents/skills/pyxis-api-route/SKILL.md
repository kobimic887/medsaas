---
name: pyxis-api-route
description: >-
  Add or change Pyxis Discovery Express API routes with the correct auth,
  active-user, and credit middleware, plus 401/403/502 status rules. Use when
  editing server/index.js or server/routes/*, adding /api endpoints, proxies,
  Stripe credit flows, or fixing session-logout bugs from wrong status codes.
---

# Pyxis API route

## Canonical sources

- Main API: `server/index.js` (`authenticateToken`, `requireActiveUser`,
  `consumeSimulationToken` / `chargeSimulationToken` / `refundSimulationToken`,
  Stripe checkout + webhook)
- Scientific proxies: `server/routes/scientificServices.js`
- Product rules: `AGENTS.md` (401 vs 403; credits from Stripe webhook only), then the
  `docs/contracts/` file for the area

## Default middleware chain

Protected product routes:

```text
ensureMongoConnected → authenticateToken → requireActiveUser → [consumeSimulationToken('feature')] → handler
```

- Admin-only surfaces (e.g. some checkout): `requireCompanyAdmin` instead of
  or after `requireActiveUser` when that is the existing pattern.
- Billing and compound orders require `requirePrivateBillingAccount` after
  active-user or admin checks. Both demo JWTs and the configured shared demo
  username must get 403, even when the backing account has an owner role.
- Worker callbacks with shared secrets: **403** on bad secret, never 401
  (example: ADMET callback) so the SPA does not log the user out.

## Status code contract

| Situation | Status | Why |
|-----------|--------|-----|
| Missing / invalid / expired JWT, or one revoked by a password change | **401** | Client interceptor clears session |
| Authenticated but forbidden (disabled user/company, wrong role, no credits) | **403** | Must not log out |
| Bad input | **400** | Validation |
| Upstream auth failure on a proxy (NVIDIA, ligand, etc.) | **502** via `relayUpstreamStatus` | Upstream 401 ≠ user session |
| Stripe / billing misconfig | **503** when that is existing behavior | |

Never return same-origin **401** for authorization or upstream credential failures.

## Credits

Keep monthly rollover conditional on the month read by `getCompanyRecord`.
Reload after a lost race so a late reset cannot erase a reserved run.

1. Grant tokens **only** from the verified Stripe webhook (metadata username +
   credits). Never trust the client to increment `simulationTokens`.
2. Metered science routes: charge with `consumeSimulationToken(feature)` or
   inline `chargeSimulationToken` matching neighbors.
3. Refund with `refundSimulationToken` when the paid work did not happen
   (upstream down, validation fail). Safe in `catch`; clears the flag.
4. Persisted/cacheable docks (`/api/simulation`): follow existing
   `refundOnDisconnect: false` rules — do not invent a new refund policy.
5. Error-status refunds must run at `res.end()`, independently of `finish`:
   Bun may emit neither response `finish` nor `close` after a client disconnect.
   Request `close` also fires on completed bodies, so never use it to refund.
   Keep the best-effort response `close` listener and the explicit-refund guard.
   Regression: `bun server/test/credit-refund.test.mjs` (real HTTP disconnect).
6. Do not add new tenant or billing products unless the user explicitly asks.

- Keep the Stripe checkout receipt in `creditedCheckoutKeys` atomic with the credit
  increment. Exclude it and `lastStripeSessionId` from public user responses.
  Paid compound retries may fill missing addresses from the same verified session.
  Preserve recorded destinations and show the order-time row ID to staff because
  different compounds can share a display code.
- History checks saved ADMET results with `?readOnly=1` after ownership checks.
  Poll only queued/running jobs. Manual jobs use the owned simulation's stored
  inputs. Production uses `deploy/box/compose.admet-production.yml` with its
  own restricted queue identity and secret (see `services/admet/README.md`).
  Never enqueue work on refresh. Ship `server/utils/dockingArtifacts.js` with
  the server and demo router. Ligand identifiers are case-sensitive and viewer
  results must keep the submitted receptor even when the form changes.
## Plan checkout

Use `PLAN_CATALOG`, `getPlan`, and `buildPlanCheckoutSessionParams` from
`server/utils/planCheckout.js` for both existing plan routes. Credit packs use
one-time `payment` sessions and return to `/dashboard/paid-plans`. Preserve the
separate molecule-cart branch and verified webhook fulfillment. Check the actual
route wiring as well as the helper; a passing helper test alone does not prove
that a route uses it.

## Proxies

- Catalog/shop retirement does not disable configured Asinex docking or DiffDock
  in production/full staging. Keep SSRF checks and refund upstream failures.
- DiffDock workload comes from server `DIFFDOCK_NUM_POSES` (1–100, default 100),
  validated before charging. Do not silently cap the requested workload. Failed
  or incomplete pose envelopes, including HTTP 200/status=failed, return 502 and
  refund explicitly. Ship `server/utils/diffdockResult.js`; verify with
  `bun server/test/diffdock-route.test.mjs` (actual route + HTTP fixtures).
  The single-process compute service rejects overlapping jobs with
  `503 DIFFDOCK_BUSY`; relay that code as 503 and refund. Timeout errors return
  `502 DIFFDOCK_TIMEOUT`, including the wrapper's `DIFFDOCK_TIMEOUT:` details
  reason. Confirm the refund before promising no charge; otherwise report that
  settlement could not be confirmed with the request ID. Keep bounded
  request-ID/phase/timing logs and never log molecular request bodies.
  `resolveDiffDockUrl` lets an explicit platform endpoint replace only the exact
  seeded Asinex default in old company records; independent endpoints and SSRF
  refusals stay intact. Endpoint cutover must not require rewriting shared Atlas.
  Docking uses `resolveDockingUrl` for the same seeded-default cutover. New/backfilled
  company configs omit inherited endpoints; admin saves use
  `persistedLigandServiceConfig` so rollback cannot strand stored loopback defaults.
  Validate docking receptor/SDF strings before caching and charging success.
  Map docking receptor preparation 422 to application 400
  `DOCKING_RECEPTOR_UNSUPPORTED` through `server/utils/diffdockResult.js`.
  Use safe messages and confirm the refund only after the credit update succeeds.
- ADMET availability is checked after simulation ownership and before enqueue.
  Missing callback secret returns 503 without new jobs; saved results remain
  readable. Check with `bun server/test/admet-availability.test.mjs`.

- Remap upstream **401 → 502** (`relayUpstreamStatus` / scientific router).
- Encode path params; do not concatenate untrusted path segments.
- Prefer existing ligand/SSRF helpers over raw user-supplied URLs.
- Linker bulk export supports older shared services through bounded, owner-scoped
  terminal job/detail aggregation only for a missing native route. Preserve native
  job/result refusals, partial provenance and atomic failure on changed history;
  staging deployment must not require a shared scientific-service restart.

Long-running science also requires the app nginx server-block include
`deploy/nginx/scientific-timeouts.conf` (650s proxy read timeout versus the
600s docking/folding budget). DiffDock has its own coordinated deadlines:
compute 1800s, app 1860s, nginx exact generation locations 1920s
(`deploy/nginx/diffdock-timeouts.conf`), and Home 1980s. Update the deployed
browser artifacts and cache identities too. Changing source does not update
live nginx or already-built frontend assets.

## Workspace & search history routes

- `/api/workspace` (`server/routes/workspace.js`, `server/utils/workspace.js`,
  `server/utils/workspaceStore.js`, `server/utils/workspaceDemoStore.js`) uses
  `ensureMongoConnected → authenticateToken → requireActiveUser` (demo uses
  `demoAuth`). Status contract: `400` validation, `404` missing/foreign owner,
  `409` per-owner cap (200 projects / 500 sets) or non-empty project delete,
  `503` storage failure — never `401` for authorization or storage errors.
- **Summary vs detail endpoints:** `GET /api/workspace/projects?summary=1`
  (`true` also accepted; other/duplicate values keep full) omits `links`.
  `GET /api/workspace/sets?summary=1` (with optional `projectId`) omits `rows`,
  `query`, and `rowChecks`, returning `rowCount`, `hasQuery`, and up to 20
  flattened non-empty display codes in `rowLabels`. Full list and
  `GET /projects/:id` / `GET /sets/:id` contracts stay unchanged.
- **Cross-process Atlas transactions & additive indexes:** `server/index.js`
  must pass `{ getClient: () => client }` to `MongoWorkspaceStore`. On replica
  sets / sharded clusters (detected via SDAM topology first, app-DB `hello`
  fallback — no admin-DB privilege), mutating owner writes (`createProject`,
  `deleteProject`, `createSet`, `updateSet`) serialize via snapshot transactions
  that bump one per-owner document in `workspace_guards` (same app DB as
  `workspace_projects`). Standalone `mongod` warns and keeps single-document
  compensation; transaction errors never silently downgrade. Additive
  non-destructive compound indexes on `workspace_projects`, `workspace_sets`,
  and `compound_searches` include the tie-break id (`projectId`/`setId`/`searchId`)
  and leave older prefix indexes intact. Because production and full staging
  share Atlas, ship updated `server/index.js` and the store files to **both**
  environments (leaving one on the old non-transactional store breaks cross-process
  cap/link serialization until both update; `deleteProject` keeps a post-commit
  `restoreProject` safety net during rolling deploys).
- **`/api/validate-token`:** normal mode returns `200 { valid: true, user }` or
  `200 { valid: false, error }`; demo mode uses `demoAuth` (`401` on bad token).
  Keep client session-validation callers treating `200 valid:false` and `401` as
  invalid sessions while preserving sessions on transient `5xx`/`429`/timeout.

## Client callers

Protected `fetch` to `/api/*` must send `Authorization: Bearer` (see
`scripts/check-authed-fetch.mjs`). Public routes are the exception list there.

## Verify

- Nearest `server/test/*.mjs` (stripe, tenant, ssrf, runtime-smoke).
- `bun run test` or the focused `npm --prefix server run test:*` script.
- For UI callers: `bun run test:authed-fetch` when adding client `fetch`.
---
