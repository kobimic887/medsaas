# Pyxis Discovery

Repository name is `medsaas`. User-facing product is **Pyxis Discovery**.

The maintained frontend should stay recognizably Pyxis, deliver the best user
experience, and keep the Amsterdam compute-box cutover simple. That is not a
license to rewrite the product.

Git, Mac↔oracleOld sync, production approval, start mode, and
diagnose-vs-execute live in `~/.codex/AGENTS.md`. Do not create `LANDMINES.md`
here — encode traps in code and keep this file updated **in the same change**
when a path or trap moves.

**Diagnose fully; execute the small slice.**

## Invariants

- **“De-SaaS” means one-company Pyxis branding.** It does **not** mean deleting
  signup, plans, purchasing, billing, roles, companies, credits, or other working
  product behavior. Preserve controls users recognize. Do not add tenant/billing
  features without a direct request.
- **`401` is a dead session only.** The client logs out on any same-origin `401`.
  Authorization failures are `403`, validation `400`, upstream auth failures `502`.
- Metered error responses refund at `res.end()` as well as `finish`: Bun may emit
  neither response `finish` nor `close` after a disconnect. Request `close` is not
  a disconnect signal. Preserve `/api/simulation`'s `refundOnDisconnect: false`
  because its results are cached; explicit refunds clear the charge flag first.
- Keep the Stripe checkout receipt in `creditedCheckoutKeys` atomic with the credit
  increment. Exclude it and `lastStripeSessionId` from public user responses.
  Paid compound retries may fill missing addresses from the same verified session.
  Preserve recorded destinations and show the order-time row ID to staff because
  different compounds can share a display code.
- History checks saved ADMET results with `?readOnly=1` after ownership checks.
  Poll only queued/running jobs. Manual jobs use the owned simulation's stored
  inputs. Production uses `deploy/box/compose.admet-production.yml` with its
  own restricted queue identity and secret (see `services/admet/README.md`). Its worker refuses to start without `ADMET_CLAIM_AVAILABLE_AFTER` and never claims queued rows stamped before it (the September legacy job stays untouched).
  Never enqueue work on refresh. Ship `server/utils/dockingArtifacts.js` with
  the server and demo router. Ligand identifiers are case-sensitive and viewer
  results must keep the submitted receptor even when the form changes.
- Credits are granted server-side from the Stripe webhook, never from the client.
  Credit packs are one-time purchases. Both plan checkout routes must use
  `server/utils/planCheckout.js`; do not duplicate the catalog or restore recurring billing.
- Demo JWTs and the shared `DEMO_USERNAME` account cannot use billing or
  compound orders (403). Clear carts, checkout attempts and order snapshots
  on logout, session expiry or account switch, preserving the other build's storage.
- Company branding and role checks are server-owned. Do not trust client-only enforcement.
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
- Tailwind colors come from Material Tailwind: `rose`, `emerald`, `sky`, `violet`
  and all `-950` shades do not exist and compile to nothing. Use `red`, `green`,
  `blue`, `purple` and `-900`.
- MongoDB Atlas is the production application database. Do not replace it with a local dump.
  Pyxis and FinSrv use separate Atlas projects.
- OpenFold3 request/result normalization lives in `client/src/utils/openfold.js`;
  folding previews use `ProteinFoldViewer.jsx`. Preserve the PDB default for docking
  when extending the shared Molstar message format to mmCIF.
- Normal/full-staging folding history uses Atlas `folding_history` through
  `server/routes/foldingHistory.js` and `server/utils/foldMongoStore.js`.
  Every operation requires both user and company ownership. Demo history remains
  ephemeral; never advertise it as durable storage. Failed saves retry existing
  coordinates without calling the prediction provider again.
  `/api/folding-history/status` advertises history independently of staging.
  Reuse fetches the full private run; list rows intentionally omit inputs.
  Large custom MSAs are trimmed only for history, never before prediction;
  reused omitted MSAs require re-entry. Save only finite confidence metrics.
- Hosted OpenFold3 `202` results use bounded same-origin status polling in
  `server/utils/nvidiaFoldResponse.js`, with the accepting key. Never resubmit
  an accepted prediction. Empty results and polling failures refund credits.
- Protein complex + glue setup uses hosted OpenFold3 with at least two protein
  chains and a ligand. It is not AlphaFold3 and does not establish glue efficacy.
  API output format `cif` is normalized to viewer/history `mmcif`; docking retains PDB.
- Folding and molecule generation stay hosted NVIDIA services. DiffDock replacement is
  OSS DiffDock — do not re-propose NVIDIA NIM / AI Enterprise for DiffDock.
