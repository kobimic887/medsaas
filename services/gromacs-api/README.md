# GROMACS API

Authenticated, multi-user FastAPI wrapper for validated GROMACS molecular-dynamics
workflows, private per-user workspaces, size-limited file uploads, and single-job
background execution. The Docker image includes a CUDA-enabled GROMACS build.

All endpoints except `/` and `/health` require the shared service secret header
`X-Gromacs-Secret` (configured via `GROMACS_API_SECRET`). Open CORS and generic
`/gromacs/execute*` command endpoints are removed. Keep direct access local or
behind the authenticated Pyxis application proxy (`server/routes/scientificServices.js`),
which derives `X-Pyxis-Owner` from the verified `(companyId, username)` session.

## Run on a GPU development host

The [Dockerfile](Dockerfile) targets x86_64, CUDA 12.8, and `sm_120`. Build on a
compatible host with Docker; running with `--gpus all` requires NVIDIA container
support and compatible hardware.

From the repository root:

```bash
docker build -t pyxis-gromacs services/gromacs-api
docker run --rm --gpus all \
  -p 127.0.0.1:8000:8000 \
  -e GROMACS_API_SECRET='replace-with-shared-secret' \
  -v pyxis-gromacs-data:/data \
  pyxis-gromacs
```

Use a persistent volume for private workspaces (`$WORK_DIR/workspaces/<owner>`),
job metadata (`.jobs.json`), job logs (`.job_logs/`), and read-only MDP templates
(`.templates/`). The image provides templates in `/data/.templates`; a bind mount
over `/data` hides them unless that directory is populated in the mount.

`GET /health` reports service availability and current `busy` state without
blocking while a simulation is running.

## Example workflow

All workflow endpoints accept **validated JSON request bodies** (never query
parameters), and every file, job, and workflow operation requires both
`X-Gromacs-Secret` and a 64-hex-character `X-Pyxis-Owner` workspace key.

```bash
OWNER="$(printf 'gromacs\0company-a\0alice' | shasum -a 256 | awk '{print $1}')"

curl --fail-with-body http://127.0.0.1:8000/files/upload \
  -H "X-Gromacs-Secret: $GROMACS_API_SECRET" \
  -H "X-Pyxis-Owner: $OWNER" \
  -F 'file=@protein.pdb'

curl --fail-with-body -X POST http://127.0.0.1:8000/workflows/pdb2gmx \
  -H "Content-Type: application/json" \
  -H "X-Gromacs-Secret: $GROMACS_API_SECRET" \
  -H "X-Pyxis-Owner: $OWNER" \
  -d '{"pdb_file":"protein.pdb","force_field":"oplsaa","water":"spce","output_prefix":"processed","ignh":true}'
```

Use the returned `job_id` to poll `GET /jobs/{job_id}` (the dashboard page polls
automatically and stops when the job finishes or the page closes). While one job
is active, overlapping workflow submissions receive `503 GROMACS_BUSY` with
`Retry-After: 5` while `/health`, `/info`, and status/log reads remain responsive.
After the job completes, download outputs from `/files/download/processed.gro`
and `/files/download/processed.top`, or inspect `GET /jobs/{job_id}/logs`.

## API areas

| Path family | Purpose |
|---|---|
| `/health`, `/` | Unauthenticated liveness and busy status probe |
| `/info`, `/metrics`, `/gromacs/version` | Service configuration, resource usage, and GROMACS version (secret required) |
| `/files/*` | Owner-scoped size-limited upload, list, view, download, and delete inside the caller's private workspace (rejects `..`, absolute paths, hidden paths, leading `-`, and symlinks) |
| `/workflows/*` | Validated JSON workflows: `pdb2gmx`, `editconf`, `solvate`, `genion`, `grompp`, `mdrun`, `energy`, `trjconv` |
| `/jobs/*` | Owner-scoped job listing, status, logs, cancel, and delete |
| `/templates/*` | Read-only MDP template list/read and copy into the caller's workspace |

Included MDP templates cover energy minimization (`em.mdp`), NVT (`nvt.mdp`),
NPT (`npt.mdp`), and production dynamics (`md.mdp`). Review their parameters for
the intended simulation before use.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `GROMACS_API_SECRET` | *(required)* | Shared secret required in `X-Gromacs-Secret` (fails closed with `503` when unset) |
| `WORK_DIR` | `/data` | Private workspaces (`workspaces/<owner>`), `.jobs.json`, `.job_logs`, and `.templates` |
| `MAX_UPLOAD_SIZE` | `26214400` (25 MB) | Maximum upload size in bytes (enforced while streaming; excess returns `413`) |
| `JOB_TIMEOUT` | `3600` | Command timeout in seconds |
| `GMX_BIN` | `gmx` | GROMACS executable path (overridable for testing) |

The application server (`server/routes/scientificServices.js`) requires
`GROMACS_API_BASE` and `GROMACS_API_SECRET` (and optionally
`GROMACS_MAX_UPLOAD_BYTES`, default 25 MB).

For development with an existing Python environment and GROMACS installation,
run `python app.py` from this directory after installing [requirements.txt](requirements.txt)
with `GROMACS_API_SECRET` set. `gmx` must be on `PATH` and `WORK_DIR` must be
writable. The API implementation is in [app.py](app.py) and its unit tests are in
[test_app.py](test_app.py).
