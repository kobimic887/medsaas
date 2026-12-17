# Staging deployment

The full `/staging/` application uses a separate process and frontend build, but shares
production accounts, Atlas data, history, credits, orders, Stripe and scientific providers.
**Staging actions can change real production data and balances.** Separate browser storage
and a different URL do not make it a sandbox.

See [the staging contract](../../docs/STAGING.md) for behavior and [operations](../../docs/OPERATIONS.md)
for host paths, deployed identities and release-specific rollback records.

## Assets in this directory

| Asset | Purpose |
|---|---|
| `pyxis-web-staging-full.service` | Full application with staging mode and demo mode disabled |
| `pyxis-macrocycle-search-staging.service`, `pyxis-macrocycle-search-tunnel.service`, `10-macrocycle-search.conf` | Index on the scientific data host, private SSH transport, staging application URL |
| `pyxis-open-compounds-ai-proxy.service`, `pyxis-open-compounds-ai-tunnel.service` | Restricted AI bridge and its transport |
| `pyxis-link-fragments-staging.service`, `pyxis-link-fragments-tunnel.service`, `20-link-fragments.conf` | Owned 3D linker index, private transport and staging application URL |
| `97-workstation-convertstr.conf`, `pyxis-staging-convertstr.env` | Staging-only SMILES-to-SDF conversion through the [workstation tunnel](../box/tunnels/README.md); production keeps its local converter |
| `98-workstation-gromacs.conf`, `pyxis-staging-gromacs.env.example` | Staging-only CPU GROMACS through the workstation tunnel on 18003; the real env file holds a fresh secret and is never committed |
| `owned-search/pyxis-search-staging.service`, `owned-search/50-combined-search.conf` | Staging-only combined similarity and graph search on 8276, behind the existing 18276 tunnel; replaces the two owned units and the 18280 tunnel. The old owned units stay in this directory for rollback |
| `nginx-staging.conf` | `/staging/` proxy configuration |
| `pyxis-web-staging.service`, `env.server.template` | Older isolated demo assets |

Unit files contain installation-specific values. Review the intended service, paths,
environment and access boundaries before installing or changing them. Keep credentials
in operator-managed configuration and out of source archives and command output.

For convertSTR, compare valid and invalid conversions through loopback port 18001
with the local converter on 8001 before switching. Install the override file at
`/etc/pyxis-staging-convertstr.env` and the drop-in only under
`/etc/systemd/system/pyxis-web-staging.service.d/`. The shared `EnvironmentFile`
overrides `Environment=`, so the staging file must be read last. Reload systemd,
restart only `pyxis-web-staging` and check its effective `SDF_CONVERTER_URL`,
conversion and database health. To revert, remove the drop-in, reload systemd
and restart staging only. Verify port 8001 is back in use before retiring the tunnel.

For GROMACS, start the workstation service from
[`compose.gromacs-staging.yml`](../box/compose.gromacs-staging.yml) with a private 0600
env file (image tag and secret), confirm `/health`, a 401 without the secret and the
four templates on loopback 8003, then allow 127.0.0.1:18003 in both the app host's
`PermitListen` and the tunnel key's `permitlisten`, validate `sshd -t`, reload ssh and
start `pyxis-tunnel@gromacs`. Install `/etc/pyxis-staging-gromacs.env` (root, 0600, same
secret) and the 98 drop-in, reload systemd and restart staging only. Unauthenticated
`/api/gromacs/*` must return 401; a session-backed round trip (upload, `editconf`,
job status, download, delete) proves the proxy. `/api/platform/health` also requires a
session. To revert, remove the drop-in, reload systemd and restart staging only (the
pages return 503 not configured); then stop the tunnel and the container. Keep the
`pyxis-gromacs-staging-data` volume unless deleting user workspaces is approved.

## Build and verify

From the repository root:

```bash
bun --cwd=client run build:staging
bun run test:staging-build
```

The build uses `/staging/` asset URLs and writes `client/dist`. After packaging the staging
artifact, restore the normal local build with `bun --cwd=client run build` before preparing
a consumer release. A normal bundle must not be installed as the staging bundle.

Run the focused server/lifecycle checks for the changed surface. After an approved release,
check process health and `/api/staging/status`; full staging must report `demo:false` and
`sharedProductionData:true`. Check sign-in, existing history, source availability and the
changed user flow. Verify the consumer service and bundle remain unchanged. Do not treat
these checks as proof of payment completion or a paid scientific request.

RPX/VPX PostgreSQL records and the derived search index belong on the scientific
data host, not the application host. Install the macrocycle index and tunnel units
on the data host; the application drop-in targets only the forwarded loopback
listener. The application host retains no dataset or dataset-backup copies.
The existing SSH transport must already have authorized access; these units do
not distribute keys or open a public database/search port.

For a format-2 macrocycle index, deploy the complete `.fpb`, `.rows.csv`, `.cnt` and
`.manifest.json` artifact set. Missing count files make the dataset unavailable. Format-1
indexes remain valid and advertise binary Tanimoto only. Preserve the existing index for
UI-only changes; use the matching prior index when rolling back an index-format change.
Keep source/index rollback copies on the data host or in the private operator
archive, not on the application host. A transport failure reports unavailable;
it must not fall back to a supplier or an application-host dataset.

## Recovery

Link Fragments source archives and SQLite indexes follow the same scientific-host
boundary. The application needs only its input parser and the forwarded loopback URL.
The linker service persists bounded, owner-scoped search history on the scientific
host. A restart preserves saved inputs and results; interrupted scans remain partial
and are marked failed. It needs Python RDKit for refinement. Review `docs/LINK-FRAGMENTS.md` for supported
inputs, job semantics and score limits.
The consumer app can use the same linker service/tunnel as staging. A unit named
staging is therefore not proof of isolation: measure both application endpoints
before a scientific restart. The app's bulk export can aggregate older owner-scoped
terminal job/detail APIs without a scientific release. Staging-only approval does
not authorize interrupting that shared service.

Use the snapshot recorded for the specific release. Restore only the affected staging
source/bundle, service configuration and, when necessary, matching search artifacts.
Restart only the affected staging services. Do not restore shared Mongo records, alter
production credentials or replace the consumer bundle as a side effect of code recovery.

The older demo mode uses separate signing configuration, in-process history and fixtures,
and refuses checkout. Restoring it is a deliberate mode change, not a routine full-staging
rollback. Older demo teardown procedures remove the staging route and tree; they are not
a substitute for restoring a full-staging release. Use the procedure matched to the intended
mode and verify `/api/staging/status` afterward.

When backing up an nginx configuration reached through a `sites-enabled` symlink, preserve
the target file's contents. Copying the symlink alone does not preserve the previous config.
