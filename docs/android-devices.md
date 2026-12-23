# Android devices in Studio

The **Android** page (phone icon in the navigation rail, super admins only)
shows a live Android screen next to your chats and lets you use it: tap, swipe,
scroll, type, press Back/Home/Apps/volume/power, rotate, install an APK and open
it. It works the same in the web console, the desktop app and the Studio Own
Android app, because everything goes through Studio's own connection: no extra
ports, and it works through a Cloudflare tunnel.

Everything runs through `adb` on the machine that hosts the Studio **server**.
On Unraid or Docker that is the container; with the desktop app it is your
computer.

| Device | How Studio reaches it | Screen |
| --- | --- | --- |
| Android Studio emulator on the Studio machine | started from the page (headless) | live stream from the emulator, about 30 fps |
| Emulator in another container or machine | `adb connect host:5555` | live video, up to 30 fps |
| Phone or tablet over Wi-Fi (Android 11+) | pair once, then connect | live video |
| Phone or tablet over USB | plug it in, allow debugging | live video |
| BlueStacks | `adb connect` to its ADB port | live video |

The live stream uses the emulator's own gRPC screen stream; it is adapted from
[herdr-sim](https://github.com/wobsoriano/herdr-sim) (MIT).

Every other device sends live H.264 video through
[scrcpy](https://github.com/Genymobile/scrcpy)'s own server (Apache-2.0, in
`packages/server/src/assets/scrcpy`). Studio copies it to `/data/local/tmp`, runs it
while someone watches, and stops it with the last viewer. Nothing is installed and
the screen isn't woken. Taps and typing still go through `adb shell input`.

**Screenshots instead of video.** Studio falls back to `screencap`, a few frames per
second, when:

- the page isn't on HTTPS (or localhost): browsers only decode video there;
- the browser has no H.264;
- the device refuses the video server;
- adb runs on another computer (the *adb server* setting).

The line above the screen says which one you get.

## Connecting to an emulator anywhere

Studio talks to every device through adb, and adb works over the network, so
where the emulator runs does not matter. There are three ways in:

1. **Same machine as the Studio server** (the desktop app's own computer):
   nothing to do. adb finds local emulators and BlueStacks by itself, and
   Studio reads BlueStacks' config to name and connect its instances.
2. **A device that listens on the network** (a phone with wireless debugging,
   an emulator container such as docker-android): **Connect over the network**
   with its `host:port`. Studio remembers it and reconnects it automatically.
3. **Everything on another computer** (BlueStacks, Android Studio emulators,
   USB phones on your gaming PC): run an adb server there and point Studio at
   it under **Connection settings → Use devices from another computer**:

   ```bash
   adb kill-server
   adb -a -P 5037 nodaemon server
   ```

   Enter that computer's `address:5037`. Studio then sees exactly what that
   computer's adb sees, including BlueStacks without enabling anything but
   BlueStacks' own ADB switch. Keep the terminal open (or run it as a service),
   allow port 5037 through that computer's firewall, use the same adb version
   on both sides (Docker image and platform-tools are both recent), and only do
   this on a trusted network: anyone who can reach port 5037 controls those
   devices. With a remote adb server, the emulator's fast stream is not
   reachable, so screens arrive as screenshots, and **Start** for emulators is
   hidden: start them on that computer.

### Which emulator to use

For developing and testing your own apps, the **Android Studio emulator
(AVD)** is the better choice: current Android versions with Google APIs, a
real `adb shell`, snapshots, and on the Studio machine the fast live stream.
**BlueStacks** works (it is a full Android with ADB) but runs an older Android
build tuned for games and gets the slower screenshot view. On Unraid, an AVD in
a container with `/dev/kvm` (for example docker-android) gives you an emulator
that is always on.

## Unraid / Docker

The image includes `adb`, and `docker-compose.yml` keeps adb's key in
`hermes_data/android`, so devices stay authorized when the container is
recreated. Nothing else is needed for phones and BlueStacks: they are reached
over the network with `adb connect`.

**Phone over Wi-Fi (Android 11+).**
1. On the phone: Settings → About phone → tap *Build number* seven times.
2. Developer options → *Wireless debugging* → on.
3. *Pair device with pairing code*. In Studio, under **Pair a phone**, enter
   the address and 6-digit code the phone shows, then **Pair**.
4. Back on the *Wireless debugging* screen, enter the **IP address & port**
   shown there under **Connect over the network**.
The phone has to be on a network the Unraid server can reach. The connect port
changes when wireless debugging restarts; pairing does not need repeating.

**Phone over USB on Unraid.** Pass the USB bus to the container
(`--device /dev/bus/usb`, or the *Device* field in the Unraid template) and
allow debugging on the phone when it asks.

**Emulator on Unraid.** Run an emulator image as its own container with KVM
(`--device /dev/kvm`), for example
[docker-android](https://github.com/budtmo/docker-android), and connect to its
adb port (usually `5555`) from Studio. Its screen arrives as screenshots,
because the emulator's fast stream only listens inside that container.
Redroid needs the binder kernel module, which stock Unraid does not have.

## Desktop app on Linux (and Windows/macOS)

Install the Android SDK platform-tools and, for emulators, the emulator and a
system image (Android Studio's SDK Manager, or `sdkmanager`). Studio finds the
SDK in `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `~/Android/Sdk` (Linux),
`~/Library/Android/sdk` (macOS) or `%LOCALAPPDATA%\Android\Sdk` (Windows); a
system `adb` on `PATH` (`apt install adb`) works too. Paths can also be set in
`<Studio state dir>/android/settings.json` (`adbPath`, `sdkPath`, `streamWidth`).

Your AVDs are listed under **Emulators**; **Start** boots one without a window
of its own and its screen appears in Studio with the live stream. On Linux the
emulator needs `/dev/kvm` (add yourself to the `kvm` group). Without a display
server Studio starts it with software rendering.

## BlueStacks

In BlueStacks: Settings → Advanced → turn on **Android Debug Bridge (ADB)**. It
shows an address such as `127.0.0.1:5555`.

- **Studio desktop app on the same PC:** nothing to type. Studio reads
  BlueStacks' own `bluestacks.conf` (Windows `%ProgramData%\BlueStacks_nxt`,
  macOS `/Users/Shared/Library/Application Support/BlueStacks`), shows each
  instance under **BlueStacks on this PC**, and connects to the running ones.
  They appear in the device list under their BlueStacks name. Turn this off with
  **Find BlueStacks on this PC automatically**.
- **Studio on Unraid:** BlueStacks only accepts adb connections from the PC
  itself. The simplest route is an adb server on the PC (see *Connecting to an
  emulator anywhere*, option 3). Alternatively, forward a port to BlueStacks
  from an administrator terminal on Windows, then connect Studio to
  `<PC address>:15555`:

  ```bat
  netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=15555 connectaddress=127.0.0.1 connectport=5555
  netsh advfirewall firewall add rule name="BlueStacks ADB" dir=in action=allow protocol=TCP localport=15555
  ```

  Only do this on a trusted network: anyone who can reach that port controls
  BlueStacks.

## Remembered devices

Every device you connect over the network (a phone, BlueStacks on another PC,
an emulator container) is remembered in `<Studio state dir>/android/settings.json`
(`autoConnect`). Whenever the Android page refreshes, Studio checks which of
them answer and reconnects those, so a BlueStacks you start later, or a phone
that comes home, shows up on its own. **Disconnect** or **Forget** removes one.
A phone on wireless debugging gets a new port each time debugging restarts, so
connect it again then.

## Installing what you build

- **On any connected device:** choose **Install APK…** under the screen. The
  file is uploaded to Studio, installed with `adb install -r -t`, and its
  package name is filled in so **Open app** starts it. Agents can do the same
  from Studio's terminal with `adb` directly.
- **On the phone running the Studio Own app:** download an `.apk` from Studio's
  Files. The app asks, downloads it from your server and hands it to Android's
  installer. The first time, Android asks you to allow installs from Studio.

Uploads are limited by `HERMES_MAX_UPLOAD_SIZE`.

## Termux on the phone (Studio Own app)

Inside the Studio Own app, the Android page shows **This phone**, which runs
commands in [Termux](https://termux.dev) on that phone:

1. Install Termux from F-Droid or GitHub (the Play Store build is outdated).
2. In Termux:
   ```bash
   mkdir -p ~/.termux && echo "allow-external-apps = true" >> ~/.termux/termux.properties
   termux-reload-settings
   ```
3. Run something from **This phone**. Android asks once to let Studio run
   Termux commands, and the app shows every command and asks before running it.

**Run in background** returns the output, error output and exit code to the
page. **Open in Termux** opens a Termux session instead.

Useful with it: `pkg install android-tools` gives the phone its own `adb`, so it
can install an APK onto itself over wireless debugging, and `pkg install git
nodejs python` lets you build and run small projects locally.

The bridge is offered only to pages from the server address you configured in
the app (WebView origin rules), never to other sites or embedded frames from
other origins.

The same card has **Omi and phone AI**, a panel in the app that opens the Omi app
and starts or stops the phone's own model servers in Termux; see [omi.md](omi.md).

## Share to Studio and links

**Share → Studio** works from any app (a browser, Omi, the gallery):

- Text and links, and up to 4 images of 8 MB or less each, are accepted.
- The app asks **New chat** or **Current chat**. The text and images then wait
  in that chat's input; nothing is sent until you press Send.
- If no server is set up yet, the app asks for it first and then offers the
  share.
- Larger images, and files that are not images, are left out, and the app says so.

Links open in the app:

- `studio-own://chat/<chat id>` opens that chat.
- `studio-own://open?url=<a link on your Studio server>` opens that page.
  A link to any other site is ignored.
- Plain `https://` links to your Studio server open in the app when it was
  built for that host:
  `gradle :app:assembleDebug -PstudioOwnHost=studio.example.com`.
  Android checks the server's `/.well-known/assetlinks.json`. Set
  `STUDIO_OWN_ANDROID_CERT_SHA256` on the Studio server to the APK's signing
  fingerprint (`apksigner verify --print-certs app-debug.apk`). Without it,
  Android asks which app should open the link, or opens it in the browser.
- Links to other sites always go to the browser. The app's bridge (Termux,
  APK installs) is only for your server's pages.

Code: `ShareIntent.kt` and `LinkRoute.kt` (unit tests next to them), and in the
web app `utils/studio-own-share.ts`.

## Approval alerts

Studio Own can show Studio's approvals as notifications with Approve and
Reject: pair it in Settings → Android app and pick "Android app" or "Both"
in Settings → Watcher. See [approval-alerts.md](approval-alerts.md).

**Back up a device** before a wipe, or copy it to another one:
[android-backup.md](android-backup.md).

## Agents on the phone

Hermes, Ekko and the coding agents get one Studio tool, `ekko_studio_use_phone`
(Studio MCP, toolset `use`), on top of the same adb layer the page uses. The
ideas come from the phone-harness Hermes plugin; nothing of it runs here.

- **Off until you pick a device.** Under the screen, **Agents can use
  <device>** opens one device to agents (`agentDevices` in
  `android/settings.json`). Other devices do not exist for them.
- **Look:** `screen` gives the screen as text, one line per element with an id
  (`[e4] Button "Send" #send (900,1850) tap`); `screenshot` gives a small
  picture (480 px wide by default) the model can see. `apps`,
  `notifications` (their text is marked as data, not instructions),
  `devices`.
- **Act:** `tap` and `long_press` by element id or pixels, `swipe` (a
  direction, or from/to), `type` (optionally into a field id), `key` (back,
  home, enter, ...), `open_app`, `open_url`. Each waits until two screenshots
  in a row match (at most about 2.5 s), then the agent reads the screen again.
- **More:** `shell`, `install` (an `.apk` on the Studio machine),
  `uninstall`, `push`, `pull` (into `<state dir>/android/pulled`).

**Asking first** follows the chat's approval mode (`/yolo`, Agent work's mode;
a chat with none counts as ask):

| | ask | guarded | auto |
| --- | --- | --- | --- |
| Reads (screen, screenshot, apps, notifications, pull) | go ahead | go ahead | go ahead |
| Taps, swipes, typing, keys, opening apps and links | ask | go ahead | go ahead |
| Shell, install, uninstall, push; anything in settings, payments or messages apps; buttons such as Pay, Buy, Send, Delete; tel:, sms:, market: links | ask | ask | go ahead |

A question shows on the Android page (**Allow once** / **Deny**, for three
minutes; then it is denied) and in the watcher's bell with a link to the
page. Both have **Open chat** for the chat that asked, and the bell's
"Allowed" / "Denied" alert opens that chat.

**Which chat asks.** Studio works it out, in this order:

1. Ekko, plugin agents and group chats: the chat of the run credential Studio
   gave the turn. A session id sent with the call cannot change it.
2. Hermes (and any agent shown Studio's turn context): the turn's
   `context_id`, which the agent passes as `context_id`. It counts only
   while that turn runs, in the same profile.
3. Coding agents (Claude Code, Codex, OpenCode, ...): the chat Studio started
   the agent for (`HERMES_STUDIO_SESSION_ID`; Codex gets it through
   `env_vars`, because it passes MCP servers only a short list of variables).

If none of these gives a chat, the question has none: it counts as ask, the
bell's alert opens only the Android page, and "Trust this" has no "this chat"
scope.

A watcher trust rule answers it: the value is
`android:<device>:<app>:<action>`, and `android:<device>:<app>:<action>:danger`
for an action from the last row, so `android:emulator-5554:*` trusts one
device and `android:*:com.example.app:*` one app (scope agent, chat or task).
A rule made from an ordinary tap (`...:tap`) does not cover a "Send" or "Pay"
tap; one made from a dangerous question covers both.

**On the page:** the agent's last tap or swipe is drawn on the screen for a
moment with what it did, and **What agents did** lists the last actions with
Done, Waiting, Denied or Failed. **Take over** keeps agents off the phone
(they can still look) until **Hand back to agents**.

Code: `services/android/{agent-tools,agent-policy,ui-tree,phone-agent,phone-chat}.ts`,
routes `POST /api/studio/android/agent`, `GET /api/studio/android/agent`,
`POST /api/studio/android/agent/approvals/:id`,
`POST /api/studio/android/devices/:serial/takeover`; page
`components/hermes/android/AndroidAgentPanel.vue`. Tests:
`tests/server/android-phone-tools.test.ts` (a fake adb), `tests/server/android-phone-chat.test.ts` (which chat asks),
`tests/e2e/android-agent.spec.ts`.

Limits: Hermes's Studio MCP process is shared by its chats, so a Hermes call
without the turn's `context_id` (a small model may leave it out) has no chat
and counts as ask. The settle check
costs screenshots; on slow phones a step can still land before the app
finishes. iPhone is not covered.

## Limits

- Live video is up to 1280 pixels on the long side, without sound. Screens an app
  marks as private stay black.
- Pinch and multi-finger gestures are not supported; `input` only taps, swipes
  and long-presses.
- `input text` sends ASCII reliably; other characters depend on the device's
  keyboard.
- iOS simulators (the other half of herdr-sim) are not included: they need
  macOS and Xcode.
