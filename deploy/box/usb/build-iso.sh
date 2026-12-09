#!/usr/bin/env bash
# Build the Pyxis workstation installer ISO from an official Ubuntu Server ISO.
#
#   deploy/box/usb/build-iso.sh \
#     --iso ubuntu-26.04.1-live-server-amd64.iso \
#     --out pyxis-workstation-26.04.1.iso \
#     --password-hash-file ~/.config/pyxis/workstation.hash \
#     --authorized-keys ~/.config/pyxis/workstation.authorized_keys
#
# Verify the source ISO against Ubuntu's SHA256SUMS first. Needs xorriso and git;
# run from a clean checkout (the payload is `git archive HEAD`, never untracked files).
# The password hash and keys stay outside git; the output ISO contains the hash.
set -Eeuo pipefail

die() { echo "error: $*" >&2; exit 1; }
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(git -C "$here" rev-parse --show-toplevel)"

iso="" out="" hash_file="" keys_file="" render_only=""
while [ $# -gt 0 ]; do
  case "$1" in
    --iso) iso="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    --password-hash-file) hash_file="$2"; shift 2 ;;
    --authorized-keys) keys_file="$2"; shift 2 ;;
    --render-only) render_only="$2"; shift 2 ;; # write autoinstall.yaml only (for validation)
    *) die "unknown argument $1" ;;
  esac
done
if [ -z "$render_only" ]; then
  [ -f "$iso" ] || die "--iso must name the official Ubuntu Server ISO"
  [ -n "$out" ] || die "--out is required"
  command -v xorriso >/dev/null || die "xorriso not found (brew install xorriso / apt install xorriso)"
fi
[ -f "$hash_file" ] || die "--password-hash-file is required"
[ -f "$keys_file" ] || die "--authorized-keys is required"

hash="$(tr -d '\n' < "$hash_file")"
[[ "$hash" == \$6\$* ]] || die "password hash must be SHA-512 crypt (\$6\$...): openssl passwd -6"
[[ "$hash" != *'|'* && "$hash" != *'"'* ]] || die "unexpected characters in password hash"
grep -qE '^(ssh-ed25519|ecdsa-sha2-|ssh-rsa) ' "$keys_file" || die "no public keys in $keys_file"
if grep -q 'PRIVATE KEY' "$keys_file"; then die "$keys_file contains a private key"; fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/pyxis"

# Render autoinstall.yaml: one quoted list item per public key.
keys_yaml="$(grep -E '^(ssh-ed25519|ecdsa-sha2-|ssh-rsa) ' "$keys_file" | sed 's/"/\\"/g; s/^/      - "/; s/$/"/')"
# ENVIRON, not awk -v: -v would interpret backslashes and reject newlines.
PYXIS_HASH="$hash" PYXIS_KEYS="$keys_yaml" awk '
  /^@AUTHORIZED_KEYS@$/ { print ENVIRON["PYXIS_KEYS"]; next }
  { i = index($0, "@PASSWORD_HASH@")
    if (i) $0 = substr($0, 1, i - 1) ENVIRON["PYXIS_HASH"] substr($0, i + 15)
    print }
' "$here/autoinstall.template.yaml" > "$work/autoinstall.yaml"
if grep -q '@[A-Z_]*@' "$work/autoinstall.yaml"; then die "unrendered placeholder"; fi
if [ -n "$render_only" ]; then
  (umask 077; cp "$work/autoinstall.yaml" "$render_only")
  echo "rendered $render_only"
  exit 0
fi

cp "$here/firstboot.sh" "$here/pyxis-check" "$here/pyxis-motd" "$here/pyxis-firstboot.service" "$work/pyxis/"
chmod 0755 "$work/pyxis/firstboot.sh" "$work/pyxis/pyxis-check" "$work/pyxis/pyxis-motd"
git -C "$repo" archive --format=tar -o "$work/pyxis/medsaas-box.tar" HEAD deploy/box docs/DOCKING-CONTRACT.md
git -C "$repo" rev-parse HEAD > "$work/pyxis/PAYLOAD_COMMIT"

rm -f "$out"
# `-boot_image any replay` keeps the original BIOS + UEFI boot records and
# hybrid USB layout. Do not add `autoinstall` to the GRUB command line: it
# removes the installer's wipe confirmation.
xorriso -indev "$iso" -outdev "$out" \
  -map "$work/autoinstall.yaml" /autoinstall.yaml \
  -map "$work/pyxis" /pyxis \
  -boot_image any replay

echo "built $out"
shasum -a 256 "$out" 2>/dev/null || sha256sum "$out"
