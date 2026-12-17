# Single-GPU workstation compute preparation

The workstation is a Threadripper 9960X / 64 GB ECC / RTX 5070 Ti 16 GB (Blackwell,
`sm_120`) / 2 TB NVMe tower running bare-metal **Ubuntu 26.04 LTS Server**. It
replaced a retired RTX 3060 under WSL2; the DiffDock image only requires `sm_120`.

Use the standalone [`compose.workstation.yml`](compose.workstation.yml) to prepare CPU Vina,
convertSTR and OSS DiffDock. Folding remains hosted NVIDIA. This is preparation,
not evidence of working GPU inference or permission to change the live application.
The separate `admet-staging` profile is off by default, with no GPU reservation.
Do not target `admet` directly or enable that profile before the
[ADMET go-live checklist](../../services/admet/README.md#staging-go-live-checklist):
its queue is private to staging but its callback changes production-visible records.
Staging-only GROMACS runs CPU-only from the separate
[`compose.gromacs-staging.yml`](compose.gromacs-staging.yml); never add it to this file,
so starting it cannot recreate the serving stack or reserve the GPU.
Run these gates directly in a workstation terminal, or through private SSH for
assisted setup; remote access is optional.
Do not install this scientific toolchain on an ARM laptop or VPS.

## Install Ubuntu from the Pyxis USB

[`usb/build-iso.sh`](usb/build-iso.sh) turns the official Ubuntu Server ISO
(verify it against Ubuntu's `SHA256SUMS`) into an installer with
`/autoinstall.yaml` and a `/pyxis` payload: first-boot setup, `pyxis-check`, and
a `git archive` of `deploy/box`. The password hash and public SSH keys are build
inputs kept outside git. Write the ISO to a USB stick of at least 8 GB.

Why 26.04 and not 22.04: 22.04 only appears as the base of the CUDA *containers*,
which run on any host. 22.04's standard support ends April 2027 and its kernel
predates Zen 5 Threadripper, TRX50 and Blackwell.

On site:

1. Connect Ethernet (either port; DHCP runs on all wired ports). BIOS: keep the default UEFI mode; Secure Boot may stay on.
2. Boot the stick (F12 at the Gigabyte logo) and pick "Try or Install Ubuntu Server".
3. The installer opens its storage screen (everything else is preset). Choose
   **Use an entire disk** and select the **2 TB WD_BLACK SN850X**, never the USB
   stick. Keep the LVM default; first boot grows the root volume to the whole
   disk. Check the disk name and size on the summary, then **Confirm destructive
   action**. There is deliberately no default disk; never add a `storage:`
   default or `autoinstall` to the boot line.
4. It installs user `pyxis`, host `pyxis-box`, OpenSSH (key-only) and reboots.
   Remove the stick when asked.
5. First boot runs `pyxis-firstboot.service` (`/var/log/pyxis-firstboot.log`,
   live: `journalctl -fu pyxis-firstboot`): updates, grows the root volume,
   Docker Engine + Compose, NVIDIA container toolkit, Tailscale, then the NVIDIA
   **`-open`** driver >= 570 (Blackwell has no closed-module support; setup refuses
   otherwise). It reboots up to twice by itself (upgraded kernel, then driver).
   Ubuntu's signed prebuilt modules need no MOK enrollment. Allow 15–30 minutes.
   Without internet it stops; fix the cable and rerun `sudo /opt/pyxis/firstboot.sh`.
   The login banner always shows the current state and the next step.
6. Log in as `pyxis` and run `pyxis-check` (driver, open module, Docker, GPU in a
   CUDA 12.8 container). It should end with `PYXIS CHECK: OK`. The repository
   payload is in `/opt/pyxis/medsaas`.
7. Run `sudo tailscale up --hostname=pyxis-box` and send the printed login link
   to the owner, who approves it from the **Pyxis** Tailscale account (a separate
   tailnet; the box must not join the owner's personal one). That account's admin then sets
   **Disable key expiry** on `pyxis-box` in the Tailscale admin console;
   otherwise remote access silently stops when the node key expires (180 days
   by default) and someone must re-authenticate on site.

`pyxis-check` proves GPU access only. Verify that DiffDock's `torch_cluster` /
`torch_scatter` kernels run on `sm_120` and qualify real inference below.

## Remote access

The box is on the separate Pyxis tailnet, not the personal one that kobivps
uses. Switch the laptop's Tailscale to the Pyxis account, then connect with
`ssh pyxis@pyxis-box` (MagicDNS). The laptop and kobivps public keys were
installed at build time, but kobivps reaches the box only if it joins or is
shared into the Pyxis tailnet; do not move the box into the personal one. SSH
password login (user `pyxis`) is allowed only over Tailscale (owner decision,
added after install as `/etc/ssh/sshd_config.d/90-pyxis-tailscale-password.conf`:
`Match Address 100.64.0.0/10,fd7a:115c:a1e0::/48` → `PasswordAuthentication yes`);
the lab LAN stays key-only. Anyone the box is shared with on Tailscale can try that
password, so keep it strong and rotate it if a share is revoked. Verify the host-key fingerprint on the workstation
(`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`) before first accepting it.
Plain OpenSSH is used, not Tailscale SSH (`--ssh` would intercept port 22 under
tailnet ACLs). Fallbacks: the local console with the `pyxis` password, or OpenSSH
on the lab LAN. Keep private keys on the operator machines. Do not open router
ports or publish compute endpoints to the internet. Passwords/tokens, if needed,
belong in the secure credential prompt.

## Read-only host gate

On the workstation, measure:

```bash
uname -m
free -h
df -h /srv
nvidia-smi --query-gpu=index,name,memory.total,driver_version --format=csv
docker version
docker compose version
```

Confirm the RTX 5070 Ti, available VRAM, compatible NVIDIA driver/container toolkit,
and enough disk for CUDA images and model downloads. No inference capacity or
latency is implied by the model name. Do not change firewall, drivers or unrelated
services as part of this checklist. Start with no concurrent GPU workloads.

## Prepare one service at a time

From the repository root on that host (`/opt/pyxis/medsaas` from the USB payload, or a git checkout):

```bash
sudo install -d -o 10001 -g 10001 -m 0750 /srv/cache
sudo install -d -m 0750 /srv/models/diffdock
docker compose -f deploy/box/compose.workstation.yml config --quiet
docker compose -f deploy/box/compose.workstation.yml build docking
# The USB archive includes deploy/box only. Copy the matching repository
# verifier into scripts/ first if using that archive.
test -s scripts/verify-docking-response.mjs || exit 1
RUN_VINA=1 ./deploy/box/docking/service/test.sh
docker compose -f deploy/box/compose.workstation.yml up -d docking
```

The Vina test performs real RCSB/receptor preparation and docking. Verify its
artifacts using [the docking contract](../../docs/DOCKING-CONTRACT.md), then qualify
scientific pose behavior. `autodock-gpu` remains an unavailable stub.

```bash
docker compose -f deploy/box/compose.workstation.yml build convertstr diffdock
sudo deploy/box/diffdock/fetch-weights.sh /srv/models/diffdock
# Use the image built above (default Compose project "box"). Compose run
# can retain the service's read-only /models mount even with a -v override.
docker run --rm \
  -v /srv/models/diffdock:/models \
  -v "$PWD/deploy/box/diffdock/prepare-embeddings.py:/prepare-embeddings.py:ro" \
  box-diffdock python /prepare-embeddings.py
# Verify the GPU is available inside this exact image and execute a CUDA operation.
docker compose -f deploy/box/compose.workstation.yml run --rm --no-deps diffdock \
  python -c 'import torch; assert torch.cuda.is_available(); x=torch.ones((32,32),device="cuda"); assert (x@x)[0,0].item()==32; print(torch.cuda.get_device_name(0))'
docker compose -f deploy/box/compose.workstation.yml run --rm --no-deps diffdock \
  python -m diffdock_service preflight
docker compose -f deploy/box/compose.workstation.yml up -d convertstr diffdock
```

The one-shot embedding preparation mounts models writable; serving mounts them
read-only. The model fetch checks the pinned archive SHA-256. Never substitute
untrusted checkpoints: the runtime permits legacy checkpoint loading required by
this pinned upstream stack. No request should trigger a fresh model download.

Submit a complete qualified PDB/SDF pair to the loopback generation endpoint,
starting with one pose. The canonical fixture contains a truncated receptor and
cannot qualify inference. Verify positive usable pose count, finite coordinates
and confidences, alignment, elapsed time and GPU peak memory. Check the effective
`DIFFDOCK_NUM_POSES` setting (1–100, default 100) and test that workload after
the one-pose smoke test. Smaller workloads need explicit approval.
The app checks exact real-pose/confidence counts and refunds incomplete or failed
results, even when the provider reports HTTP 200. Do not use a service-side clamp
to substitute fewer poses without matching the application's explicit request.
If the configured poses exceed the service/app budgets, stop before cutover. Agree an explicit
smaller workload or implement a longer-running job flow; do not silently truncate
the request and advertise a complete 100-pose result. Increase requested
poses only after measuring the smaller case. Batch size 2 is a starting setting,
not a guarantee that every receptor fits. Record image digest, dependency versions,
GPU/driver, inputs and measurements privately.

The workstation Compose enables `DIFFDOCK_REQUIRE_CUDA=true`; each inference
proves a CUDA operation before loading models and refuses a lost GPU context.
The wrapper admits one job per process and rejects overlaps with
`503 DIFFDOCK_BUSY` rather than queuing behind a full inference. Qualify this
fast refusal and the next successful request. Request-ID/timing INFO logs must
be visible in container logs; do not log molecular inputs. Health checks assets,
so validate CUDA and real inference separately after driver/GPU/container restarts.
The workstation allows 30 minutes of compute; the matching app, nginx and Home
deadlines are 31, 32 and 33 minutes. Keep these layers coordinated. Sharing the
GPU with interactive workloads can still prevent completion within that budget.

## Search and Link Fragments

Production and staging share the combined search, stock API and
[Link Fragments](link-fragments/pyxis-link-fragments.service) on the workstation.
See [search/README.md](search/README.md) for the layout, RDKit version constraint
and parity check. Each service has its own reverse tunnel to the application host
([tunnels/README.md](tunnels/README.md)).

## Live cutover gate

Ports stay on loopback. Before application traffic, qualify private connectivity
and access controls from the application host, then the actual authenticated
submission, persistence, viewer and failure/refund path. The live gateway timeout
must accommodate measured inference; a process health response is insufficient.
Ask the owner before any change on 84, including tunnels or service settings.
Keep the measured provider endpoint recorded, but do not call an unavailable
provider a working rollback. Restore the previous app configuration on a failed
cutover and report the remaining outage honestly. Stop only these named compute
services if preparation fails; preserve caches and weights for diagnosis.
