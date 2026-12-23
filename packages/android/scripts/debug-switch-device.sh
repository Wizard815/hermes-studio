#!/system/bin/sh
# Runs on the emulator as root; see debug-switch-check.sh.
# Leave adbd's process group, so stopping adbd does not stop this script.
for group in /sys/fs/cgroup /acct; do [ -e $group/cgroup.procs ] && echo $$ > $group/cgroup.procs; done
app=com.ekkostudio.own
out=/data/local/tmp/out
prefs=/data/data/$app/shared_prefs/debug_switch.xml
failed=0
# Waits are this many times longer: for an emulator without KVM, set SLOW=6 on the host script.
slow=${1:-1}

usb() { settings get global adb_enabled; }
wifi() { settings get global adb_wifi_enabled; }
shot() { screencap -p "$out/$1.png"; }
check() { if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1 (wanted '$3', got '$2')"; shot "fail-$(echo "$1" | tr -c 'a-zA-Z0-9\n' _)"; failed=1; fi; }
# until_is <command> <wanted> <seconds>: waits for a value and prints the last one.
until_is() { i=0; while [ "$($1)" != "$2" ] && [ $i -lt $(($3 * slow)) ]; do sleep 1; i=$((i + 1)); done; $1; }
deadline() { grep -q "until_$1" $prefs 2>/dev/null && echo yes || echo no; }
usb_deadline() { deadline USB; }
wifi_deadline() { deadline WIFI; }
focus() {
  f=$(dumpsys window | grep mCurrentFocus)
  # A slow emulator shows "System UI isn't responding" over everything.
  case "$f" in *"Not Responding"*) tap Wait >/dev/null; f=$(dumpsys window | grep mCurrentFocus) ;; esac
  echo "$f"
}
asks_pin() { focus | grep -qiE 'ConfirmLock|ConfirmDevice|BiometricPrompt|AuthContainer' && echo yes || echo no; }
panel() { focus | grep -q DebugSwitchActivity && echo yes || echo no; }
notice() { dumpsys notification 2>/dev/null | grep -q "NotificationRecord.*pkg=$app " && echo yes || echo no; }
open_panel() { am start -W -n $app/.DebugSwitchActivity >/dev/null; nap 2; }
turn_on() { am start -n $app/.DebugTurnOnActivity --es kind "$1" >/dev/null; }
nap() { sleep $(($1 * slow)); }
pin() { nap 1; input text 1234; input keyevent 66; }
tap() { # by visible text
  uiautomator dump $out/ui.xml >/dev/null 2>&1
  b=$(tr '>' '\n' < $out/ui.xml | grep -iE "text=\"$1\"" | head -1 | sed -E 's/.*bounds="\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]".*/\1 \2 \3 \4/')
  [ -n "$b" ] || { echo "note  no '$1' on screen"; return 1; }
  set -- $b
  input tap $((($1 + $3) / 2)) $((($2 + $4) / 2)); nap 1
}

settings put system screen_off_timeout 1800000
svc power stayon true
wm dismiss-keyguard

echo "device: Android $(getprop ro.build.version.release), ro.adb.secure=$(getprop ro.adb.secure)"

# 1. Without the permission nothing changes.
open_panel; shot 1-setup
turn_on USB; nap 2
check "no permission: no PIN question, the setup screen instead" "$(until_is panel yes 5)" yes
check "no permission: no deadline" "$(usb_deadline)" no

# 2. The one-time grant.
pm grant $app android.permission.WRITE_SECURE_SETTINGS
pm grant $app android.permission.POST_NOTIFICATIONS 2>/dev/null
locksettings set-pin 1234 >/dev/null 2>&1
# The screen is still open from step 1, as it is for a person who runs the command.
check "granted: USB debugging that was already on gets a deadline" "$(until_is usb_deadline yes 10)" yes
check "granted: alarm set" "$(dumpsys alarm 2>/dev/null | grep -q "$app.DEBUG_EXPIRE" && echo yes)" yes
check "granted: notification while on" "$(until_is notice yes 10)" yes
shot 2-on

# 3. Other apps can't use it to turn debugging on.
check "another app can't start the turn-on screen" "$(su shell am start -n $app/.DebugTurnOnActivity --es kind USB 2>&1 | grep -c 'not exported')" 1

