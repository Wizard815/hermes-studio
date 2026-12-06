#!/usr/bin/env bash
# Set up Docker Sandboxes (sbx) for Studio's VM sandboxes (docs/sandbox.md#vm-sandboxes).
# Run it on an Ubuntu 24.04+ machine with KVM: an Ubuntu VM on Unraid (turn on nested
# virtualization for it), or the Hermes box. Not on Unraid itself.
#
#   scripts/install-sbx.sh [--user NAME]
#
# --user NAME  also make a login that Studio's container can use over SSH, allowed to run sbx only
#              (then set STUDIO_SBX="ssh -T NAME@<this machine> sbx" for Studio).
set -euo pipefail

user=""
while [ $# -gt 0 ]; do
  case "$1" in
    --user) user="${2:?--user needs a name}"; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "Unknown option $1 (see --help)" >&2; exit 2 ;;
  esac
done

say() { printf '\n== %s\n' "$*"; }
fail() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

say "Checking the machine"
. /etc/os-release
[ "${ID:-}" = ubuntu ] || fail "sbx supports Ubuntu 24.04 or newer; this is ${PRETTY_NAME:-unknown}."
major=${VERSION_ID%%.*}
[ "${major:-0}" -ge 24 ] || fail "sbx needs Ubuntu 24.04 or newer; this is $VERSION_ID."
if ! lsmod | grep -qE '^kvm(_intel|_amd)?\b'; then
  fail "No KVM here. On Unraid: stop this VM, turn on nested virtualization for it (CPU mode: host passthrough), start it and run this again."
fi
[ -e /dev/kvm ] || fail "/dev/kvm is missing even though KVM is loaded. Reboot, then run this again."

say "Installing sbx (Docker's apt repository, no Docker Engine)"
if ! command -v sbx >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
  sudo REPO_ONLY=1 sh /tmp/get-docker.sh
  sudo apt-get install -y docker-sbx
fi
sbx version

target="${user:-$(id -un)}"
if [ -n "$user" ] && ! id "$user" >/dev/null 2>&1; then
  say "Making the login $user for Studio"
  sudo useradd --create-home --shell /bin/bash "$user"
fi
sudo usermod -aG kvm "$target"

say "Network policy: balanced (package registries and common developer sites)"
sudo -u "$target" -H sbx policy init balanced || echo "Run 'sbx policy init balanced' as $target after signing in."

if [ -n "$user" ]; then
  say "SSH: $user may only run sbx"
  home=$(getent passwd "$user" | cut -d: -f6)
  sudo install -d -m 700 -o "$user" -g "$user" "$home/.ssh"
  sudo touch "$home/.ssh/authorized_keys"
  sudo chown "$user:$user" "$home/.ssh/authorized_keys"
  sudo chmod 600 "$home/.ssh/authorized_keys"
  # Runs only sbx, with the arguments Studio quoted (no shell in between).
  sudo tee /usr/local/bin/studio-sbx-only >/dev/null <<'WRAP'
#!/usr/bin/env python3
import os, shlex, sys
args = shlex.split(os.environ.get("SSH_ORIGINAL_COMMAND", ""))
if not args or args[0] != "sbx":
    sys.exit("only sbx may run here")
os.execvp("sbx", args)
WRAP
  sudo chmod 755 /usr/local/bin/studio-sbx-only
  cat <<NOTE
Add Studio's public key to $home/.ssh/authorized_keys with a forced command, one line:

  command="/usr/local/bin/studio-sbx-only",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty ssh-ed25519 AAAA... studio

Then on Studio: STUDIO_SBX="ssh -T $user@$(hostname -I | awk '{print $1}') sbx"
NOTE
fi

say "Last step: sign in once"
echo "Run as $target:  sbx login   (a Docker account; local sandboxes are free)"
echo "Then restart Studio. Test Lab -> Where new sandboxes go -> Kind: MicroVM should no longer say what is missing."
