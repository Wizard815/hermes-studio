#!/usr/bin/env bash
# Checks the debugging switch (docs/debug-switch.md) on a throwaway emulator with root adb
# (a google_apis image). Usage: debug-switch-check.sh <app-debug.apk> <output folder>
# Without KVM, SLOW=6 makes every wait six times longer.
# Turning USB debugging off can cut adb itself, so the steps run on the device and report later.
set -euo pipefail
apk=$1 out=$2
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$out"
adb root; sleep 3; adb wait-for-device
adb uninstall com.ekkostudio.own >/dev/null 2>&1 || true # start without the permission
adb install "$apk"
adb push "$here/debug-switch-device.sh" /data/local/tmp/check.sh
adb shell 'rm -rf /data/local/tmp/out; mkdir -p /data/local/tmp/out'
adb shell 'setsid nohup sh /data/local/tmp/check.sh '"${SLOW:-1}"' >/data/local/tmp/out/log.txt 2>&1 </dev/null &'
for _ in $(seq $((60 * ${SLOW:-1}))); do
  sleep 10
  if timeout 10 adb shell cat /data/local/tmp/out/done >/dev/null 2>&1; then break; fi
done
adb wait-for-device
adb pull /data/local/tmp/out/. "$out" >/dev/null
cat "$out/log.txt"
grep -qx 'RESULT ok' "$out/log.txt"
