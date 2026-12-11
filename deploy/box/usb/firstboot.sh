#!/usr/bin/env bash
# Pyxis workstation first-boot setup. Runs from pyxis-firstboot.service until it
# succeeds; safe to rerun by hand: sudo /opt/pyxis/firstboot.sh
#
# Installs: NVIDIA open driver (RTX 50 / Blackwell needs -open; the closed
# kernel modules cannot drive it), Docker Engine + Compose, NVIDIA container
# toolkit, Tailscale (not logged in), and unpacks the deploy/box payload into
# /opt/pyxis/medsaas. Reboots at most twice: into an upgraded kernel, then to
# load the new driver.
set -Eeuo pipefail

STATE=/var/lib/pyxis-firstboot
LOG=/var/log/pyxis-firstboot.log
PAYLOAD=/opt/pyxis
USER_NAME=pyxis
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
# Wait for unattended-upgrades instead of failing on the dpkg lock.
APT=(apt-get -y -o DPkg::Lock::Timeout=900 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)

[ "$(id -u)" -eq 0 ] || { echo "run as root: sudo $0" >&2; exit 1; }
mkdir -p "$STATE"
exec > >(tee -a "$LOG") 2>&1
echo "== pyxis firstboot $(date -Is)"
trap 'echo "!! pyxis firstboot failed at line $LINENO; log: $LOG. Fix the cause, then: sudo $0" >&2' ERR

if [ -f "$STATE/done" ]; then
  echo "already complete; run pyxis-check to verify"
  exit 0
fi

wait_for_network() {
  for _ in $(seq 1 60); do
    # Not archive.ubuntu.com: it answers bare page requests with 403 from some networks.
    if curl -fs -o /dev/null --max-time 10 http://connectivity-check.ubuntu.com/ \
      || curl -fs -o /dev/null --max-time 10 https://download.docker.com/; then return 0; fi
    sleep 10
  done
  echo "no internet after 10 minutes: plug in Ethernet, then: sudo $0" >&2
  return 1
}

wait_dpkg_lock() { # ubuntu-drivers calls apt-get without a lock timeout
  for _ in $(seq 1 180); do
    fuser /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock >/dev/null 2>&1 || return 0
    sleep 5
  done
}

apt_repo_key() { # url dest
  curl -fsSL "$1" -o "$2.tmp" && mv "$2.tmp" "$2" && chmod 0644 "$2"
}

wait_for_network
. /etc/os-release
CODENAME="$VERSION_CODENAME"

"${APT[@]}" update
"${APT[@]}" full-upgrade
"${APT[@]}" install ca-certificates curl gnupg git jq htop pciutils ubuntu-drivers-common

# --- Docker Engine (official repo) ---
install -m 0755 -d /etc/apt/keyrings
apt_repo_key https://download.docker.com/linux/ubuntu/gpg /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $CODENAME stable" \
  > /etc/apt/sources.list.d/docker.list

# --- NVIDIA container toolkit (distro-agnostic repo) ---
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey \
  | gpg --batch --yes --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
curl -fsSL https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
  | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' \
  > /etc/apt/sources.list.d/nvidia-container-toolkit.list

# --- Tailscale (installed only; joining the tailnet is a separate, explicit step) ---
apt_repo_key "https://pkgs.tailscale.com/stable/ubuntu/$CODENAME.noarmor.gpg" /usr/share/keyrings/tailscale-archive-keyring.gpg
curl -fsSL "https://pkgs.tailscale.com/stable/ubuntu/$CODENAME.tailscale-keyring.list" \
  > /etc/apt/sources.list.d/tailscale.list

"${APT[@]}" update
"${APT[@]}" install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin \
  nvidia-container-toolkit tailscale
nvidia-ctk runtime configure --runtime=docker
# Bounded container logs: the json-file default grows without limit.
python3 - <<'PY'
import json
p = "/etc/docker/daemon.json"
d = json.load(open(p))
d["log-driver"] = "json-file"
d["log-opts"] = {"max-size": "50m", "max-file": "5"}
open(p, "w").write(json.dumps(d, indent=4) + "\n")
PY
# A background NVIDIA library update breaks NVML in running GPU containers until
# reboot, and a kernel without its matching prebuilt NVIDIA module boots without
# the GPU. Those are updated by hand (apt full-upgrade, reboot, pyxis-check).
cat > /etc/apt/apt.conf.d/51pyxis-unattended <<'CONF'
// pyxis-box: NVIDIA driver, container toolkit and kernel are updated manually
// (sudo apt full-upgrade && sudo reboot, then pyxis-check). Patterns are regexes.
Unattended-Upgrade::Package-Blacklist {
    "^nvidia-";
    "^libnvidia-";
    "^linux-";
    "^xserver-xorg-video-nvidia";
};
CONF
systemctl enable --now docker
systemctl restart docker
usermod -aG docker "$USER_NAME"