# 4. The time limit: move the deadline close and let the alarm end it.
am force-stop $app
now=$(cut -d. -f1 /proc/uptime)
sed -i -E "s/(until_USB\" value=\")[0-9]+/\1$(((now + 15 * slow) * 1000))/" $prefs
open_panel; input keyevent 3
check "still on before the deadline" "$(usb)" 1
check "turned off at the deadline" "$(until_is usb 0 40)" 0
check "notification gone" "$(until_is notice no 10)" no

# 5. Turning on needs the PIN.
turn_on USB
check "asks for the PIN" "$(until_is asks_pin yes 15)" yes
shot 3-pin
check "still off while it asks" "$(usb)" 0
input keyevent 4; nap 2; input keyevent 4; nap 2
check "cancelled: still off" "$(usb)" 0
turn_on USB; until_is asks_pin yes 15 >/dev/null; pin
check "right PIN: on" "$(until_is usb 1 15)" 1
check "on: has a deadline" "$(until_is usb_deadline yes 5)" yes

# 6. Turning off is one tap (what the widget and the notification send).
am broadcast -n $app/.DebugSwitchReceiver -a $app.DEBUG_USB_OFF >/dev/null
check "off with one tap" "$(until_is usb 0 10)" 0

# 7. Turned on outside the app, with the app closed: Android wakes it and it gets a deadline.
input keyevent 3; nap 1; am kill $app
settings put global adb_enabled 1
check "turned on in Android's settings: gets a deadline" "$(until_is usb_deadline yes 60)" yes

# 8. A restart turns it off.
am broadcast -a android.intent.action.BOOT_COMPLETED -n $app/.DebugSwitchReceiver >/dev/null
check "off after a restart" "$(until_is usb 0 15)" 0

# 9. Wi-Fi debugging. This emulator lets any computer in, so the app must refuse it.
turn_on WIFI; nap 3
if [ "$(getprop ro.adb.secure)" != 1 ]; then
  check "Wi-Fi: refused on an Android that lets anyone in" "$(wifi)" 0
  check "Wi-Fi: shows why" "$(until_is panel yes 5)" yes
fi
shot 4-wifi-blocked
# Android's own Wi-Fi debugging still gets the app's limit.
settings put global adb_wifi_enabled 1; nap 4; shot 5-wifi-android-asks
tap 'Allow' || true
if [ "$(until_is wifi 1 15)" = 1 ]; then
  check "Wi-Fi: turned on in Android gets a deadline" "$(until_is wifi_deadline yes 60)" yes
  shot 6-wifi-on
  am broadcast -n $app/.DebugSwitchReceiver -a $app.DEBUG_ALL_OFF >/dev/null
  check "Wi-Fi: off with one tap" "$(until_is wifi 0 10)" 0
else
  echo "note  this emulator did not keep Wi-Fi debugging on, so its limit was not checked"
fi

# 10. Quick Settings tile and home screen widget.
settings put global adb_enabled 1; nap 3
cmd statusbar add-tile $app/.WifiDebugTile; cmd statusbar add-tile $app/.UsbDebugTile; nap 2
cmd statusbar expand-settings; nap 4; shot 7-tiles
cmd statusbar click-tile $app/.UsbDebugTile
check "tile: off with one tap" "$(until_is usb 0 15)" 0
cmd statusbar click-tile $app/.UsbDebugTile
check "tile: turning on asks for the PIN" "$(until_is asks_pin yes 15)" yes
pin
check "tile: on after the PIN" "$(until_is usb 1 15)" 1
cmd statusbar collapse; open_panel; shot 8-panel-top
for _ in 1 2 3; do input swipe 500 550 500 100 300; nap 1; done; shot 8-panel-bottom
if tap 'Add the home screen widget'; then
  nap 3; shot 9-widget-ask
  tap 'Add automatically' >/dev/null || tap 'Add to home screen' || true
  nap 2; input keyevent 3; nap 4; shot 10-widget
  check "widget is on the home screen" "$(dumpsys appwidget 2>/dev/null | grep -q "provider=.*DebugSwitchWidget" && echo yes)" yes
  tap 'USB debugging'
  check "widget: off with one tap" "$(until_is usb 0 15)" 0
  nap 1; tap 'USB debugging'
  check "widget: turning on asks for the PIN" "$(until_is asks_pin yes 15)" yes
fi

settings put global adb_enabled 1
[ $failed = 0 ] && echo "RESULT ok" || echo "RESULT failed"
logcat -d | grep -A12 "FATAL EXCEPTION" > $out/crashes.txt
touch $out/done
