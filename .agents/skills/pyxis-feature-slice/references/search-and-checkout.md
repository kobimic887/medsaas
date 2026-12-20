# Search and checkout contracts

Read before changing Simulation sources, similarity metrics, offers, basket or
checkout. Runtime identity comes from measured state and the private operator
record described in `docs/OPERATIONS.md`.

DBeaver exposes released pack prices in `pricing.pack_prices`. Refresh the reporting view from the deployed price book on pricing releases (see `services/catalog-sql/README.md`).

## Owned compound sources

Simulation starts on Pyxis stock in every build. Its picker groups Small molecules
(Stock, Virtual) and Macrocycles (RPX, VPX) as four checkable collections, plus Open
compounds on its own. Selecting only stock, only RPX, only VPX, or RPX + VPX keeps
the dedicated paths below; any other mix is page source `multi:<collections>` and
always uses `/api/owned-search` (`source=multi`, `sources=[...]`) with one shared
table that labels each row's collection. Mixed similarity is Morgan (ECFP4) binary
Tanimoto only and ranks one list; RPX + VPX stay one combined scan inside it. Sources never silently fall back to each other or to a
supplier. Failed/new searches clear old rows and disable stale pagination.
Retired catalog browsing cannot run from an owned source.

Home controls and tables are in `client/src/pages/dashboard/simulation/`.
The lazy loader in `client/src/utils/rdkitLoader.js` shares hashed, same-origin
JS and WASM URLs with `client/src/workers/multi-smarts.js`. Verify a real
preview, TPSA, and SMARTS match with external assets blocked.
Result previews render the exact SMILES locally with the shared lazy RDKit loader;
do not look up proprietary structures in PubChem or change their SMILES on failure.
Identifier and SMILES cells open the preview on hover or keyboard focus. Stock and
macrocycle codes, and the open-compound eye button, also pin it on click/tap/Enter
for touch users. Escape, pressing elsewhere or a new scroll dismisses it.
Test keyboard activation immediately after a focus scroll. A queued scroll event
from before activation must leave the pinned preview open. Previews are
cached per exact SMILES and size as image data URLs (`client/src/utils/moleculePreview.js`).
Stock and macrocycle tables show IDNUMBER, Lead time, Pack size/price and Similarity.
Formula, MW and SMILES stay out of the main results table; exact structure previews
remain on identifier buttons. Absent lead time stays unavailable. Stock selection
uses index row ID, macrocycle selection uses source plus index row ID, so duplicate
display codes cannot collapse distinct compounds. Selected orders add the displayed
packs atomically, respect the combined basket's three-compound limit, and open
`/dashboard/review-order`; a rejected selection never partially fills the basket.
Home retains its workspace after the first visit until the authenticated layout
unmounts. Hidden Home cannot paginate on another page's scroll or navigate to a
completed docking result; Draw retains its visited iframe and reserves loading space.
Result checkboxes never replace or clear the editable search query. Docking derives
its input from selected row identities, falling back to query text only when nothing
is selected; an explicit DiffDock ligand remains the first choice. DiffDock viewer
handoff uses the submitted ligand snapshot even if selection/query changes in flight.
Multiple selections do not disable a new search. Select-all covers loaded rows only.

The Home results panel also offers local multi-SMARTS annotation and filtering.
It preserves all 58 owner-supplied patterns in `client/src/data/macrocycleSmarts.js`
(12–69-member labels), supports labeled text-file import up to 100 queries, and
checks only currently loaded result rows in a cancellable browser worker.
It does not search or reindex the full catalog. OR means any pattern, AND means
every pattern; annotation mode shows all rows, including unparseable/unknown
structures. Never call unknown structures non-matches. Invalid queries or a
30-second deadline apply no partial filter. RDKit's `rN` is a perceived-ring
primitive: a large perimeter in a fused system need not match a size-N label.
Preserve the exact supplied SMARTS rather than replacing them with ring counts.
Filtering retains original server-row indices and ranking. Select-all changes
only visible rows; previously selected hidden rows remain in docking/orders.
Pause scroll auto-pagination while filtering and use the existing Load more
control; recheck newly loaded row snapshots without reusing old index matches.
Run `bun scripts/check-multi-smarts.mjs` for real WASM chemistry/OR/AND/identity
proof, plus `test:simulation-search` for the integrated selection handlers.

