# ADMET worker

Background worker that reads compound jobs from a configured MongoDB
collection, predicts ADMET properties, and sends results to the Pyxis API. It
does not expose an HTTP server or require a message broker.

## Job lifecycle

1. Atomically claim an eligible `queued` job and mark it `running`.
2. Send heartbeats while predicting with the selected engine.
3. Deliver `{"admet": ...}` to `PUT /api/simulation/{key}/admet`, authenticated
   with the `x-admet-secret` header.
4. Mark the job `done` after successful delivery, provided the worker still owns it.

Prediction and callback failures retry after a delay, up to three attempts.
Exhausted jobs enter `error`; jobs with no SMILES fail immediately. Stale running
jobs are recovered during polling, with a default heartbeat timeout of 15 minutes.
The platform's `GET /api/rabbitmq/queue-status` route reports queue counts; its
name is retained for compatibility even though storage is MongoDB.

## Configuration

Supply configuration through the worker environment. Use the callback secret of
the intended API only. Neither worker mode has a default collection.

| Variable | Purpose / default |
|---|---|
| `MONGODB_URI` | Required; must include the application's database name |
| `ADMET_JOBS_COLLECTION` | Required on every worker, including `--once`; `admet_jobs_staging` or `admet_jobs` |
| `ADMET_CALLBACK_URL` | Required; application origin for production, origin plus `/staging` for staging. Do not append `/api` |
| `ADMET_CALLBACK_SECRET` | Required; shared secret sent as `x-admet-secret` |
| `ADMET_CLAIM_AVAILABLE_AFTER` | ISO-8601 UTC. Required for `admet_jobs`, optional for staging. Only jobs whose `availableAt` is at or after it are claimable; older or unstamped rows are never touched |
| `ADMET_ENGINE` | `admet-ai` by default; `stub` for deterministic tests |
| `ADMET_POLL_SECONDS` | Idle poll interval; `10` |
| `ADMET_HEARTBEAT_SECONDS` | Heartbeat interval; `30` |
| `ADMET_STALE_AFTER_SECONDS` | Stale-job threshold; `900` |
| `LOG_LEVEL` | `INFO` |

The worker validates required configuration before claiming jobs. The `stub`
engine returns test values and must not be used for scientific results.

The normal API keeps `admet_jobs` when `ADMET_JOBS_COLLECTION` is absent.
Full staging (`PYXIS_STAGING_MODE=true`) requires `admet_jobs_staging`; an
unset or mismatched staging queue disables enqueue and callback writes, not
reads of saved results. Indexes, status, recovery and retries use the selected
collection. Never copy or drain production jobs to test staging.

## Staging go-live checklist

1. **Owner decision before activation:** the authenticated staging `PUT` writes
   `admet` and `lastUpdated` to the shared Atlas `simulation_logs` record by
   `simulationKey`. Production reads that same record: an authorized user can
   see a staging prediction immediately, and a new result can replace an earlier
   one. The production queue is not updated or cancelled. The owner
   approved these shared writes on 2026-12-17. Still obtain a specific test
   simulation and approval for the live steps below before enabling either side.
2. **Atlas:** allow only approved workstation egress and verify TLS and the
   intended database name. Use a dedicated worker identity with `find` and
   `update` only on `admet_jobs_staging`, no production queue or simulation
   access. Verify the grants, not just connectivity. The application creates
   the unique `simulationKey`, claim and stale indexes; confirm all three exist.
3. **Staging API only:** use a protected staging-only `EnvironmentFile` read
   after the shared file, with `ADMET_JOBS_COLLECTION=admet_jobs_staging` and
   a fresh `ADMET_CALLBACK_SECRET` distinct from production. Never edit the
   shared file. Verify full staging mode and the staging admin queue status
   (`/staging/api/rabbitmq/queue-status`): collection `admet_jobs_staging`,
   no unexpected work. An unset server secret returns 503; a wrong or absent
   `x-admet-secret` against a configured API returns 403, never 401.