- Compute cutovers retain a measured, supported service endpoint for rollback;
  production/full-staging Asinex docking and DiffDock remain supported until a
  qualified replacement is configured; catalog retirement does not block compute.
- The replacement Compose defaults to CPU Vina without a GPU reservation.
  `autodock-gpu` is an unavailable stub, never a production default.
  The single-GPU workstation (RTX 5070 Ti, bare-metal Ubuntu 26.04 Server; it
  replaced a WSL RTX 3060) uses `deploy/box/compose.workstation.yml` and
  `deploy/box/WORKSTATION.md`. Its install USB comes from
  `deploy/box/usb/build-iso.sh`: storage stays interactive with no default disk
  (never add `storage:` or a boot-line `autoinstall`), passwords stay out of git; Blackwell
  needs the NVIDIA `-open` driver. The workstation serves combined search and the
  stock database (`deploy/box/search/`; graph Python must stay RDKit
  2023.09.3). The stock database is also restored into native PostgreSQL 18 + RDKit
  (identical by `stock-db-check.sql`); the stock API uses the native database via the Docker host gateway.
  Keep the fallback database stopped. Production and staging share five
  loopback tunnels; two more (convertSTR 18001, GROMACS 18003) serve staging only
  (see `deploy/box/tunnels/`). Each new port needs both the app host's `PermitListen`
  and the key's `permitlisten`. Use a later staging-only `EnvironmentFile` per
  service (`SDF_CONVERTER_URL`, `GROMACS_API_*`), not `Environment=` or a change
  to the shared file. Only the active search host
  runs the weekly stock timer. Stop both Link Fragments writers before moving history. Use plain Docker for writable ESM cache
  preparation, since Compose can retain the read-only serving mount. DiffDock writes effective per-request YAML
  because upstream YAML overrides CLI flags; prepare both docking and ESM2
  embedding weights before serving. Health is not real inference qualification.
  The workstation requires CUDA in the inference process; lost GPU access must
  fail rather than silently run on CPU. Each service process admits one inference
  at a time and returns `503 DIFFDOCK_BUSY` for overlaps. Request-ID/timing logs
  exclude molecular inputs; deadlines terminate only the request's process group.
  The guarded inference supports `SIGUSR1` stack dumps for its measured child PID.
  Set application `DIFFDOCK_NUM_POSES=10` only for an explicitly approved,
  qualified smaller workload; absent configuration preserves 100. Invalid counts
  refuse before charging. HTTP 200 with failed, empty or incomplete poses is a
  failed inference and refunds; include `server/utils/diffdockResult.js` in releases.
  When `DIFFDOCK_API_URL` explicitly changes the platform endpoint, company records
  holding the exact seeded Asinex default inherit that endpoint without Atlas edits.
  Independent company endpoints retain the request-time SSRF guard.
  Docking follows the same exact legacy-default mapping for
  `ASINEX_DOCKING_API_URL`. Store inherited company endpoints as omitted fields,
  never environment-derived loopback URLs; malformed docking payloads must fail
  before entering the persistent simulation cache.
  Map docking receptor preparation 422 to application 400
  `DOCKING_RECEPTOR_UNSUPPORTED` through `server/utils/diffdockResult.js`.
  Use safe messages and confirm the refund only after the credit update succeeds.
  Vina preparation uses OpenMM bonds, not proximity guesses. Keep strict validation
  and bump `PREP_VERSION` for preparation changes. Large ligand-specific grids must
  never enter the shared map cache. `RUN_VINA=1` covers both 1CX7 and 1CX8.