- **Stock:** authenticated `GET /api/stock-search/status|similarity` uses the
  configured tonomitosql dataset (`STOCK_SEARCH_BASE`, `STOCK_SEARCH_DATASET_ID`
  or `STOCK_SEARCH_DATASET_NAME`). Missing configuration/dataset returns
  `503 STOCK_SEARCH_UNAVAILABLE`. The verified binary fingerprint/metric
  allowlist defaults to Morgan/Tanimoto; unsupported inputs return400. Labels
  say binary; stock offers no count/MOE-equivalent method. Selection is for
  docking handoff. See `docs/DATA-STOCK-COMPOUNDS.md` and
  `docs/REFERENCE-STOCK-FP-METRICS.md`.
- **Macrocycles:** RPX and VPX form one collection with All/Real/Virtual filters.
  Authenticated `/api/macrocycles/status|similarity` uses
  `MACROCYCLE_SEARCH_BASE` and `source=both|real|virtual`. Combined results rank
  globally and preserve duplicate SMILES/codes; identity is source + index row
  ID. Missing either required dataset returns503. Format1 serves binary
  Tanimoto; format2 adds packed counts for `count_tanimoto` and `count_dice`.
  Unsupported metrics, including `ctanimoto`, return400 before scanning.
  Count scores are a Pyxis method over RDKit Morgan environments, **not MOE
  ctanimoto or MOE-comparable**. Labels distinguish binary/frequency-weighted.
  See `docs/DATA-MACROCYCLES.md` and `server/utils/countMorgan.js`.
- **Small molecules · Virtual (`smallvirtual`):** the 2026-10-15
  `Asinex_Virtual.zip` export (6,717,749 rows, dash-separated digit IDs) indexed
  as dataset 3 on the macrocycle engine and graph screen. The file name is
  provenance only; the data is owned and served from the scientific host, not a
  supplier route. Format 1 (binary Tanimoto only): a count scan at this size
  exceeds the 40 s budget. Never part of `both`. Priced at the VPX tier, made to order.
- **Open compounds:** authenticated deterministic status/similarity/export and
  AI search retrieve ChEMBL candidates then re-score locally with RDKit Morgan.
  “Search without AI” explicitly chooses the deterministic path; AI errors do
  not silently switch modes. See `docs/DATA-OPEN-COMPOUNDS.md`.

## Interactive result views, charts and annotated reports

`client/src/pages/dashboard/simulation/` (`ResultTables.jsx`, `ResultToolbar.jsx`,
`ResultCells.jsx`, `ResultCharts.jsx`, `ResultReportModal.jsx`,
`resultTableColumns.js`, `resultTableCore.js`, `resultChartData.js`,
`resultAnalytics.js` barrel, `resultReport.js`, `progressiveRows.js`,
`useResultDescriptors.js`) layers client-side sorting, configurable columns,
numeric/collection filters, lazy-loaded SVG charts/comparisons, and standalone
annotated reports over loaded Home rows without server changes or Material
Tailwind / ApexCharts dependencies:

- **Table-core vs lazy chart split:** Table-only modules (`ResultTables.jsx`,
  `ResultCells.jsx`, `useResultDescriptors.js`) import directly from
  `resultTableCore.js` and never statically import `resultChartData.js`.
  `ResultCharts`, `ResultReportModal`, and "Pin baseline" compute cohorts, stats,
  and chart datasets lazily on demand.
- **Columns and owned-table guard:** column visibility and order persist per table
  family in `localStorage` via `getItem`/`setItem` only. Owned tables (`stock`,
  `both`, `real`, `virtual`, `multi:*`) strictly omit `formula`, `mw`, and
  `smiles` across defaults, presets, sanitized storage, and exported reports;
  exact structure previews remain on identifier triggers.
- **Sorting, filters and row identities:** numeric/collection filters and 3-state
  sorts run over all loaded `visibleSmartsIndices` (not just the rendered batch),
  never coerce missing/unparseable values to zero, sort missing values last in
  both directions, and preserve original server row indices (`idx`) for SMARTS
  annotations, docking, pack offers, and saved sets. Active numeric/collection
  filters pause scroll auto-pagination (matching SMARTS).
