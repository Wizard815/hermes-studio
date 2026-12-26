#!/usr/bin/env bash
# Puts Ithaca into Termux on an Android phone.
#
#   bash install.sh /sdcard/Download/ithaca-android-arm64
#   bash install.sh https://your-server/files/ithaca-android-arm64
#
# It copies the program to Termux's bin folder, and when the phone's own model
# (llama-server from the phone AI guide, 127.0.0.1:8081) answers and Ithaca
# has no settings yet, it points Ithaca at that model. Nothing else on the
# phone is changed. Run it again to update.
set -euo pipefail

say() { printf '%s\n' "$*"; }
die() { printf 'install: %s\n' "$*" >&2; exit 1; }

src="${1:-}"
[ -n "$src" ] || die "give the program's file or https address: bash install.sh /sdcard/Download/ithaca-android-arm64"
case "${PREFIX:-}" in
  */com.termux/*) ;;
  *) die "this is not Termux (PREFIX is '${PREFIX:-}'). Open the Termux app and run it there." ;;
esac
arch="$(uname -m)"
if [ "$arch" != "aarch64" ] && [ -z "${STUDIO_CLI_INSTALL_ANY_ARCH:-}" ]; then
  die "this phone is $arch; the build is for 64-bit ARM (aarch64)."
fi

need=""
for tool in git curl; do command -v "$tool" >/dev/null 2>&1 || need="$need $tool"; done
if [ -n "$need" ]; then
  say "Installing$need (Ithaca's model uses them through bash)…"
  # shellcheck disable=SC2086
  pkg install -y $need
fi

bin="$PREFIX/bin/ithaca"
tmp="$(mktemp "$PREFIX/tmp/ithaca.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
case "$src" in
  https://*) curl -fL --proto '=https' -o "$tmp" "$src" || die "could not download $src" ;;
  http://*) die "use an https address, or copy the file to the phone and give its path." ;;
  *) [ -f "$src" ] || die "no file $src. If it is in Downloads, run termux-setup-storage once and use /sdcard/Download/…"
     cp "$src" "$tmp" ;;
esac
chmod 755 "$tmp"
ver="$("$tmp" --version 2>/dev/null)" || die "that file does not run on this phone. Is it ithaca-android-arm64 (not the linux one)?"
mv "$tmp" "$bin"
trap - EXIT
say "Installed $ver at $bin"
# The old name keeps working.
ln -sfn ithaca "$PREFIX/bin/studio-cli"

home="${STUDIO_CLI_HOME:-$HOME/.ithaca}"
# Settings from before the rename are still in ~/.studio-cli; the program moves them.
if [ -z "${STUDIO_CLI_HOME:-}" ] && [ ! -e "$home" ] && [ -d "$HOME/.studio-cli" ]; then
  home="$HOME/.studio-cli"
fi
if [ ! -f "$home/config.json" ]; then
  if curl -fs -m 3 -o /dev/null http://127.0.0.1:8081/health 2>/dev/null; then
    mkdir -p "$home" && chmod 700 "$home"
    cat > "$home/config.json" <<'JSON'
{
  "provider": "phone",
  "providers": {
    "phone": { "base_url": "http://127.0.0.1:8081/v1", "model": "phone" }
  },
  "context_tokens": 8192,
  "mode": "ask",
  "compact_at": 70
}
JSON
    chmod 600 "$home/config.json"
    say "The phone's own model answers on 127.0.0.1:8081: Ithaca is set to use it."
    say "If you started llama-server with a bigger context, raise context_tokens in $home/config.json."
  else
    say "No settings yet, and the phone's own model is not running (127.0.0.1:8081)."
    say "Start it (the Studio app: Omi and phone AI, Start phone AI) and run this again,"
    say "or run: ithaca setup   to use Argos or Hermes Studio over the network."
  fi
fi
say ""
say "Start it with: ithaca        (ithaca doctor checks the model first)"
say "To open it from the Studio app, Termux needs allow-external-apps = true in ~/.termux/termux.properties."