- Missing `ADMET_CALLBACK_SECRET` refuses new ADMET queue work with 503 after
  ownership checks. Existing saved predictions remain readable; never advertise
  an unconfigured pipeline as a queued prediction that will finish. A bad callback
  Register the secret-authenticated ADMET callback PUT before the session-protected
  `/api` scientific router; the worker has no browser session. A bad callback
  secret is 403. Only the production API defaults to `admet_jobs`; workers require
  explicit `ADMET_JOBS_COLLECTION`. Full staging requires `admet_jobs_staging`,
  a staging-only secret and `/staging` callback base. Queue isolation does not
  isolate `simulation_logs.admet`; follow the [owner gate](services/admet/README.md#staging-go-live-checklist)
  before enabling the workstation's opt-in, CPU-only `admet-staging` profile.
- GROMACS (`services/gromacs-api/app.py`, `server/routes/scientificServices.js`,
  `client/src/pages/dashboard/gromacs-md.jsx`) requires both `GROMACS_API_BASE`
  and `GROMACS_API_SECRET` (sent as `X-Gromacs-Secret`); missing configuration
  refuses with 503 and upstream 401 remaps to 502. Generic command execution and
  open CORS stay removed. Workflows accept validated JSON bodies only, every path
  stays inside a session-derived per-(user, company) workspace (`X-Pyxis-Owner`,
  rejecting `..`, absolute paths, and symlinks), uploads are size-limited, and
  one job runs at a time on a worker thread so `/health` and status checks stay
  responsive while overlapping submissions return `503 GROMACS_BUSY`. `grompp`
  opens files named inside its inputs, so `check_grompp_references` must keep
  covering `#include` and mdp paths. Stream downloads; never buffer them.
  Keep GROMACS off the workstation GPU: it stays exclusive to production DiffDock.
  Staging (only) runs it CPU-only from `deploy/box/compose.gromacs-staging.yml`
  (cpuset 40-47, 8 GiB, named data volume, never the main workstation Compose).
  GROMACS charges no credits. Staging nginx keeps its default 1 MB request body.

## Architecture

- Bun workspace: `client/` React 18 + Vite; `server/` Express/Bun API; `services/`
  scientific + MCP; `deploy/` host and box.
- Routes primarily in `server/index.js`; scientific proxies also in
  `server/routes/scientificServices.js`.
- Home (formerly Simulation) is the login destination at `/dashboard/simulation`.
  History (formerly Home) stays at `/dashboard/controlpanel`; Scaffolding Hop
  (formerly Link Fragments) stays at `/dashboard/link-fragments`. Keep these
  existing URLs for saved links. Use the current labels in user-facing navigation.
  History loads simulation logs independently of the activity feed. Filter the
  latest 500 before rendering batches of 25. CSV includes all matches.
- Simulation sources (catalog, stock, macrocycles, open compounds), pricing and
  checkout: read [the search/checkout contract](.agents/skills/pyxis-feature-slice/references/search-and-checkout.md)
  before changing these flows. Stock/RPX/VPX purchase through signed Pyxis offers
  and `/api/compound-shop`; ChEMBL stays discovery-only. Missing data never falls
  back to another source. Supplier catalog aliases and legacy molecule
  checkout refuse locally with `503 CATALOG_RETIRED`; company overrides cannot
  restore Asinex dependence. Credit-plan checkout remains available. Configured
  Asinex docking/DiffDock remain supported in production/full staging; preserve
  SSRF checks and failure refunds. Stock search belongs in Home (Simulation).
  Home searches Small molecules (Stock, Virtual `smallvirtual`) and Macrocycles
  (RPX, VPX) singly or together; mixed selections are `/api/owned-search`
  `source=multi` (Morgan Tanimoto only). `smallvirtual` is an owned 6.7M-row
  index (file named Asinex_Virtual, not a supplier route), never part of `both`.
  Result selection never overwrites query text; docking uses selected rows, with
  query fallback only when none are selected and explicit DiffDock ligand precedence.
  Home query controls and result tables live in `client/src/pages/dashboard/simulation/`.
  Keep Home and the dashboard shell free of eager Material Tailwind imports.
  Structure previews and the SMARTS worker load the same pinned client RDKit
  on demand via `client/src/utils/rdkitLoader.js`. Ship both hashed JS and WASM
  with the frontend. Structure previews depict exact SMILES with browser RDKit. Checkout currency is
  automatic from the browser time zone (EU pays EUR, others USD). Stock uses
  Dmitry’s December 2025 USD list (1–10 tier, not LAS / LAS / PRO). Macrocycles
  use the Pyxis EUR workbook’s 1–3 tier; smallvirtual uses VPX. Convert only
  the other currency at the fixed rate per pack. A checkout key never switches
  currency and each order allows at most three distinct compounds. Shipping is
  included. Review order submits to `/api/compound-shop/checkout/manual`.
  Signup addresses are optional private defaults from `/api/compound-shop/addresses`.
  Pyxis Admin can PATCH `/api/pyxis-admin/accounts/:userId/profile` with
  `profileVersion` to change customer contact details and either address default.
  PATCH `/api/pyxis-admin/orders/:orderId/addresses` requires `addressVersion`
  and both addresses for one submitted manual or paid order. Keep these writes
  separate and exclude them from access history. Ship `server/routes/pyxisAdmin.js`
  and `server/utils/{customerSignup,orderAddresses,pyxisAdmin}.js` together.
  Manual orders keep both addresses and amounts with status `submitted`, never
  paid. Staff can also record unpriced orders under Pyxis Admin → account → Orders.
  Preserve existing Stripe checkout for card clients. Ship `server/utils/orderAddresses.js`.
  Run `bun run test:compound-shop` and both Pyxis Admin suites.
  Home starts loading alongside the authenticated dashboard only on Home entry.
  Keep Material Tailwind out of History and dashboard UI dependencies out of
  the shared startup bundle. Keep lightweight restore/handoff helpers in
  `client/src/utils/searchHistory.js` and `client/src/utils/sessionQueues.js`
  so shell/auth cleanup never eagerly imports React history UI or chemistry code.
  Ctrl/Command+K opens the lazy Spotlight command
  palette (`client/src/widgets/layout/command-palette.jsx`,
  `client/src/utils/commandPalette.js`, `client/src/utils/commandPaletteStorage.js`)
  outside editable fields, IME composition, and other dialogs; it provides ranked
  fuzzy/alias/typo search over permission-gated pages, safe non-destructive/non-purchasing
  context actions, and on-demand owner-scoped private saved sets, projects, and
  compound searches via `?summary=1` lists and per-source isolated fetches
  (`createPrivateWorkLoader` — partial failures retain loaded sources, never
  negative-cache errors, and offer Retry; selecting a runnable summary set fetches
  `GET /api/workspace/sets/:id` on demand for refill-only Home restore, never
  autorun or credit charge, and `404` marks sets dirty). Persistent recents store
  allow-listed static page paths only (no private data) and clear on sign-out,
  account switch, or 401 (never on docking viewer TTL expiry); in-memory private
  results drop immediately on account switch or logout. Stock,
  macrocycle and mixed results share memoized rows keyed by original identity
  and index. Progressive rendering limits mounted rows only; select-all and
  CSV operate on all matching rows. Descriptor calculations (`client/src/utils/compoundDescriptors.js`)
  yield between batches, bump `descriptorCacheVersion` on cached successes so
  warmed TPSA-cell descriptors surface immediately when filters/sorts/charts enable,
  separate permanent `INVALID_STRUCTURE` from transient `RUNTIME_UNAVAILABLE`
  (explicit non-looping Retry UI in toolbar/report), and never let cell/hook aborts
  cancel a concurrent pinned CSV export.
  A scroll queued before Enter must not dismiss the new preview.
  Only legacy catalog pricing uses an IP lookup.
  Owned results omit Formula/MW/SMILES columns but retain exact identifier previews.
  Every owned/open result table shows TPSA (browser RDKit, exact SMILES; Ertl N/O
  default), and "Download CSV" exports the shown rows (after SMARTS and local
  numeric/collection filters, in the current sort order) with RDKit attributes;
  unparseable structures leave empty cells, never guesses.
  Home result views (`ResultTables.jsx`, `ResultToolbar.jsx`, `ResultCharts.jsx`,
  `ResultReportModal.jsx`, `resultTableColumns.js`, `resultTableCore.js`,
  `resultChartData.js`, `resultAnalytics.js` barrel, `resultReport.js`) keep
  chart/cohort/stats helpers in lazy `resultChartData.js` (table-only views import
  `resultTableCore.js` only), add sortable/configurable columns (owned tables strictly
  omit Formula/MW/SMILES), local numeric/collection filters across all loaded
  rows (missing values sort last and stay excluded unless opted in), lazy SVG
  charts/cohort comparisons, and standalone script-free annotated reports
  (Print/HTML/Markdown/JSON) carrying provenance from the executed query rather
  than unsent form edits. Main counts, filtered select-all, and the single
  "Download CSV" action follow filtered/sorted indices bound to the exact
  `(topMolecules, visibleSmartsIndices)` snapshot via `resolveDisplayedResultView`
  (`progressiveRows.js`) + `useIsomorphicLayoutEffect` so `Load more` appends never
  briefly fall back to unfiltered/unsorted counts or CSV (disabling CSV while
  syncing/hydrating descriptors) while preserving original row identities for
  SMARTS, docking, orders, and saved sets. Report drafts stay in memory only
  (reset on new search/source/account); pinned comparison baselines in
  `sessionStorage` are owner-scoped, cleared on sign-out/401/account switch via
  `clearSessionClientStorage()` / `clearTabPrivateStorage()` (never by viewer TTL
  expiry `clearViewerStorage()`, which clears docking/DiffDock keys only), and
  isolated under `/staging/` by `Storage.prototype` namespacing
  (`getItem`/`setItem`/`removeItem` only).
  Successful Home searches are saved to Atlas `compound_searches`
  (`server/utils/compoundSearchStore.js`): one entry per user AND company and
  distinct collection + search type + queries; re-runs update recency, not
  duplicates. Each owner keeps at most 100 distinct searches (least recently run drop first),
  using an additive non-destructive compound index `(ownerUserId, ownerCompanyId, lastRunAt: -1, searchId: -1)`
  matching list and prune sort order. History (`/dashboard/controlpanel`) lists them as "Compound searches";
  choosing one opens Home with it filled in. Restoring refills the form and never runs a search by itself.
  Include `server/routes/compoundSearches.js` and `server/utils/compoundSearchStore.js`
  in server releases; `server/index.js` imports them at startup.
  Projects and named saved sets (`/api/workspace`, Atlas `workspace_projects`,
  `workspace_sets`, and same-DB `workspace_guards`) are private to one user AND
  company and stay until deleted. `GET /projects?summary=1` (or `true`) omits
  `links` and `GET /sets?summary=1` (optional `projectId`) returns compact items
  (`rowCount`, `hasQuery`, up to 20 flattened `rowLabels`; no `rows`, `query`, or
  `rowChecks`); full list and `GET /:id` detail endpoints remain unchanged. History
  (`WorkspacePanel`), `SaveSetDialog`, and Spotlight list with `?summary=1` and
  hydrate full detail via `GET /projects/:id` / `GET /sets/:id` before editing
  project links (never clobbering omitted links) or expanding/launching sets;
  `workspaceApi.js` isolates per-request `AbortController`/timeouts so one timeout
  never aborts sibling requests. `MongoWorkspaceStore` takes `{ getClient: () => client }`
  from `server/index.js`, detects replica-set/sharded clusters via SDAM topology
  (app-DB `hello` fallback, no admin-DB privilege), and serializes per-owner
  writes (`createProject`, `deleteProject`, `createSet`, `updateSet`) in snapshot
  transactions bumping a per-owner `workspace_guards` document; standalone `mongod`
  logs a warning and keeps single-document compensation, and transaction errors
  never silently downgrade. Additive non-destructive compound indexes include the
  tie-break id (`projectId`/`setId`) on `workspace_projects` and `workspace_sets`
  without dropping older prefix indexes. Because production and full staging share
  Atlas, ship updated `server/index.js`, `server/routes/workspace.js`,
  `server/utils/workspace.js`, `server/utils/workspaceStore.js`,
  `server/utils/workspaceDemoStore.js`, and `server/utils/compoundSearchStore.js`
  to **both** production and full staging (omitting `getClient` or leaving one
  environment on the old non-transactional store breaks cross-process cap/link
  serialization until both update; `deleteProject` retains a post-commit
  `restoreProject` guard for rolling deploys).
  A set keeps its search and up to 500 checked row identities, never prices, offers
  or scores. Every row also keeps a check of its code and structure: "Run and reopen"
  selects a row only when that check matches, because index row IDs are reassigned on
  a rebuild. Anything that does not fit is refused before saving, never cut.
  Selected pack additions are atomic and open `/dashboard/review-order`, with
  server-quoted structures, quantities and approval CSV. Home retains its visited
  workspace until the authenticated layout unmounts; hidden Home must not paginate
  or navigate on another page. Draw loads once and blocks startup autofocus while
  reserving its height.
  Verified compound payments save `compound_orders`, never grant credits. Include
  `shared/compoundPriceBook.js` in server releases. See `docs/COMPOUND-SHOP.md`.
  Price/availability source mapping and the offline weekly stock snapshot tool:
  `docs/STOCK-AVAILABILITY.md`; activating a validated snapshot on the scientific host and configuring the app lookup enables stock checks on search, new quotes and checkout. See `services/owned-search/README.md` for activation and rollback. Live since 2026-11-24 on 84; `stockAvailability.mjs deactivate` is the no-restart rollback, and the weekly timer (`docs/STOCK-AVAILABILITY.md`) must never override a guard or a deactivation.
- DBeaver exposes released pack prices in `pricing.pack_prices`. Refresh the reporting view from the deployed price book on pricing releases (see `services/catalog-sql/README.md`).

- Scientific SQL inspection: `services/catalog-sql/README.md`. The additive
  `pyxis_catalog` schema combines stock views with all RPX/VPX source rows and
  copied vectors. Never ingest these into the legacy public search tables;
  source row numbers and search index IDs differ. This does not switch app search.
  RPX/VPX data and derived search artifacts stay on the scientific data host;
  the staging app reaches its loopback index through the private SSH tunnel.
  Do not leave dataset or dataset-backup copies on the application host.
- Home's compound code filter ignores letter case and whitespace in display codes
  only. Apply it to all loaded SMARTS matches before sorting, CSV and selection.
  Keep code-only sorts independent of descriptor hydration. Run `bun run test:result-views`.
- Home ID/exact/substructure/batch search: `services/owned-search/README.md`.
  Staging and production both use one combined similarity + graph service
  (`services/owned-search/combined.mjs`, scientific host :8276, tunnel 18276;
  app drop-ins set `MACROCYCLE_SEARCH_BASE=<base>`, `OWNED_SEARCH_BASE=<base>/graph`).
  The older shared :8274 macrocycle service is a rollback target only.
  `/api/owned-search` is source-scoped (stock/RPX/VPX/open), capability-gated by
  `/api/owned-search/status`, and never reaches retired supplier routes. Exact is
  canonical isomeric graph equality, not similarity 1.0. Graph screens stay on the
  scientific host; ship `server/utils/ownedSearch.js` with server releases.
  Generic substructure patterns can exceed the 35 s VPX scan budget and must fail
  explicitly, never return a partial scan as complete. Home multi-SMARTS annotation
  and any/all filtering operate on loaded results only, using browser RDKit and
  the supplied labeled 12–69-member preset; they do not scan the full catalog
  or infer a negative match when a structure cannot be evaluated.
- Public stock catalog for the WordPress site: `services/stock-catalog/`, a WordPress
  plugin (`[pyxis_stock_catalog]`). By owner decision it proxies the Asinex stock shop
  API and hotlinks `compounds.asinex.com` images. WordPress-only and not an 84
  artifact; never wire it into the app, where the supplier catalog/shop retirement above still applies.
- WordPress site content (not 84 artifacts). The Insights blog is the theme's
  `pyxis_insights` post type; core `posts` are disabled there.
  `services/learning-center/`: plugin serving `/learning/` (own rewrite rules,
  `glossary` reserved). Activation imports starter articles only for missing
  slugs. Its templates render inside the Timber theme's `base.twig` content block;
  `get_header()` alone loses this theme's real navigation/footer. `services/insights-agent/`: scheduled PubMed → model → Insights
  **draft** agent. Stories require an explicit macrocycle connection in their
  source, lead with that relevance, and use 150–250 words plus an original
  conceptual PNG illustration (inline and featured media). Unreviewed drafts
  never claim human review. It defaults to the direct OmniRoute free API; Claude
  subscription mode is explicit opt-in, never an automatic fallback. Its guard rejects scientific numbers absent from the abstract and any
  links other than the paper and Learning Center pages; citations are generated,
  never written by the model. Keep `WP_STATUS=draft` unless the owner opts in.
- Pyxis SAR Explorer is a separate desktop program (a GPL-licensed, modified DataWarrior
  with Pyxis scaffold/R-group analysis), built and released from its own repository
  `kobimic887/pyxis-sar-explorer`; it is not part of this repo and is not an 84 artifact.
  The app only links to it: `/dashboard/sar-explorer`, out of the menus since 2026-11 (owner) but still reachable by URL (`client/src/pages/dashboard/sar-explorer.jsx`,
  links and installer names in `client/src/utils/sarExplorer.js`). Installer file names
  must match that repository's `pyxis/stable-installer-names.sh`. Buttons download
  the newest release directly (`SAR_EXPLORER_DIRECT_DOWNLOADS`; first release `pyxis-v1.0.0`).
  Switch it off only if the releases are withdrawn, since a direct link is then a 404. Keep the DataWarrior/GPL
  attribution on the page and make no claim that it reproduces another SAR product.
- Scientific API proxy reads must outlast the application inference budget:
  use `deploy/nginx/scientific-timeouts.conf` for the default ten-minute
  docking/folding calls. Workstation DiffDock uses compute1800s/app1860s/
  nginx1920s/browser1980s; use `deploy/nginx/diffdock-timeouts.conf` in exact
  production/staging generation locations. Update built browser artifacts and
  cache identities along with source. The nginx default of 60 seconds cuts off
  valid jobs before the API can answer.
- Client builds write `.br`/`.gz` siblings for `assets/`, `ketcher/static/` and `3dmol/`;
  `server/utils/precompressedAssets.js` serves them and marks hashed `assets/` and
  `ketcher/static/` files immutable (including fonts and small chunks). Ship them with `client/dist`.
- Link Fragments: `docs/LINK-FRAGMENTS.md`, `services/link-fragments/README.md`.
  Owned 3D linker archive/index, matching workers and Python RDKit refinement stay
  on the scientific data host. Two connected V2000 fragments, explicit one-based
  atom selections (original numbering) replacing an implicit or explicit H;
  geometric matching preserves fragment coordinates. Searches are owner-scoped
  background jobs over every pair in a provably safe distance window; only a
  finished full scan is "complete". Optional receptors are validated before search
  and rank every accepted pose by rigid excluded-volume overlaps before RMSD;
  receptor jobs must never use RMSD-only retention pruning; they may skip building
  only placements strictly behind the full K-th receptor key, after every torsion is scored. Private job history is
  a separate bounded SQLite database on the scientific host; interrupted scans
  restore as failed/partial, never complete. MMFF94/UFF refinement keeps uploaded atoms
  fixed and is not MOE refinement, affinity or synthesis scoring. Assembled
  products are discovery-only. History owns saved Linker searches; query deep links
  reopen that exact job. Active scans allow provisional previews; exports and
  refinement require a retained result and a server-confirmed terminal state,
  never a local polling failure. Bulk SDF export is owner-scoped and includes retained original
  products only (maximum 50), with rank/job/result and complete/partial provenance.
  Staging and consumer apps may share the scientific service. An app-only release
  can aggregate older owner-scoped terminal result APIs for bulk export; never
  restart shared science on staging-only authorization.
  Ship `services/link-fragments/sdf.mjs` with the
  application server for input parsing. Refined SDF downloads retain linker IDs,
  source atom mapping and original placement scores; new hydrogens are appended,
  so source atom numbers remain valid. RDKit molblock output alone drops SD tags.
  Optional Duplicate Window (`duplicateWindow` 0.05–5 Å) keeps distinct poses of the
  same stereo product via symmetry-aware unaligned heavy-atom RMSD; it disables
  top-K deferral and is shown only when the service advertises
  `capabilities.duplicateWindow`. It never merges different chemistry.
- Client routes: `client/src/routes.jsx`. Dashboard, Notifications and SAR Explorer are `hideFromMenu`
  (owner request); their routes stay for existing links. Use `API_CONFIG.buildApiUrl()` for `/api/*`
  and `API_CONFIG.buildUrl()` for top-level routes.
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
- Amsterdam box is **compute-only** (docking, DiffDock, conversion, Tanimoto/Postgres,
  GROMACS, ADMET, glioblastoma). It does not receive the application API or MongoDB.
- Full staging at `/staging/` uses `PYXIS_STAGING_MODE=true` and
  `PYXIS_DEMO_MODE=false`. It shares production Atlas, accounts, history, credits,
  orders, and providers. Browser storage is namespaced, but data is not isolated.
  Staging scopes Storage methods on the document's prototype before auth.
  Instance overrides become string keys in Chromium. Use getItem/setItem/removeItem,
  never property access or unprefixed fallbacks for staging sessions.
  See `docs/STAGING.md` and `deploy/staging/README.md`.
- Host identities, release evidence, and backup locations belong in private operator
  records. Read `docs/OPERATIONS.md` before remote work and measure current state.
- `SDF_CONVERTER_URL` has a retired-host fallback in code. Measure the deployed
  environment before changing it; a code default is not deployment policy.
- Root, `client/`, and `server/` keep both Bun and npm lockfiles. After a dependency
  change run `bun run lockfiles:refresh` and commit both families.

## Conditional docs

Read only the entry that matches the task; ordinary edits do not require ops runbooks.

| Task | Read |
| --- | --- |
| Deploy, host identity, rollback, or leftover copies | `docs/OPERATIONS.md`, then the relevant private operator record |
| Compute cutover | `docs/ARRIVAL-RUNBOOK.md` and `docs/BOX-ARCHITECTURE.md` |
| Roadmap or unclear priority | `GOAL.md` |
| Docking | `docs/DOCKING-CONTRACT.md` |
| Staging, demo mode, or folding history | `docs/STAGING.md` and `deploy/staging/README.md` |
| Other documentation | `docs/README.md` |

Use global `graphify` only when `graphify-out/` exists or explicitly requested.
Keep shared docs about maintained behavior; do not append private incident,
account, purchasing, host, or deployment histories. Existing private records are
located through `docs/OPERATIONS.md` and must be checked against current evidence.

## Local development

Start with `git status --short`, then read only the files/docs relevant to the task.
Do not start Mongo to make the app work: application data is Atlas. The legacy
`services:up` command still starts local Mongo; it is not application setup.
`bun run dev` invokes an informational `predev` that never writes configuration
or starts services; `bun run dev:bun` starts both services directly. Use the
approved Atlas configuration. Necessary credential-file edits follow authorized
task scope and protection rules; do not require the user to name filenames.
Frontend-only preview: `bun --cwd=client run dev` (API must be available separately).

## Commands

```bash
bun run dev:bun           # API + Vite; skips informational predev
bun run check             # server compile + client build
bun run lint
bun run test              # server suite
bun run ci                # full gate
bun run test:staging-demo # demo/staging server contract (fixtures, privacy, refusals)
bun run test:staging-simulation # staging Simulation: catalog/search/docking/artifacts against fixture upstreams
bun run test:staging-build # staging client build scoping checks
bun run test:compound-shop   # signed offers, payment retries, orders and cart lifecycle
bun run test:link-fragments  # matching, explicit-H, jobs, refinement (RDKit host), API and UI lifecycle
bun run test:catalog-pricing # supplier retirement, molecule refusal, credit plans + UI
bun run test:sar-explorer   # SAR Explorer download page: links, platform guess, routing, attribution
bun run test:stock-availability # offline CompChem stock availability snapshot: vial sums, guards, reruns
bun run test:macrocycle-index # macrocycle index contract: RDKit parity, format-1/2, count stream
bun run test:count-morgan    # count-Morgan support parity vs RDKit + count Tanimoto/Dice math
bun --cwd=server run test:folding-history # normal-app history, privacy and restart durability
bun --cwd=server run test:compound-searches # Home search history: uniqueness, ownership, 400/503
bun --cwd=server run test:workspace # projects and saved sets: ownership, limits, project deletion
bun run test:workspace-ui    # saved-set payloads against the server validator, reselection, reopen steps
bun run test:result-views    # Home sort/filter/columns, charts/comparisons, annotated reports & privacy
bun --cwd=server run test:owned-search # owned ID/exact/substructure/batch merge + precompressed assets
```

Staging build (never for the live tree): `bun --cwd=client run build:staging`
writes `client/dist` in staging mode — re-run the normal `bun --cwd=client run
build` before packing anything for production.

Pick the smallest convincing check:

- UI / routing: `build` or `check`, nearest `test:*` lifecycle, one real browser path when feasible.
- Server / auth / billing: compile check + nearest focused server test; full server suite when shared middleware changes.
- Branding: include `bun run test:brand`.
- Docking / box: service-level tests plus the real contract verifier in `docs/DOCKING-CONTRACT.md`.
  Replay fixtures are not arrival evidence.
- Shared config / dependency / release boundary: `bun run ci` when justified.

Loose grep and mocked fixtures have produced false confidence here. A build alone
does not prove a dashboard flow.

## Release

Production deploy is manual. Source upload, built `client/dist`, service restart, and
deployed identity are separate — follow the current runbook; do not reconstruct
commands from memory. Pushes run CI and do **not** deploy. After a finished
shippable live-app change that actually runs on 84, **ask** whether to deploy
it unless the user already authorized deployment this turn. Docs, skills, hooks
and agent settings have no live artifact and do not require a deploy question.

Begin remote work with read-only identity, DNS, listener, service, build, and database
checks. On shared hosts, never modify nginx, TLS, DNS, firewall, unrelated apps, or
database volumes unless the user names that action. Kill only measured PIDs or named
units — never broad `pkill`.

## Claude automation

`CLAUDE.md` imports this file. `.claude/skills/` links to `.agents/skills/`;
maintain the source, not a duplicate. The post-edit Biome hook lints only the
changed supported source file, never formats or fixes it, and reports diagnostics
as model context. It does not replace the final focused check and does not catch
shell-based edits. The secret-file hook is an authorization reminder for file
editing tools, not a sandbox; global approval/secrecy rules still apply.

## Skills and subagents

Subagent limits: `~/.codex/AGENTS.md` (Skills, subagents, cheap mode). Use the named skill when the trigger fits.

| Trigger | Use |
|---|---|
| Box arrival, cutover prep, arrival readiness | `pyxis-arrival` |
| Express `/api` routes, auth middleware, credits, proxies, 401/403/502 | `pyxis-api-route` |
| Product behavior / Simulation sources / basket or checkout / the right test harness | `pyxis-feature-slice` |
| Explicit coding-box readiness / bun missing / lockfile or local-mongo confusion | `/pyxis-dev-ready` (user-only; normal startup commands are above) |
| Read-only topology / runbook / deploy-risk / live-identity audit | `pyxis_ops` (Codex) / `pyxis-ops` (Claude) |
| Improvements everywhere / vibe coding / agent setup (in this repo) | `mac-oracleold-sync`. Usual: this repo’s product leftovers **and** AGENTS.md / skills / hooks **and** Mac+151 files that serve medsaas. Not FinSrv product, Hermes, or 83-kill. “Agent setups for everything” also covers globals + `finbs` agent files — how in `~/.codex/AGENTS.md`. A product-only ask stays product-only. Recommend 1–2 per type, then implement. |

Do not spawn `pyxis-ops` for ordinary one-file work.

Deployment history and rollback locations live in private operator records;
`docs/OPERATIONS.md` explains access. Never treat a dated hash as live identity.