- **Descriptor cache, warm sync and retry (`compoundDescriptors.js`, `useResultDescriptors.js`):**
  `descriptorCacheVersion` bumps on every cached success and `useResultDescriptors`
  observes `enabled` + `cacheVersion`, deriving resolved, failed, and pending
  counts synchronously during render so `loading` is immediately `true` on initial
  enable and `Load more` appends (before `useEffect` runs, preventing
  `ResultTables`'s layout effect from briefly re-enabling filtered CSV) while
  descriptors warmed earlier by TPSA cells appear immediately when a descriptor
  sort/filter/column/chart turns on. Errors classify into permanent
  `INVALID_STRUCTURE` (blank cells + calm count) vs transient
  `RUNTIME_UNAVAILABLE` (per-loader `subscribeDescriptorRuntimeStatus`, ignoring
  all-aborted batches; toolbar and report modal show an explicit non-looping
  "Retry descriptors" action that bumps `retryGeneration` for TPSA/descriptor
  cells). Cell/hook aborts never cancel a concurrent pinned CSV export.
- **Parent integration (`simulation.jsx`, `progressiveRows.js`):** `ResultTables`
  pushes `onFilteredIndicesChange` via `useIsomorphicLayoutEffect` bound to the
  exact `(topMolecules, visibleSmartsIndices)` snapshot with equality bail-out,
  and `simulation.jsx` reconciles appends/SMARTS changes with
  `resolveDisplayedResultView` so `Load more` never briefly exposes unfiltered or
  unsorted parent counts/CSV (and disables "Download CSV" while `resultViewSyncing`
  or descriptor transform hydration runs). The main Results count, "No more
  results" count, and the single main "Download CSV" action follow
  `displayedIndices` (no duplicate CSV button in the toolbar; the report modal
  shares the same export handler). Filtered select-all calls `onSelectIndices` via
  `selectVisibleSmartsRows`, preserving hidden selections and query text.
- **Charts, comparisons and reports:** `ResultCharts` and `ResultReportModal`
  are `React.lazy()` chunks hydrated on demand. Report provenance comes from the
  executed search (`resultQuery` / `ownedSearchSummary`), never unsent form edits.
  HTML reports are standalone, print-ready, script-free, and strictly HTML-escaped.
- **Privacy across sign-out, viewer expiry, and `/staging/`:** report drafts stay
  in React state only (reset on new search, collection, or account change; modal
  closes when Home is hidden). Pinned comparison baselines (`sessionStorage` key
  `pyxis.home.comparisonBaseline.v1` via `client/src/utils/resultViewStorage.js`)
  are owner-scoped (`companyId::username`), cleared by `clearSessionClientStorage()` /
  `clearTabPrivateStorage()` on `AuthContext.logout()`, `DashboardNavbar` sign-out,
  401 `clearAuthStorage()`, and account switches (never by docking viewer TTL
  expiry `clearViewerStorage()`), and isolated on `/staging/` via
  `Storage.prototype` namespacing (`getItem`/`setItem`/`removeItem` only).

Run `bun run test:result-views` (`npm run test:result-views:node`) alongside
`test:simulation-search`, `test:workspace-ui`, `test:viewer-handoff`, and
`test:staging-build`.

## Projects and saved sets

History has two kinds of saved search. "Compound searches" are recorded
automatically. Saved sets are named by the researcher on Home (Save set / Save
search), optionally grouped into projects with a note and links. Client:
`client/src/utils/savedSets.js`, `workspaceApi.js`, `sessionQueues.js`,
`searchHistory.js`, and `client/src/components/workspace/`.
Server: `server/index.js` (wires `{ getClient: () => client }`),
`server/routes/workspace.js`, `server/utils/workspace.js` (validation + summary
serializers), `workspaceStore.js` (Atlas + `workspace_guards` transactions),
`workspaceDemoStore.js` (demo, lost on restart), and `compoundSearchStore.js`.
Ship all of these server files together to **both** production and full staging.

- Every read and write requires both user and company. Another owner's record is 404.
  Limits are 200 projects and 500 sets per owner; reaching one is 409, never pruning.
  A project with sets cannot be deleted (409).
- **Summary vs detail contract:** `GET /api/workspace/projects?summary=1` (or
  `true`; duplicate/other values keep full) omits `links`. `GET /api/workspace/sets?summary=1`
  (optional `projectId`) omits `rows`, `query`, and `rowChecks`, returning `id`,
  `name`, `note`, `projectId`, `createdAt`, `updatedAt`, `rowCount`, `hasQuery`,
  and up to 20 flattened non-empty display codes in `rowLabels`. Full list and
  `GET /projects/:id` / `GET /sets/:id` endpoints stay unchanged.
  `WorkspacePanel`, `SaveSetDialog`, and Spotlight request `?summary=1` for lists
  and hydrate full records on demand (`getProject`/`getSet`): `WorkspacePanel`
  blocks `ProjectForm` editing behind full project load so omitted `links` are
  never overwritten with `[]`, and loads full sets before "Show compounds", "Run
  and reopen", or "Load search only" (`SetForm` patches only `name`/`note`/`projectId`
  and is safe on summaries). `workspaceApi.js` wraps each call in its own
  `AbortController` so one timeout never aborts sibling requests.
