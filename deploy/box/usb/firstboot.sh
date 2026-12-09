#!/usr/bin/env bash
# Pyxis workstation first-boot setup. Runs from pyxis-firstboot.service until it
# succeeds; safe to rerun by hand: sudo /opt/pyxis/firstboot.sh
#
# Installs: NVIDIA open driver (RTX 50 / Blackwell needs -open; the closed
# kernel modules cannot drive it), Docker Engine + Compose, NVIDIA container
# toolkit, Tailscale (not logged in), and unpacks the deploy/box payload into
# /opt/pyxis/medsaas. Reboots at most once, after a new driver install.
set -Eeuo pipefail

STATE=/var/lib/pyxis-firstboot
LOG=/var/log/pyxis-firstboot.log
PAYLOAD=/opt/pyxis
USER_NAME=pyxis
export DEBIAN_FRONTEND=noninteractive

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
    if curl -fsS -o /dev/null --max-time 10 https://archive.ubuntu.com/ubuntu/; then return 0; fi
    sleep 10
  done
  echo "no internet after 10 minutes: plug in Ethernet, then: sudo $0" >&2
  return 1
}

apt_repo_key() { # url dest
  curl -fsSL "$1" -o "$2.tmp" && mv "$2.tmp" "$2" && chmod 0644 "$2"
}

wait_for_network
. /etc/os-release
CODENAME="$VERSION_CODENAME"

apt-get update
apt-get -y full-upgrade
apt-get install -y ca-certificates curl gnupg git jq htop pciutils ubuntu-drivers-common

# --- Docker Engine (official repo) ---
install -m 0755 -d /etc/apt/keyrings
apt_repo_key https://download.docker.com/linux/ubuntu/gpg /etc/apt/keyrings/docker.asc
echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $CODENAME stable" \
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

apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin \
  nvidia-container-toolkit tailscale
nvidia-ctk runtime configure --runtime=docker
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
  if ! lspci -nn | grep -qi 'VGA.*NVIDIA\|3D.*NVIDIA'; then
    echo "no NVIDIA GPU visible on PCI; check the card and power cables" >&2
    exit 1
  fi
  rec="$(ubuntu-drivers list --recommended 2>/dev/null | grep -oE '^nvidia-driver-[0-9]+(-server)?-open' | head -n1 || true)"
  if [ -z "$rec" ]; then
    echo "ubuntu-drivers did not recommend an -open NVIDIA driver; RTX 50 needs it. Candidates:" >&2
    ubuntu-drivers list >&2 || true
    exit 1
  fi
  if ! dpkg-query -W -f='${Status}' "$rec" 2>/dev/null | grep -q 'install ok installed'; then
    echo "installing $rec"
    ubuntu-drivers install "nvidia:${rec#nvidia-driver-}"
    dpkg-query -W -f='${Status}' "$rec" | grep -q 'install ok installed'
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
echo "== pyxis firstboot complete $(date -Is). Next: pyxis-check, then join Tailscale."