4. **Workstation:** supply `ADMET_STAGING_MONGODB_URI`,
   `ADMET_STAGING_CALLBACK_SECRET` (same staging-only value) and
   `ADMET_STAGING_CALLBACK_URL=https://<approved-app-host>/staging` privately.
   The [workstation service](../../deploy/box/compose.workstation.yml) pins the
   staging queue, maps these to worker variables and exposes no GPU or port.
   Verify Atlas SRV/TXT and node lookups from the container network using the
   service DNS override `1.1.1.1` (the default resolver failed), then TLS and
   staging routing without redirects. The final URL must be
   `https://<approved-app-host>/staging/api/simulation/{key}/admet`.
   Keep credentials out of logs, rendered Compose output and source control.
5. **Approved trial only:** the `admet-staging` profile is off by default;
   targeting `admet` directly also enables it. Confirm only the approved job is
   eligible, use the real engine, and verify a single claim, successful callback,
   saved result and unchanged production queue before considering continuous use.
   Even `--once` reaps stale jobs and performs real writes.
6. **Rollback:** disable the staging secret and queue in the later staging file
   (do not inherit production values), restart only the staging API and stop the
   `admet` service. Disable the profile, revoke staging worker access and verify
   no more claims or callbacks, 503 for new work and readable saved results.
   Preserve both queues. Stopping the worker does not undo shared results;
   any correction requires a separate owner decision, not a database restore.

## Tests

From the repository root, build and run the lightweight test target:

```bash
docker build --target test -t pyxis-admet-test services/admet
docker run --rm pyxis-admet-test
```

The tests exercise claims, heartbeats, recovery, retry delays, and callbacks with
an in-memory collection and stub predictor. They do not require a running MongoDB,
GPU, or model, and do not validate model accuracy or GPU execution.

## Runtime

The default Docker target builds the CUDA runtime for an x86_64 GPU host:

```bash
docker build -t pyxis-admet services/admet
```

The container entrypoint is `python -m admet_worker`. Adding `--once` processes at
most one eligible job and exits. It uses the configured database and callback, so
this is real job execution, not a dry run.

Keep the two-pass dependency installation in the [Dockerfile](Dockerfile): CUDA
PyTorch is installed before `admet-ai`, then its build tag and target architecture
are checked. Startup logs report whether CUDA is actually available. An image
build alone does not prove the model will run on a GPU.

## Source

| File | Responsibility |
|---|---|
| [queue.py](admet_worker/queue.py) | Claims, heartbeats, completion, retries, and stale-job recovery |
| [predictor.py](admet_worker/predictor.py) | `admet-ai` and stub engines |
| [callback.py](admet_worker/callback.py) | Result delivery to the application API |
| [worker.py](admet_worker/worker.py) | Poll loop and heartbeat thread |
| [__main__.py](admet_worker/__main__.py) | Configuration, logging, and CLI |

## Production worker

Use the separate [production Compose file](../../deploy/box/compose.admet-production.yml)
and profile `admet-production` on the workstation. Set `ADMET_PROD_MONGODB_URI`
for a dedicated identity with only find and update on the application database's
`admet_jobs`, `ADMET_PROD_CALLBACK_URL` to the production HTTPS origin, and
`ADMET_PROD_CALLBACK_SECRET` to a fresh production-only value in a protected
environment file. The application reads its matching `ADMET_CALLBACK_SECRET`
from a production-only drop-in. Keep the shared file and staging worker unchanged.

Before activation verify grants, database and queue indexes, inspect existing
eligible work, and confirm the intended trial. The production worker refuses to start
without `ADMET_PROD_CLAIM_AVAILABLE_AFTER` (maps to `ADMET_CLAIM_AVAILABLE_AFTER`): set
it to an instant after any pre-existing queued work was enqueued so that work is never
claimed. `availableAt` is restamped by new requests, owner resets and retries, so an
owner-confirmed reset (`DELETE /api/simulation/:key/admet`) makes an old row eligible
again. `1970-01-01T00:00:00Z` deliberately re-allows everything.
Keep the service CPU-only. Verify callback delivery and History retrieval before
enabling automatic restart. To roll back, stop just the production worker,
remove its app drop-in, reload systemd and restart only production. Verify
saved results remain readable and new requests report unavailable. Preserve jobs.

History polls with `?readOnly=1` at ten-second intervals for up to five minutes.
Reads never enqueue or revive jobs. Only queued and running states auto-refresh.