# --- Grow Ubuntu's guided LVM root (it leaves most of the disk unallocated) ---
root_src="$(findmnt -n -o SOURCE /)"
if lvs "$root_src" >/dev/null 2>&1; then
  vg="$(lvs --noheadings -o vg_name "$root_src" | tr -d ' ')"
  if [ "$(vgs --noheadings -o vg_free_count "$vg" | tr -d ' ')" -gt 0 ]; then
    echo "growing $root_src to the whole volume group $vg"
    lvextend -r -l +100%FREE "$root_src"
  fi
fi

# --- Service directories and repository payload ---
install -d -o 10001 -g 10001 -m 0750 /srv/cache
install -d -m 0750 /srv/models/diffdock
if [ -f "$PAYLOAD/medsaas-box.tar" ] && [ ! -d "$PAYLOAD/medsaas/deploy" ]; then
  install -d -o "$USER_NAME" -g "$USER_NAME" "$PAYLOAD/medsaas"
  tar -xf "$PAYLOAD/medsaas-box.tar" -C "$PAYLOAD/medsaas"
  chown -R "$USER_NAME:$USER_NAME" "$PAYLOAD/medsaas"
fi

# --- NVIDIA open driver (signed prebuilt modules: no Secure Boot MOK step) ---
need_reboot=0
if ! nvidia-smi >/dev/null 2>&1; then
  if ! grep -qi 'VGA.*NVIDIA\|3D.*NVIDIA' <<<"$(lspci -nn)"; then
    echo "no NVIDIA GPU visible on PCI; check the card and power cables" >&2
    exit 1
  fi
  # Boot the newest kernel first so the signed prebuilt modules match it.
  if [ -f /var/run/reboot-required ] && [ ! -f "$STATE/rebooted-for-upgrade" ]; then
    touch "$STATE/rebooted-for-upgrade"
    echo "rebooting into the upgraded kernel before installing the NVIDIA driver"
    systemctl --no-block reboot
    exit 0
  fi
  # Prefer Ubuntu's recommended driver when it is -open; otherwise the newest
  # desktop -open driver >= 570 (the first series supporting RTX 50).
  rec="$(ubuntu-drivers list --recommended 2>/dev/null | grep -oE '^nvidia-driver-[0-9]+-open( |,|$)' | tr -d ' ,' | head -n1 || true)"
  if [ -z "$rec" ]; then
    rec="$(ubuntu-drivers list 2>/dev/null | grep -oE '^nvidia-driver-[0-9]+-open( |,|$)' | tr -d ' ,' | sort -V | tail -n1 || true)"
  fi
  series="$(echo "$rec" | grep -oE '[0-9]+' | head -n1 || true)"
  if [ -z "$rec" ] || [ "${series:-0}" -lt 570 ]; then
    echo "no NVIDIA -open driver >= 570 offered (got '${rec:-none}'); RTX 50 needs one. Candidates:" >&2
    ubuntu-drivers list >&2 || true
    exit 1
  fi
  if ! grep -q 'install ok installed' <<<"$(dpkg-query -W -f='${Status}' "$rec" 2>/dev/null || true)"; then
    echo "installing $rec"
    for attempt in 1 2 3; do
      wait_dpkg_lock
      if ubuntu-drivers install "nvidia:${rec#nvidia-driver-}"; then break; fi
      [ "$attempt" -lt 3 ] || { echo "ubuntu-drivers install failed 3 times" >&2; exit 1; }
      sleep 30
    done
    grep -q 'install ok installed' <<<"$(dpkg-query -W -f='${Status}' "$rec")"
    need_reboot=1
  elif [ ! -f "$STATE/rebooted-for-driver" ]; then
    need_reboot=1
  else
    echo "$rec is installed but nvidia-smi fails after a reboot; check Secure Boot/MOK and dmesg" >&2
    exit 1
  fi
fi

if [ "$need_reboot" -eq 1 ]; then
  touch "$STATE/rebooted-for-driver"
  echo "rebooting once to load the NVIDIA driver; setup finishes on the next boot"
  systemctl --no-block reboot
  exit 0
fi

nvidia-smi --query-gpu=index,name,memory.total,driver_version --format=csv
touch "$STATE/done"
echo "== pyxis firstboot complete $(date -Is). Next: pyxis-check, then: sudo tailscale up --hostname=pyxis-box"
