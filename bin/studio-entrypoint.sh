#!/usr/bin/env bash
# Container entrypoint (docs/unraid.md).
#
# Without PUID, Studio runs as root, as it always has. With PUID (and PGID), for
# example PUID=99 PGID=100 on Unraid, it:
#   1. creates the data folders (HOME, HERMES_HOME, HERMES_WEB_UI_HOME),
#   2. gives every file under HOME that the user doesn't own to PUID:PGID,
#      so files copied in from another machine just work,
#   3. lets the user use a mounted Docker socket, and
#   4. starts Studio, and everything it runs (Hermes, gateways, herdr), as that user.
# Set STUDIO_CHOWN=0 to skip step 2.

set -eu

START="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/start-studio-all.sh"

if [[ "$(id -u)" != 0 || -z "${PUID:-}" || "${PUID}" == 0 ]]; then
  exec "$START" "$@"
fi

PGID="${PGID:-100}"
for value in "$PUID" "$PGID"; do
  if ! [[ "$value" =~ ^[0-9]+$ ]]; then
    printf '[studio] PUID and PGID must be numbers (got PUID=%s PGID=%s)\n' "$PUID" "$PGID" >&2
    exit 1
  fi
done

HOME="${HOME:-/opt/data}"
HERMES_HOME="${HERMES_HOME:-$HOME/.hermes}"
HERMES_WEB_UI_HOME="${HERMES_WEB_UI_HOME:-$HOME/.hermes-web-ui}"
export HOME HERMES_HOME HERMES_WEB_UI_HOME

# A named user for the uid, so git, ssh and Python's getpass see a real account.
# The Hermes base image already has one ("hermes"); reuse it.
user="${STUDIO_USER:-hermes}"
if ! id "$user" >/dev/null 2>&1; then
  useradd --no-create-home --home-dir "$HOME" --shell /bin/bash "$user"
fi
if [[ "$(id -g "$user")" != "$PGID" ]]; then
  groupmod -o -g "$PGID" "$(id -gn "$user")"
fi
if [[ "$(id -u "$user")" != "$PUID" ]]; then
  # No -m: usermod would otherwise walk the old home and chown it itself.
  usermod -o -u "$PUID" "$user" >/dev/null
fi
usermod -d "$HOME" "$user" >/dev/null 2>&1 || true

mkdir -p "$HOME" "$HERMES_HOME" "$HERMES_WEB_UI_HOME"
chown "$PUID:$PGID" "$HOME" "$HERMES_HOME" "$HERMES_WEB_UI_HOME"

if [[ "${STUDIO_CHOWN:-1}" != 0 ]]; then
  # Only files with the wrong owner, so a restart with nothing to fix is quick.
  # -xdev: never cross into another mount (a socket, a share bound inside HOME).
  changed=$(find "$HOME" -xdev \( ! -user "$PUID" -o ! -group "$PGID" \) \
    -print -exec chown -h "$PUID:$PGID" {} + 2>/dev/null | wc -l || true)
  if [[ "${changed:-0}" != 0 ]]; then
    printf '[studio] gave %s files under %s to %s:%s\n' "$changed" "$HOME" "$PUID" "$PGID"
  fi
fi

# Extra groups: the user's own, plus the group of each Docker socket that is
# mounted (the host's for clean rooms, the sandbox sidecar's for sandboxes).
groups="$PGID"
for sock in /var/run/docker.sock /run/sandbox-docker/docker.sock; do
  if [[ -S "$sock" ]]; then
    gid=$(stat -c %g "$sock")
    if [[ "$gid" == 0 ]]; then
      printf '[studio] %s belongs to root; Studio running as %s cannot use it\n' "$sock" "$PUID" >&2
    else
      groups="$groups,$gid"
    fi
  fi
done
for gid in ${STUDIO_EXTRA_GIDS:-}; do
  groups="$groups,$gid"
done

export USER="$user" LOGNAME="$user"
printf '[studio] running as %s:%s (groups %s), data in %s\n' "$PUID" "$PGID" "$groups" "$HOME"
exec setpriv --reuid="$PUID" --regid="$PGID" --groups="$groups" --inh-caps=-all \
  "$START" "$@"
