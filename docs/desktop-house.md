# Desktop app (house builds)

The desktop app (`packages/desktop`) is upstream Ekko's Electron app, built
from this fork for Windows, macOS and Linux.

## Where builds come from

- `.github/workflows/desktop-house.yml` runs on every push to `main` that
  touches the desktop, server or client. It makes a release
  `desktop-v<version>` with `Hermes-Studio-<version>-<arch>` files and marks it
  latest. Version: upstream `0.8.40`, run 7 → `0.8.40007`.
- The Hermes runtime (Python, Node, Git and Hermes Agent) is a separate
  release, `hermes-0.22.5-runtime`. It is built from **Wizard815/hermes-agent
  `main`** and rebuilt when `main` moves. `0.22.5` is the upstream Hermes
  release the fork is based on; change `HERMES_VERSION` in the workflow after
  an upstream merge.
- The app updates itself from `releases/latest/download` on this repo, and
  Studio's runtime manager lists and downloads runtimes from this repo
  (`versions.json` in the latest desktop release). Nothing comes from upstream
  Ekko's servers (`src/main/house-release.ts`). Upstream's own desktop
  workflows still point at upstream; don't use them.

What goes wrong:

- **macOS:** the build is only ad-hoc signed (no Apple account). The first
  open needs right-click → Open, or
  `xattr -dr com.apple.quarantine "/Applications/Ekko Studio.app"`.
  Only Apple silicon (arm64) is built.
- **Windows:** the installer is unsigned, so SmartScreen warns once.
- A failed platform leaves the release as a draft; the app keeps the last
  published one.
- Studio's local speech models and the mobile app download still come from
  upstream (they are data, not the fork).

## Use another Studio (codebox)

Device connections → Remote devices → add `https://studiohermes.<domain>` (or
`http://<codebox-ip>:8648`) → Switch to device. The app then runs no local
server. The tray's "Switch to this computer" goes back. In a remote Studio's
Browser panel, "Allow remote control" lets that Studio's agents use this
computer's desktop browser for the connection.

## Workshop node

Tray → **Workshop node…** turns this computer into a Workshop node
(Workshop's `docs/nodes.md`): the main Workshop sends jobs here and they run
in this computer's Docker.

1. Install Docker (Docker Desktop on Windows and macOS) and start it.
2. On the main Workshop, add `WORKSHOP_NODEKEY_<NAME>=<key>` (24+ characters)
   and restart it.
3. In the window: the Workshop address, this computer's name (its hive name),
   the key, and how many CPUs and how much memory to lend. Save, then Turn on.

The first Turn on builds `workshop:latest` from the Workshop repo (a few
minutes). The node runs as the container `hermes-workshop-node` with
`--restart unless-stopped`, so it keeps running when the app is closed; Turn
off removes it. The key is kept in the OS keychain and given to Docker only
through the environment; without a keychain (Linux with no secret service) it
is not saved.

What goes wrong:

- **"Docker is not running":** start Docker Desktop or the docker service.
- **"On, not connected yet"** for more than a minute: wrong address or key,
  or the main Workshop can't be reached. Show log says which.
- The node needs `--privileged` (its own rootless Docker inside). Docker
  Desktop allows it; some locked-down machines don't.
- GPUs: NVIDIA needs the NVIDIA container toolkit (or Docker Desktop's GPU
  support); `/dev/dri` works only on Linux.

## Forgejo

Tray → **Forgejo…** opens one window for both sides of Forgejo:

- **Studio's sign-in.** "Open Settings → Git forges" shows Studio (local or
  the remote one you picked) on that tab. The address, token and where repos
  go are saved there, in the active Hermes profile (`docs/forge.md`).
- **This computer as a runner.** A switch that makes this PC a Forgejo
  Actions runner, through its own Docker.

Runner setup:

1. Install Docker (Docker Desktop on Windows and macOS) and start it.
2. In Forgejo: Site administration (or an organization or repo) → Actions →
   Runners → Create new runner. Copy the registration token.
3. In the window: the Forgejo address, a runner name, the token, the labels
   (`name:docker://image`, one per line; workflows use `runs-on: name`), jobs
   at a time, CPUs and memory. Save, then Turn on.

Turn on downloads `data.forgejo.org/forgejo/runner:13` and
`docker:dind-rootless`, starts `hermes-forgejo-runner-docker` (a rootless
Docker on the private network `hermes-forgejo-runner`), registers once, and
starts `hermes-forgejo-runner`. Both keep running when the app is closed;
Turn off removes them and keeps the registration (volume
`hermes-forgejo-runner-data`).

Safety:

- Jobs run in the runner's own Docker, never this PC's, and get no Docker
  socket (`docker_host: "-"`).
- The registration token is kept in the OS keychain only until it is used,
  reaches Docker only through the environment of the one-off register
  container, and is deleted after registering.
- Changing the address or the runner name needs a new token.

What goes wrong:

- **"Forgejo did not accept the registration":** the token was used or
  expired, or the address is wrong. Make a new token and Save.
- **"On, not connected yet":** Forgejo can't be reached from Docker, or
  Actions is off in Forgejo. Show log says which.
- The default label `desktop` won't pick up jobs that say
  `runs-on: ubuntu-latest`. Add `ubuntu-latest:docker://node:22-bookworm`
  only if this PC should take those jobs too.
- `--privileged` is needed for the rootless Docker; some locked-down machines
  don't allow it.
