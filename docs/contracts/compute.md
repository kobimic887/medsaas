# Compute services

Read before changing docking, DiffDock, ADMET, GROMACS, the workstation, tunnels or proxy timeouts.
Update it in the same change as the behavior. Index: [AGENTS.md](../../AGENTS.md).

- History checks saved ADMET results with `?readOnly=1` after ownership checks.
  Poll only queued/running jobs. Manual jobs use the owned simulation's stored
  inputs. Production uses `deploy/box/compose.admet-production.yml` with its
  own restricted queue identity and secret (see `services/admet/README.md`). Its worker refuses to start without `ADMET_CLAIM_AVAILABLE_AFTER` and never claims queued rows stamped before it (the September legacy job stays untouched).
  Never enqueue work on refresh. Ship `server/utils/dockingArtifacts.js` with
  the server and demo router. Ligand identifiers are case-sensitive and viewer
  results must keep the submitted receptor even when the form changes.
- Home fetches the viewer page chunk and the two versioned `molstar/<version>/` files
  while a docking or DiffDock request runs, never on page load. Upgrade steps:
  [KNOWN-BROWSER-ISSUES](../KNOWN-BROWSER-ISSUES.md#molstar-files-and-upgrades).
- Mol* logs a failed download or parse and resolves normally. `client/public/molstar/index.html`
  loads receptors and files through `requireNewStructure`, or an empty view reads as loaded.
- `simulation_logs` needs an index for every ownership branch of `buildTenantFilter`;
  one missing branch scans the whole collection. Keep `SIMULATION_LOG_INDEXES` in
  `server/utils/simulationLogs.js` in step with it and ship it with `server/index.js`.
  Startup creates them additively and continues if one fails. Database reads of saved
  runs must project the fields they need, since each run holds a full receptor.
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
  an unconfigured pipeline as a queued prediction that will finish.
  Register the secret-authenticated ADMET callback PUT before the session-protected
  `/api` scientific router; the worker has no browser session. A bad callback
  secret is 403. Only the production API defaults to `admet_jobs`; workers require
  explicit `ADMET_JOBS_COLLECTION`. Full staging requires `admet_jobs_staging`,
  a staging-only secret and `/staging` callback base. Queue isolation does not
  isolate `simulation_logs.admet`; follow the [owner gate](../../services/admet/README.md#staging-go-live-checklist)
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
- Scientific API proxy reads must outlast the application inference budget:
  use `deploy/nginx/scientific-timeouts.conf` for the default ten-minute
  docking/folding calls. Workstation DiffDock uses compute1800s/app1860s/
  nginx1920s/browser1980s; use `deploy/nginx/diffdock-timeouts.conf` in exact
  production/staging generation locations. Update built browser artifacts and
  cache identities along with source. The nginx default of 60 seconds cuts off
  valid jobs before the API can answer.

- MOLMIM shows missing structures explicitly. Its local .smi download includes
  only returned SMILES in result order, preserving duplicates and stereochemistry.
- `/api/simulation` runs one identical dock (company, PDB ID, SMILES) at a time per process, so
  a double submit waits and gets the saved result without a second charge. The company's
  monthly run is reserved before docking (`reserveCompanyRun`) and released on failure.
  Reset monthly usage only if the stored month still matches the original read.
  A late reset can otherwise erase a simultaneous reservation. Reload on conflict.
  Look up the saved result before checking the cap: reopening a finished dock is free at the cap.

### Local structure rendering

Molecule Viewer waits for the shared local RDKit loader on Visualize and offers
Retry on failure. The pinned minimal build supplies 2D molblock coordinates for
SMILES, not 3D conformers. Preserve coordinates from imported docking poses.
Docking and Generate Molecules use CompoundStructure for local 2D previews.
Never send a SMILES, name or ligand ID to a public resolver to fill a missing
preview. Show unavailable if no structure can be drawn. Run
`bun run test:molecule-viewer` and `bun run test:viewer-handoff`.

- Home submits one molecule per docking request. Multiple selected rows must
  never become a joined string. Reject lists before charging. An explicit
  DiffDock ID overrides selection. Send `ligandKind: 'id'` for that field and
  `'smiles'` for query/selection regardless of length. Only old callers
  without a kind use the length heuristic. Test with `test:simulation-search`
  and server `test:diffdock` and `test:request-path` against fixtures.
