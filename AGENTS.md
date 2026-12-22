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
- Credits are granted server-side from the Stripe webhook, never from the client.
  Credit packs are one-time purchases. Failed metered requests refund.
- Company branding and role checks are server-owned. Do not trust client-only enforcement.
- Tailwind colors come from Material Tailwind: `rose`, `emerald`, `sky`, `violet`
  and all `-950` shades do not exist and compile to nothing. Use `red`, `green`,
  `blue`, `purple` and `-900`.
- MongoDB Atlas is the production application database. Do not replace it with a local dump.
  Pyxis and FinSrv use separate Atlas projects.
- Demo and shared `DEMO_USERNAME` accounts cannot use billing or compound orders (403).
- Missing data or a failed scan is reported as such, never filled from another source
  or shown as complete. Supplier catalog routes stay retired (`503 CATALOG_RETIRED`).
- Searches, folds, saved sets and jobs are private to one user **and** company.

## Read the contract first

These hold the detailed rules and traps. Open the matching file **before** editing
that area, and record new traps there, not here.

| Touching | Read |
| --- | --- |
| Credits, Stripe, signup, demo access, Pyxis Admin | [accounts-billing](docs/contracts/accounts-billing.md) |
| Auth state, sign-out, account switch, browser storage | [client-session](docs/contracts/client-session.md) |
| Home, search sources, result tables, pricing, checkout, orders, History, saved sets, Spotlight | [home-search](docs/contracts/home-search.md) |
| Docking, DiffDock, ADMET, GROMACS, workstation, tunnels, nginx timeouts | [compute](docs/contracts/compute.md) |
| OpenFold3, folding history, protein viewer | [folding](docs/contracts/folding.md) |
| Link Fragments / Scaffolding Hop | [link-fragments](docs/contracts/link-fragments.md) |
| WordPress catalog, Learning Center, Insights, SAR Explorer | [public-site-and-desktop](docs/contracts/public-site-and-desktop.md) |

Packing a server release: also run `grep -rniE '\b(ship|include)\b' docs/contracts`,
which lists the files that must go out together.

**Keep this file under 24 KB.** Codex silently cuts project instructions at 32 KiB;
at 41 KB it had lost the commands, release rules and skills table below.

## Architecture

- Bun workspace: `client/` React 18 + Vite; `server/` Express/Bun API; `services/`
  scientific + MCP; `deploy/` host and box.
- Routes primarily in `server/index.js`; scientific proxies also in
  `server/routes/scientificServices.js`.
- Dashboard URLs are older than their labels: Home is `/dashboard/simulation`, History is
  `/dashboard/controlpanel`, Scaffolding Hop is `/dashboard/link-fragments`. Keep the URLs.
- Client builds write `.br`/`.gz` siblings for `assets/`, `ketcher/static/`, `3dmol/` and `molstar/`;
  `server/utils/precompressedAssets.js` serves them and marks hashed `assets/` and
  `ketcher/static/` files and versioned `molstar/<version>/` files immutable (including fonts and small chunks). Ship them with `client/dist`.
  `compression()` in `server/index.js` encodes other responses over 1 KB, structure downloads included.
- Builds drop Bootstrap selectors whose class word appears nowhere in `client/src`, Material Tailwind
  or ApexCharts (`client/postcss.config.cjs`). Write class names whole, never `btn-${x}`.
- Client routes: `client/src/routes.jsx`. Dashboard, Notifications and SAR Explorer are `hideFromMenu`
  (owner request); their routes stay for existing links. Use `API_CONFIG.buildApiUrl()` for `/api/*`
  and `API_CONFIG.buildUrl()` for top-level routes.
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
bun --cwd=server run test:diffdock # explicit ID vs short SMILES, single input, monthly rollover races, fixture refunds
bun --cwd=server run test:request-path # real server: compression, per-request DB reads, saved-run payloads, indexes
bun --cwd=server run test:folding-history # normal-app history, large compressed saves, privacy and restart durability
bun --cwd=server run test:compound-searches # Home search history: uniqueness, ownership, 400/503
bun --cwd=server run test:password-sessions # password change/reset signs out other devices
bun --cwd=server run test:email-verification # fresh links for old unverified accounts: limits, privacy
bun --cwd=server run test:workspace # projects and saved sets: ownership, limits, project deletion
bun run test:workspace-ui    # saved-set payloads against the server validator, reselection, reopen steps
bun run test:e2e             # main user flows in installed Chrome (E2E_BROWSER picks another) on the built client; run after a build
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
