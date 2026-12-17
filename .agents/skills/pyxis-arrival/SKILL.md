---
name: pyxis-arrival
description: Prepare, audit, execute, or resume the Pyxis Amsterdam GPU-box arrival and compute-service cutover. Use when the box arrived, box day, arrival day, docking cutover, DiffDock cutover, Tanimoto migration, convertSTR move, arrival readiness, or rollback is mentioned. Routes the agent through the measured pre- or post-DNS runbook without changing application/Mongo placement.
---

# Pyxis arrival

The compute box hosts scientific services only. The application API and MongoDB
Atlas stay separate. Current host identities and rollback records are private;
read `docs/OPERATIONS.md` to locate them and confirm operational facts read-only.

## Establish the mode

1. Inspect `git status`; read `GOAL.md` only when product priorities are relevant.
2. Resolve `app.pyxis-discovery.com`; do not infer the live application host from an old prompt.
3. Read `docs/OPERATIONS.md`, the relevant private operator record, and `AGENTS.md`.
   Historical records provide context; measured state determines the current target.
4. Read `docs/ARRIVAL-RUNBOOK.md`, `docs/BOX-ARCHITECTURE.md`, and the specific service contract.
5. Summarize the measured host roles, approved scope, next gate, rollback, and stop condition before
   any mutation.

## Execute safely

- Ask once for genuinely missing access or operational inputs. Receive secrets through configured
  auth or secure prompts; never echo or persist them.
- Probe DNS, host identity, architecture, GPUs, listeners, services, disk/RAM, network reachability,
  database access, and deployed build identity read-only first.
- Keep the application API and MongoDB Atlas off the compute box.
- The single-GPU workstation (RTX 5070 Ti on Ubuntu 26.04 Server, installed from the
  `deploy/box/usb/` autoinstall USB) uses `deploy/box/compose.workstation.yml` and
  `deploy/box/WORKSTATION.md`; prepare both DiffDock and ESM2 embedding weights.
  Upstream YAML overrides CLI flags, so retain the adapter's effective request YAML.
  Docker builds have no GPU: inspect compiled architecture metadata at build time,
  then prove a real CUDA operation and inference at runtime. Enable the
  workstation's `DIFFDOCK_REQUIRE_CUDA=true` guard in the inference
  process; it must refuse lost CUDA rather than fall back to CPU. Qualify the
  single-slot busy response and request-process-group deadline cleanup too.
  INFO request logs must be enabled without logging molecular bodies. A stalled
  guarded inference can expose its Python
  stack via `SIGUSR1` to the exact measured request child PID, never a broad signal.
  Use the standalone Docker command in WORKSTATION.md for writable ESM preparation;
  Compose can retain the read-only serving mount. The USB archive also needs
  `scripts/verify-docking-response.mjs` from the matching checkout for Vina tests.
  Stock search uses the native PostgreSQL database via the API container's host
  gateway. Keep the Docker database stopped, verify `stockIdLookup` after restores,
  and rerun `deploy/box/search/parity.py` against both services.
  From the application host, confirm the five shared tunnels and staging-only
  convertSTR in `deploy/box/tunnels/README.md`. Inspect systemd EnvironmentFile sources before changing stock
  similarity. Staging can read the live environment file. Keep only one weekly
  refresh timer active and reconcile Link Fragments history before any rollback.
  ESM preparation verifies pinned artifact hashes before deserialization. An approved smaller
  workload requires matching app `DIFFDOCK_NUM_POSES`, never a silent service cap.
  The shared-workstation DiffDock deadlines are compute1800s/app1860s/
  exact nginx location1920s/browser1980s. Keep the other scientific budgets
  independent and requalify completion after changing the GPU workload.
- Bring up and validate one compute service at a time. Use real request/response contract evidence;
  replay fixtures alone are insufficient.
- Repoint one production path at a time and retain the measured, supported previous
  service endpoint as rollback. Asinex scientific compute remains supported until
  a replacement passes real inference and browser qualification. Do not retire the
  current provider merely because migration is planned. If it is unavailable,
  establish a recovery plan before cutover; never claim an outage endpoint works.
- Verify credit consumption/refund behavior and the actual user path after each relevant cutover.
- Change shared Atlas company configuration only within the approved cutover. Apply
  host-local environment changes on the measured application host.
- Keep source datasets, containers, and volumes intact until all service gates pass
  and cleanup of the named resources is explicitly authorized. Do not start local Mongo.

## Stop instead of improvising

Stop and report evidence when DNS/host roles are unexpected, database access fails, the GPU or
network does not meet the runbook, a service fails its real contract, the Tanimoto dataset count is
wrong, or the next action would delete data, alter DNS/network policy, or affect an unrelated service.

Do not blindly run the historical port swap. Do not rearchitect arrival day. The success condition is
a measured, reversible compute cutover with the existing user experience intact.
