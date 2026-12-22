# Home search, results, orders and saved work

Read before changing Home, stock or macrocycle search, result tables, pricing, checkout, History, saved sets or Spotlight.
Update it in the same change as the behavior. Index: [AGENTS.md](../../AGENTS.md).

- Home (formerly Simulation) is the login destination at `/dashboard/simulation`.
  History (formerly Home) stays at `/dashboard/controlpanel`; Scaffolding Hop
  (formerly Link Fragments) stays at `/dashboard/link-fragments`. Keep these
  existing URLs for saved links. Use the current labels in user-facing navigation.
  History loads simulation logs independently of the activity feed. Filter the
  latest 500 before rendering batches of 25. CSV includes all matches.
  Find & price queues one molecule for Home and never runs a search. Use Stock
  similarity because restoring unsupported Exact disables Search. Users can
  select Exact when available. Similarity does not establish identity or price.
  Let users choose a batch member, copy full SMILES and preview on demand.
  Missing or unreadable structures have no actions.
  "Refresh all" in the Past simulations menu sends `HISTORY_REFRESH_EVENT`
  (`client/src/utils/simulationHistory.js`); a new History section must listen for it.
  Old rows stay visible while it runs, and an open project form blocks the reload of
  projects, because summaries would drop the unsaved text. The simulation filter comes
  back on Back only: it can be a structure, so it stays in memory for that session and
  never goes in the URL or browser storage.
- Simulation sources (catalog, stock, macrocycles, open compounds), pricing and
  checkout: read [the search/checkout contract](../../.agents/skills/pyxis-feature-slice/references/search-and-checkout.md)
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
  Result selection never overwrites query text; docking uses one selected row, with
  query fallback only when none are selected and explicit DiffDock ligand precedence.
  Home query controls and result tables live in `client/src/pages/dashboard/simulation/`.
  Keep Home and the dashboard shell free of eager Material Tailwind imports.
  Structure previews and the SMARTS worker load the same pinned client RDKit
  on demand via `client/src/utils/rdkitLoader.js`. A running search is that demand: Home starts the
  download when the search starts, never on mount. Ship both hashed JS and WASM
  with the frontend. Structure previews depict exact SMILES with browser RDKit. Checkout currency is
  automatic from the browser time zone (EU pays EUR, others USD). Stock uses
  Dmitry’s December 2025 USD list (1–10 tier, not LAS / LAS / PRO). Macrocycles
  use the Pyxis EUR workbook’s 1–3 tier; smallvirtual uses VPX. Convert only
  the other currency at the fixed rate per pack. A checkout key never switches
  currency and each order allows at most three distinct compounds. Shipping is
  included. Review order submits to `/api/compound-shop/checkout/manual`.
  Only a submission disables the cart and address fields; a re-quote must not, or
  changing a quantity drops keyboard focus. A reply that is not JSON (gateway page,
  dropped body) must say the order was not confirmed and keep the cart.
  Signup addresses are optional private defaults from `/api/compound-shop/addresses`.
  Pyxis Admin can PATCH `/api/pyxis-admin/accounts/:userId/profile` with
  `profileVersion` to change customer contact details and either address default.
  PATCH `/api/pyxis-admin/orders/:orderId/addresses` requires `addressVersion`
  and both addresses for one submitted manual or paid order. Keep these writes
  separate and exclude them from access history. Ship `server/routes/pyxisAdmin.js`
  and `server/utils/{customerSignup,orderAddresses,pyxisAdmin}.js` together.
  Manual orders keep both addresses and amounts with status `submitted`, never
  paid. Staff can also record unpriced orders under Pyxis Admin → account → Orders.
  Compound orders loads 50 at a time. GET `/api/compound-shop/orders` returns `orders`
  and `nextCursor`; `?before=<nextCursor>` returns the next older page, and a null cursor
  is the end. The cursor is an order ID, always looked up with `orderReader(user)`: another
  buyer's, unknown and malformed cursors get the same `400 SHOP_INVALID_CURSOR`, never the
  first page. Sort by `createdAt` and `_id` together, or orders sharing a time are skipped
  at a page boundary. Payment checks refresh the first page and keep opened older pages;
  Refresh orders starts again at the newest (`client/src/utils/orderHistory.js`). Ship
  `server/routes/compoundShop.js` with `server/utils/compoundShopOrders.js`.
  Order again (`client/src/utils/orderAgain.js`) turns a past order into fresh signed
  offers through `/api/owned-search` `mode=id`, one request per collection, then opens
  review. Saved orders hold no offer; never rebuild one from an order. Match code and
  RDKit-canonical structure, not SMILES text: macrocycle similarity returns canonical
  SMILES, ID lookup returns the source text. For the same reason `/quote` refuses one
  compound under two spellings, so such a line is reported and not added. Existing cart
  lines are never removed. `test:catalog-ui` runs `scripts/check-order-again.mjs`.
  Preserve existing Stripe checkout for card clients. Ship `server/utils/orderAddresses.js`.
  Run `bun run test:compound-shop` and both Pyxis Admin suites.
  Home starts loading alongside the authenticated dashboard only on Home entry.
  Keep Material Tailwind out of History, Plans & Credits, Literature, Deep Similarity and
  SAR Explorer (look-alike field and spinner: `client/src/components/plainControls.jsx`) and dashboard UI dependencies out of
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
  SMARTS, docking, orders, and saved sets. A failed next page keeps its retry button
  and stops scroll from repeating it; it is not the end of the results. Report drafts stay in memory only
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
- Per page never discards a search: its rows stay and the next page uses the new size.
  Load more and the open-compound downloads follow the query and method that produced
  the rows (`lastSearchQueryRef`, `lastOpenMethodRef`), not later form edits.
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
- Stock substructure uses a 1-second ordered scan then, on timeout, a fresh
  18-second indexed query. Never merge partial scans. Preserve timeout guidance
  through the provider 503 → app 502 response and do not retry JSON failures.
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
- Home accepts pasted lines, tabs or commas in the code filter. Multiple codes replace the filter and match exact normalized display codes. A single code retains substring search. Listed codes absent from the loaded rows are named under the toolbar.
- Copy selected takes codes or SMILES in loaded order, including hidden checks and duplicates. It reports skipped values and never copies synthetic row labels.
- Download .smi follows the same shown indices as CSV, without descriptor work. It writes supplied single-token SMILES and optional tab-separated display codes, reporting omitted rows. No structure validation or conversion is implied.
