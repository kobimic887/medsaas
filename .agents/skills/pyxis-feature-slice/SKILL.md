---
name: pyxis-feature-slice
description: >-
  Ship a Pyxis feature across client + server and pick the right test harness
  (server/test *.mjs or scripts/check-*-lifecycle.mjs). Use when adding a
  dashboard flow, API+UI change, scientific viewer path, Simulation source,
  basket or checkout behavior. Chooses the smallest relevant verification.
---

# Pyxis feature slice

Trace the user-visible path through the existing client and server boundaries.
Change only the layers needed for the requested outcome; UI-only work can stay
UI-only when the server contract already supports it. For Simulation sources,
pricing, basket or checkout, read [search-and-checkout.md](references/search-and-checkout.md).
Read the matching `docs/contracts/` file (index in `AGENTS.md`) before editing any area.

Navigation names: Home is the former Simulation (`/dashboard/simulation`) and
the login/default dashboard destination. History is the former Home
(`/dashboard/controlpanel`). Scaffolding Hop is the former Link Fragments
(`/dashboard/link-fragments`). Preserve these URLs for saved links.
For History changes run `bun run test:shell-ux`. Verify a run beyond the first
25 rows can be found and exported without loading more or waiting for activity.

For staging browser storage run `bun run test:staging-build` and verify both
builds in Chromium on one origin. A root-only token must leave staging signed
out. Removing staging keys must preserve root data in both stores. Chromium
treats overrides on individual Storage instances as string writes. Cross-tab
`storage` listeners must use `matchStorageEventKey` (`storageNamespace.js`) to
stay isolated between prod and `/staging/` (`pxstg__`) and must never mutate
shared `localStorage` inside a `storage` handler (clears per-tab state via
`clearTabPrivateStorage()` and remounts `<Dashboard />` via `sessionKey`).
`accountIdentityOf` stays stable across `/api/validate-token` `_id` metadata
enrichment, `isUserMatchingToken` detects torn `demo: true` vs omitted-`demo`
writes, `AuthProvider` skips redundant mount `setSession`, and
`authInterceptor.js` guards delayed same-origin 401s against switched tokens,
`Request` + `init.headers` overrides, and mid-login torn writes.
Viewer TTL expiry calls `clearViewerStorage()` only (verified by
`test:viewer-handoff`); only auth lifecycle resets (`clearAuthStorage()` /
`clearSessionClientStorage()` / `clearTabPrivateStorage()`) clear Spotlight
recents, pinned baselines, and handoff queues.

On auth cleanup clear the cart, checkout attempt and order snapshots in this
build only. Storage.key returns raw names on staging. Keep shared demo accounts
out of billing and orders. Run `test:viewer-handoff` and server `test:pyxis-admin`.

