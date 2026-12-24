# Debugging switch (Studio Own app)

Turns Android's own USB debugging and Wi-Fi debugging on when you need them,
and off again by itself. It works without root and without Google apps.

Open it from any of these:

- the app: Settings → Android app → **Open the debugging switch**
- long-press the Studio icon → **Debugging switch**
- the home screen widget (one button for USB, one for Wi-Fi)
- the Quick Settings tiles **USB debugging** and **Wi-Fi debugging**

## Set up once per device

Android only lets an app change debugging after a computer allows it.

1. On the device, turn on Developer options (About → tap Build number 7 times),
   then USB debugging.
2. Plug it into a computer with adb and run:

   ```bash
   adb shell pm grant com.ekkostudio.own android.permission.WRITE_SECURE_SETTINGS
   ```

3. Open the debugging switch. The switches work now. USB debugging is still on
   from step 1, so its time limit starts here.

The permission lasts through updates and restarts. Uninstalling the app removes
it. An APK signed with a different key can't install over the old one, so that
also means uninstalling and doing this again.

To take it back: the same command with `pm revoke`.

The permission covers all of Android's protected settings, not just debugging.
The app only ever writes the two debugging ones (`DebugSwitch.kt`).

## How it behaves

| What | Rule |
|---|---|
| Turning on | asks for the device's PIN, pattern, password or fingerprint; you can switch that off |
| Turning off | one tap, also from the lock screen tiles |
| Time limit | 15 or 30 minutes, 1 or 4 hours, or never; 30 minutes to start with |
| Wi-Fi debugging | never longer than 1 hour, whatever you pick |
| Turned on in Android's settings | gets the same time limit |
| Restart | turns off everything that has a time limit |
| While on | a notification with **Turn off** (allow notifications on Android 13+) |

A Studio page can only open the switch's screen. It can't turn debugging on or
off, and neither can agents or other apps through Studio Own.

## ROMs that let any computer in

Normal Android asks "Allow USB debugging?" for each new computer, and Wi-Fi
debugging needs a pairing code. Some custom ROMs skip both: any computer gets
in. The setting is `ro.adb.secure`; check it with `adb shell getprop ro.adb.secure`.

When it isn't `1`, the switch shows a warning and refuses to turn on Wi-Fi
debugging, because anyone on the same network could then control the device.
USB debugging still works, but anyone with a cable gets in while it is on, even
when the device is locked.

## ROMs that give computers root

On normal Android a computer you allow gets a limited shell. On a test build
(`userdebug` or `eng`, common for custom ROMs) it may get full root with
`adb root`: other apps' data, saved logins, everything. That holds over a cable
and over Wi-Fi, for every computer the device remembers.

The app can't tell whether root really works, so it shows a warning on every
test build and blocks nothing. `ro.adb.secure=1` and `ro.debuggable=0` don't rule
root out. Check it from a computer that is already allowed:

```bash
adb root       # should be refused
adb shell id   # uid=2000 is right, uid=0 is root
adb unroot     # if it was root
```

If root works, turn off **Rooted debugging** in Developer options (LineageOS has
it) and check again. Check once more after a restart. Anyone who can open
Developer options can turn it back on, so keep a PIN on the device.

If there is no such switch, or root still works, don't rely on this app: the time
limit only shortens the window. Fix the ROM first. Until then keep debugging off, use **Revoke USB
debugging authorizations** in Developer options, and keep admin logins off the
device.

## What can go wrong

- **Wi-Fi debugging goes straight back off.** Android does that without a Wi-Fi
  connection, and the first time on each network until you allow it. It also
  turns it off when Wi-Fi drops.
- **It stays on after the time limit.** Force-stopping the app cancels its
  timer. Open the app once and it catches up.
- **After a restart, debugging is on until you first unlock.** Android starts
  the app only then.
- **No Wi-Fi switch.** Wi-Fi debugging needs Android 11 or newer.

## Testing it

`packages/android/scripts/debug-switch-check.sh <apk> <output folder>` runs the
whole thing on a throwaway emulator with root adb (a `google_apis` or `default`
image): the grant, PIN, time limit, restart, Wi-Fi, tiles and widget. Without KVM
use `SLOW=3`. The Android APK workflow runs it on Android 14.
