# Studio and Hermes in one Unraid container

Studio can't drive a Hermes agent on another machine. It runs the Hermes on its
own disk: the chat bridge loads Hermes's Python code, and sessions, profiles,
skills and gateways come from its own `HERMES_HOME`. So on Unraid, run Studio
and your Hermes fork together in one container, with one data folder.

## What you get

- **One image:** `Wizard815/hermes-agent` (your fork) with Studio built on top.
- **One folder:** `/mnt/user/appdata/hermes-studio`, mounted at `/opt/data`. It
  is the container's home folder, like a VM's:

  | Path in the folder | What |
  |---|---|
  | `.hermes/` | Hermes: `config.yaml`, `.env`, profiles, memories, skills, `state.db` |
  | `.hermes-web-ui/` | Studio: logins, projects, uploads, Test Lab |
  | `.config/`, `.local/`, `.android/`, ... | herdr, adb keys, git and ssh settings, installed CLIs |

- **Unraid permissions:** with `PUID=99` and `PGID=100`, Studio, Hermes, its
  gateways and herdr all run as `nobody:users`. Every file in the folder that
  isn't owned by 99:100 is given to 99:100 when the container starts, so files
  you copy in as root just work. Set `STUDIO_CHOWN=0` to turn that off.

## Get the image

Either pull the one GitHub builds (`.github/workflows/unraid-image.yml` runs on
every push to main, every Monday, and by hand):

```bash
docker pull ghcr.io/wizard815/hermes-studio:unraid
```

or build it on Unraid (about 30 minutes the first time):

```bash
git clone https://github.com/Wizard815/hermes-studio.git && cd hermes-studio
scripts/build-unraid-image.sh          # makes hermes-studio:unraid
```

## Run it

```bash
docker compose -f docker-compose.unraid.yml up -d
```

Open `http://<unraid-ip>:6060`. Settings are environment variables in
`docker-compose.unraid.yml`: `APPDATA`, `PORT`, `PUID`/`PGID`, `TZ`,
`STUDIO_IMAGE` (use `hermes-studio:unraid` for your own build), `ARGOS_URL`.

On the Unraid Docker page instead of compose: image as above, path
`/mnt/user/appdata/hermes-studio` → `/opt/data`, port 6060, and the variables
`PUID=99 PGID=100 PORT=6060 HOME=/opt/data HERMES_HOME=/opt/data/.hermes
HERMES_WEB_UI_HOME=/opt/data/.hermes-web-ui`.

## Move your agent from another machine

Stop Studio and Hermes on the old machine, then copy its home folders in:

```bash
docker stop hermes-studio
rsync -a old-box:~/.hermes/        /mnt/user/appdata/hermes-studio/.hermes/
rsync -a old-box:~/.hermes-web-ui/ /mnt/user/appdata/hermes-studio/.hermes-web-ui/
docker start hermes-studio
```

The container fixes the owners on start. Then point the apps that used the old
box (Omi, FAITH, Orb, UpstreamManager, DASH's Gadget address) at Unraid.

## What goes wrong

- **"Permission denied" on a file in the folder:** something outside the
  container changed it while it ran. Restart the container; it fixes owners on
  start.
- **The System page or clean rooms can't reach Docker:** mount
  `/var/run/docker.sock`. Studio joins the socket's group; a socket owned by
  root (gid 0) is refused, and the log says so.
- **Installing the agents' desktop screen fails:** that needs root. Use
  `PUID=0` (runs as root, as before) or build the fork's desktop variant.
- **Sandboxes and Test Lab:** these need the `sandbox-docker` sidecar from
  `docker-compose.yml`, a second container. Leave them out on Unraid unless you
  want them.
- **No `PUID` set:** Studio runs as root, exactly as before this change.