For startup changes run `test:staging-build` for the shared JavaScript budget.
Check the shared and Home budgets. Keep the dashboard shell independent of
Material Tailwind, import `MainNavbar`/`Footer` directly (not layout barrel),
and keep lightweight handoff/restore helpers in `searchHistory.js` /
`sessionQueues.js`. Smoke-test menu keyboard focus, Escape and cart quantity.
For the Cmd/Ctrl+K Spotlight command palette run `bun run test:shell-ux` and
`bun run test:staging-build`: keep the palette lazy-loaded, static-route-only in
persistent recents (cleared on logout/account switch/401, never on viewer expiry),
on-demand and account-scoped for private saved sets/projects/searches using
`?summary=1` lists + `createPrivateWorkLoader` (per-source timeouts, partial-failure
retention, zero negative caching, Retry) and on-demand `getSet` for refill-only
restore (never autorun or charge; `404` marks sets dirty), free of
destructive/purchasing actions, and guarded against editable fields, IME
composition, and other dialogs. `DashboardNavbar` validates via token-scoped
`validateSessionToken` (30 s TTL, bypassed on `/dashboard/company-admin` and
`/dashboard/paid-plans`; `200 { valid: false }` or `401` signs out, transient
`5xx`/`429`/timeout preserves session).
For Home check normal Enter adds a line, Ctrl/Command+Enter runs only enabled
searches, and saved-search list/delete failures can be retried.
For projects or saved sets run `test:workspace-ui` and `bun --cwd=server run test:workspace`;
the contract is in [search-and-checkout.md](references/search-and-checkout.md#projects-and-saved-sets).
For Home result sorting, configurable columns, numeric/collection filters, charts,
comparisons, descriptor cache/retry, `Load more` view sync, or annotated reports
run `bun run test:result-views` (and `npm run test:result-views:node`) plus
`bun run test:simulation-search`; the contract is in
[search-and-checkout.md](references/search-and-checkout.md#interactive-result-views-charts-and-annotated-reports).
Check direct Home entry, signed-out sign-in and History in a browser. Only Home
entry should request the simulation chunk. For result rows verify pack choices
and keyboard previews survive selection, including equal IDs across collections.

## Slice checklist

1. **Outcome** — one user-visible path (e.g. “researcher runs X and sees Y”).
2. **Server, when needed** — route/middleware in `server/index.js` or `server/routes/*`.
   Follow the `pyxis-api-route` skill for auth/credits/status codes.
3. **Client, when needed** — route in `client/src/routes.jsx`, screens under `client/src/`,
   HTTP via `API_CONFIG.buildApiUrl()` / `buildUrl()`, auth from
   `client/src/context/auth.jsx`. Do not enforce company role only in the UI.
4. **Verify** — pick one primary harness below; run it. Add a new test only
   when no existing file covers the boundary.
5. **Stop** — do not expand into new billing/tenant features unless asked.

## Gen-test: choose the harness

| Change type | Prefer | Examples |
|-------------|--------|----------|
| Pure server util / contract | `server/test/<name>.test.mjs` | `plan-checkout.test.mjs`, `ssrf-ligand-config.test.mjs` |
| Auth, Stripe webhook, credits, runtime | `server/test/runtime-smoke.test.mjs`, `stripe-webhook.test.mjs` | spawn app + memory Mongo |
| Tenant / simulation log ownership | `server/test/simulation-logs-tenant.test.mjs` | companyId filters |
| Client fetch auth header discipline | `scripts/check-authed-fetch.mjs` | `bun run test:authed-fetch` |
| UI flow / viewer / shell / plans UX | `scripts/check-*-lifecycle.mjs` or `check-*-ux.mjs` | molecule viewer, simulation search, shell, plan, auth-public |
| Branding strings | `bun run test:brand` | |

### When to add a new `server/test/*.mjs`

- New pure function or filter with clear inputs/outputs.
- New webhook/event mapping or credit grant path.
- Copy the small `check`/`test` + `process.exit` style from neighbors;
  wire a `test:<name>` script in `server/package.json` if it should join `test`.

### When to extend a lifecycle / UX script

- Use string/AST checks for structural rules (e.g. missing Authorization).
- Use existing executable lifecycle checks for state transitions; static matches
  do not prove that a real interaction works. Exercise the affected browser path
  when UI behavior is the claim.
- Extend an existing harness before adding another testing platform.

### When not to add a test

- Docs-only or comment-only changes.
- Pure re-exports with no behavior change.

## Commands (smallest convincing)

```bash
bun run check                 # server compile + client build when both sides move
bun run test                  # full server suite when shared middleware moves
# or one of:
bun --cwd=server run test:stripe
bun --cwd=server run test:plans
bun run test:authed-fetch
bun run test:molecule-viewer  # example lifecycle
bun run ci                    # only when blast radius warrants full gate
```

A green `build` alone does not prove a dashboard flow.

Protein folding uses hosted NVIDIA OpenFold3. The “Protein complex + glue” mode
adds missing inputs while preserving existing chains and requires at least two
protein sequences plus a candidate ligand before submission. A predicted pose or
confidence score is not evidence of molecular-glue activity. Never relabel this
provider as AlphaFold3: the public AlphaFold3 parameters/output have separate
noncommercial terms. Follow `docs/PROTEIN-COMPLEX-FOLDING.md`.
The UI, viewer and history use `mmcif`, but NVIDIA's `output_format` requires
`cif`; normalize only at `client/src/utils/openfold.js` and keep PDB as the default
for docking. The staging fixture accepts both tokens. Run `test:openfold` (or
`bun scripts/check-openfold-contract.mjs`) for multi-protein/ligand requests,
invalid-input refusal, exact ligand stereochemistry, MSA and output normalization.
Query-only MSAs contain the submitted sequence; no homology search is performed.
Normal/full-staging saved predictions require `server/routes/foldingHistory.js`
and `server/utils/foldMongoStore.js`, backed by Atlas `folding_history`; the demo
Map does not provide normal-app routes. Run `bun --cwd=server run test:folding-history`
for real app save/list/reopen/download/rename/delete, conjunctive owner privacy,
restart durability, compressed large saves and no credit charge. `test:openfold` executes the client save
payload, including `runName`; Retry save must never call the prediction provider.
History capability comes from authenticated `/api/folding-history/status` even
outside staging. Reuse must fetch the full record; lists omit inputs. Preserve
full custom MSAs for prediction and redact only stored copies, requiring omitted
alignments again on reuse. Keep finite displayed confidence scores on reopen.
`test:openfold` covers cancel, custom alignments and save state; `test:folding-history`
also exercises accepted-provider success, failed-result refunds and score storage.
OpenFold3 `202` polling lives in `server/utils/nvidiaFoldResponse.js`; include it
in server releases. Never retry POST after acceptance; `test:upstream-retry`
covers same-key/same-origin polling, deadlines and non-session errors.

Link Fragments: read `docs/LINK-FRAGMENTS.md`; run `test:link-fragments` (and
`refine-test.mjs` on the scientific host, where Python RDKit exists) and exercise
upload, attachment/hydrogen selection, job progress and cancel, refinement, 3D
overlay and SDF download in the browser. The index, workers and refinement stay on
the scientific host; application releases must include
`services/link-fragments/sdf.mjs`. Never label a canceled, failed or partial scan
complete; keep geometric-only and non-MOE refinement limits visible. Linker
products do not become purchasable catalog rows. Verify downloaded refined SDFs
retain the linker/conformer ID, source atom mapping and fit score as well as the
refinement report; RDKit molblock serialization does not preserve SD properties.
When changing receptor searches, prove early frame/overlap refusal, receptor-aware
torsion and result ranking across the full scan (no RMSD-only pruning; receptor
deferral only strictly behind the full K-th receptor key, equal to `fitAndJoinReference`
in `receptor-test.mjs`), and separate
search/refinement receptor provenance. Reopen a saved search after service restart;
completed jobs keep results while interrupted jobs remain partial. History and raw
uploads stay on the scientific host in a bounded private database, never on 84.
Linker history appears on History, independently of the application activity fetch;
verify an exact job deep link and an unavailable link without fallback. Downloads
and refinement unlock only for retained candidates after a server-confirmed stop;
provisional previews remain available during scans. A fatal polling failure must
not imply the remote scan stopped or unlock those actions. Keep essential errors
visible and put method/chemistry detail behind disclosures.
Bulk SDF export uses the owner-scoped `GET /jobs/:id/export` after a server-confirmed
terminal state. It exports retained originals only (maximum 50), preserves existing
SD tags and adds rank/job/result and partial-state provenance. Do not call it every
accepted placement or silently substitute refinements. Check active and other-owner
refusal as well as record order and tags.
For older shared science, the app may aggregate terminal job/result APIs only when
the native export route is missing. Preserve owner scoping, 50-result/time/byte
bounds, provenance and atomic failure on changed or expired history. Measure both
apps' endpoints before release: staging-only approval cannot restart shared science.

## Anti-patterns

- Client-only credit or role checks
- New `fetch('/api/...')` without Authorization (trips logout on 401)
- Treating source-string assertions as proof of a working browser interaction
- Stacking many overlapping smokes for one assertion
---

Simulation search regression: execute rejected-query handlers in `test:simulation-search`; prove old rows clear and catalog browsing cannot run in stock/open mode or during a pending search. Open compounds: `bun run test:open-compounds`.
Result selection must preserve query text. Verify single/all selection and deselection,
single-row docking payloads, blocked multiple selection, explicit DiffDock ligand kind and precedence, and submitted
ligand handoff; a new search must remain enabled with several selected results.

Owned stock/RPX/VPX checkout uses signed offers, the shared USD-stock/EUR-macrocycle price book and
`/api/compound-shop`. Use `test:compound-shop` for pricing, idempotency, verified
payment/order ownership and cart persistence. Legacy catalog checkout remains
`503 CATALOG_RETIRED`; never restore supplier repricing. Credit-plan checkout and
webhook grants remain independent (`test:catalog-pricing`). Shipping is included
and payment captured immediately. See the linked search/checkout contract.

- Home's compound code filter ignores letter case and whitespace in display codes
  only. Apply it to all loaded SMARTS matches before sorting, CSV and selection.
  Keep code-only sorts independent of descriptor hydration. Run `bun run test:result-views`.