- **Atlas transactions, indexes, and mixed-version deployment:** production and
  full staging share Atlas. `MongoWorkspaceStore` detects replica-set/sharded
  deployments via SDAM topology first (app-DB `hello` fallback, no admin-DB
  privileges) and serializes per-owner mutations (`createProject`, `deleteProject`,
  `createSet`, `updateSet`) in snapshot transactions that bump a per-owner guard
  document in `workspace_guards` (same app DB as `workspace_projects`). Standalone
  `mongod` logs a warning and keeps single-document compensation; transaction
  errors never silently downgrade. Additive non-destructive compound indexes add
  the tie-break id (`projectId`/`setId`/`searchId`) on `workspace_projects`,
  `workspace_sets`, and `compound_searches` while leaving older prefix indexes in
  place. Both production and full staging must run the updated `server/index.js` +
  `workspaceStore.js` for cross-process cap/referential serialization; during a
  rolling deploy `deleteProject` retains a post-commit `restoreProject` check.
- A set stores the search that returned the visible rows, not later form edits, and
  up to 500 checked rows as `{ id, collection }`. Prices, offers, scores and result
  structures are never stored; reopening shows current data.
- Index row IDs change when an index is rebuilt and codes can repeat. `query.rowChecks`
  therefore holds a 7-character check of code plus exact structure for every row
  (ChEMBL: ID only). Reopen selects a row only when its check matches; a changed or
  unverifiable row is reported and left unselected. Do not match by code alone.
- The server bounds a query to 100 keys per object, 200 entries per array, 2,000
  characters per text and 20,000 bytes. Checks and codes are stored as chunked arrays,
  never one key per row. `planSet` applies the same bounds before the request. Codes
  (`query.rowLabels`) are display-only and may be omitted whole, which the dialog
  states. Rows, checks and queries are never cut: an oversized save is refused.
  Change both files together if a bound moves.
- "Load search only" refills the form without running. "Run and reopen" is the only
  action that runs a search by itself, once, and any user change supersedes it. It
  pages to the saved depth (at most 19 pages of 50) before reporting a row as not found.

`test:workspace-ui` sends real client payloads through the server validator and
verifies `?summary=1`, on-demand `getProject`/`getSet`, and independent timeouts.

## No supplier catalog dependence

`server/utils/catalogAccessPolicy.js` retires supplier catalog namespaces and
aliases for all methods, independently of environment or company overrides.
Legacy `/api/asinex/*`, `/api/api4/*`, `/api/all`, `/api/id`, `/api/exact`,
`/api/shop` and `/api4/*` return authenticated `503 CATALOG_RETIRED` locally.
Demo mode enforces the same policy. Do not restore an Asinex fallback.

Control Panel and Molstar do not fetch supplier prices or invent missing prices.
The legacy pricing utilities/fixtures may remain for historical contract tests;
they are not an active offer source or a route around retirement.

Production/full-staging scientific compute is separate: configured Asinex docking
and DiffDock remain supported until a qualified replacement is configured. Keep
company URL SSRF validation and upstream failure refunds; catalog/shop retirement
must not block compute. Demo fixtures retain their explicit provider restrictions.

## Offers and checkout

Pyxis Admin account detail returns private `orderAddresses` and `profileVersion`.
PATCH `/api/pyxis-admin/accounts/:userId/profile` with that version, contactName,
phone and both default fields (each independently nullable). Prefill only untouched
forms. PATCH `/api/pyxis-admin/orders/:orderId/addresses` with the staff order's
`addressVersion` and both complete addresses for a submitted manual or paid order.
A stale version returns 409. Keep the two edit scopes independent, preserve
payment and line items, and keep contact values out of audit logs.

Review order posts to `/api/compound-shop/checkout/manual` with the signed cart,
reviewed total and version, UUID and both addresses. Optional signup defaults
come from owner-only `GET /api/compound-shop/addresses`. Never store addresses
in browser storage. A manual order is submitted without payment. Staff can record
unpriced orders on a customer account via `POST /api/pyxis-admin/accounts/:userId/orders`.
Show both destinations and quantities even without a payment. Test both Pyxis Admin
suites and `bun run test:compound-shop`. Card checkout rules below remain separate.


Stock, small-molecule virtual, RPX and VPX search responses mint signed 24-hour offers from trusted engine
rows. The browser cannot mint offers or supply authoritative prices. ChEMBL stays
discovery-only. `shared/compoundPriceBook.js` prices stock from Dmitry’s December 2025
USD 1–10 block (other / LAS / PRO), RPX and VPX from the Pyxis EUR 1–3 block,
and smallvirtual at VPX prices. EU browser time zones pay EUR, all others USD;
convert at 1 EUR = 1.1367 USD and round per pack. At most three distinct source/row identities per order. Known
stock/real snapshot mg bounds pack sizes and aggregate basket quantity. Virtual
compounds (VPX and small-molecule virtual) are made to order. Missing pack prices or quantities never invent stock.

`/api/compound-shop` requires Mongo, JWT and an active user. `/quote` verifies offer
signatures and calculates integer cents. `/checkout` repeats validation and requires
an explicit matching total/version/currency; mismatch returns409 for review. Requests
without a currency are USD; a checkout key bound to one currency refuses the other.
Stripe uses immediate card capture, listed prices include shipping, and checkout collects
billing/shipping addresses. The persisted order and Stripe idempotency key prevent
retries from creating duplicate sessions. Preserve exact request snapshots.

Verified Stripe webhooks and server-side Stripe retrieval can mark orders paid;
URL parameters cannot. Compound payments never grant simulation credits. Order
history is scoped to username and company. Paid does not mean fulfilled. Clear only
the exact purchased cart entries after verified payment; cancellation/failure keeps
the basket. See `docs/COMPOUND-SHOP.md` for policy, tests and fulfillment limitations.

Legacy molecule checkout (including old baskets and description/amount shape)
returns `503 CATALOG_RETIRED` locally; `/api/stock-offers` remains disabled. The
independent known-plan branch uses `buildPlanCheckoutSessionParams` for one-time
credit purchases, fulfilled only through its existing verified Stripe webhook.
Never restore supplier repricing. Ship the shared price module with the server.

Order review lives at `/dashboard/review-order`, with canonical `/quote` structures
and prices. Quote CSV exports identifiers, exact SMILES, packs, quantities and prices
for approval, never offer tokens; spreadsheet-sensitive fields are guarded with a
leading apostrophe. Basket changes invalidate quote/download/payment state. Saved
compound orders also show exact structures and export their recorded line items.

Run `test:compound-shop` for offers, real HTTP checkout, verified webhooks and cart
state; `test:catalog-pricing` for retired paths/zero supplier calls and unchanged
credit plans; `test:simulation-search` for source transitions. Exercise the browser
search → pack → cart → review → checkout → order path without a real test charge.

## SQL inspection

`services/catalog-sql/README.md` describes additive `pyxis_catalog`: stock views,
all RPX/VPX source rows, exact copied binary/count vectors, excluded rows and
calculation formulas. Browsing and pair scoring require no supplier API.

This schema does not change application search routing. Keep macros out of public
`molecules`/`fingerprints`, whose default search spans public datasets. Macro
source row numbers include excluded rows and differ from search index IDs;
supplier code and SMILES are not unique. Stock Morgan is512bits, macro Morgan
2048bits; do not directly compare these stored vectors across sources.

RPX/VPX SQL and derived index data reside on the scientific data host. The staging
application uses a private SSH-forwarded loopback endpoint, not a local dataset.
Deploy source/index artifacts only to the data host; keep rollback copies off
the application host too. See `deploy/staging/README.md` for unit roles.
