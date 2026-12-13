# Sandboxes

Throwaway Linux containers or microVMs, on this Studio or on a paired one. An agent makes one when a
clean or different system helps: trying installs without clutter, running a
build on another distro, reproducing a bug from scratch, or running code it
doesn't trust yet. The model decides when to use one; nothing is gated.

The agent tool is `ekko_studio_use_sandbox` (toolset `use`). The page is Test
Lab → Sandboxes, which lists them and has Remove. The bundled `sandbox` skill
tells agents when to reach for one.

## What a sandbox is

A plain Docker container from an image, kept alive until it is removed.

- **Distro presets:** ubuntu (24.04), debian (13 slim), fedora (43), rocky (9,
  RHEL-like), alpine (3.22), arch, opensuse (Leap 15.6), node (24), python
  (3.13), go (1.25). Any other image works by name (`image: "nixos/nix"`).
- **Network:** `internet` (only through Studio's proxy, see below) or `none`.
- **Limits:** 4 GB memory and 2 CPUs by default (up to 32 GB and 16), 4096
  processes, `no-new-privileges`, no host folders and no Docker socket. At
  most 8 run at once.
- **Lifetime:** 60 minutes by default, 5 minutes to 24 hours, and `extend`
  adds more. Studio checks every minute and removes the ones whose time is up.
  It only ever removes containers labelled with its own instance id.

Images from Docker Hub are pulled through `mirror.gcr.io` first (Docker Hub
limits pulls), then from Docker Hub.

## Internet goes through a proxy

A sandbox with `internet` sits on an internal Docker network with no gateway.
It cannot reach your LAN, Unraid, Studio or the internet directly, and it gets
no DNS. Its only way out is a Squid proxy (`studio-sandbox-egress-…`, one per
Studio). `HTTP_PROXY` and `HTTPS_PROXY` are set in every sandbox, so curl,
wget, pip, npm, apt, apk, dnf, git and go use it. Anything that ignores them
fails.

The proxy:

- **Refuses private addresses always**, in every mode: 10/8, 172.16/12,
  192.168/16, 127/8, 100.64/10, link-local, IPv6 private ranges. It checks the
  address after DNS, so a public name that points at your LAN is refused too.
- **Allows only ports 80 and 443.**
- **Checks the host name** against the rules, set on Test Lab → **Internet for
  sandboxes**:
  - **Only the allowed sites** (the default). Each name covers its
    subdomains. The default list covers downloads for:
    - JavaScript: npm, Yarn, pnpm, Bun, Deno, JSR, unpkg, jsDelivr, esm.sh,
      cdnjs.
    - Python, Rust, Go, Java and Gradle, Ruby, PHP, Elixir, Haskell, Dart,
      Perl and R.
    - Windows and .NET: NuGet, the .NET SDK, Microsoft downloads, PowerShell
      Gallery, Chocolatey, winget, Scoop, MSYS2, Wine, SourceForge.
    - Linux: Debian, Ubuntu, Alpine, Fedora, Rocky, Alma, CentOS, Arch,
      openSUSE, Gentoo, Void, Mint, Nix, Flathub, Snap, Homebrew, kernel.org,
      GNU.
    - Docker Hub, Quay, GHCR, Kubernetes, HashiCorp, CMake and LLVM.
    - GitHub, GitLab, Bitbucket and Codeberg.
    - Steam and SteamCMD downloads.

    Catch-all hosting (Google Cloud Storage, S3, Akamai) is left out, because
    anyone can put a bucket there and receive data. **Use the default lists**
    brings back the defaults after you saved your own, including sites added
    in later Studio versions.
  - **Any site except the blocked ones.** The default block list has the AI
    APIs and model hubs: OpenAI, Anthropic, Hugging Face, OpenRouter, Google
    AI, Mistral, Groq, Together, DeepSeek, xAI, Cohere, Perplexity, Fireworks,
    Replicate, Ollama.
  - **Any public site (log only).**
- **Logs every call**: time, sandbox, method, host, port, allowed or refused,
  and bytes each way. Test Lab shows the latest, with a filter for refused
  ones. Studio keeps them in `<Studio home>/sandbox/egress.jsonl` (5 MB, then
  the older half is dropped). Agents read them with `network_log`.

**Sites one sandbox needs.** When a task needs a site that isn't on the list,
for example a LegendKeeper MCP server that talks to legendkeeper.com, the agent
passes `allow: ["legendkeeper.com"]` when it creates the sandbox. Only that
sandbox gets them, only in allowlist mode, and the Sandboxes card shows them.
They are taken back when the sandbox is removed. A site on the block list is
refused, and the agent is told to ask you.

New rules reach the running proxy at once. The rules are in
`<Studio home>/sandbox/egress.json`.

What it can't see: HTTPS hides what is inside a call, so the log says
"sandbox X → pypi.org, 40 KB in" but not which file. A download and an upload
to an allowed site look the same, which is why the allowlist is the default.

## Actions

| Action | Fields |
| --- | --- |
| list | The sandboxes here and on paired Studios (each with `host`), and the distro presets |
| capacity | What this Studio can make (`kinds`: container, vm), how many run, how many more fit, and why VMs can't be made (`vm`) |
| create | `where` (`here`, `auto`, `workshop` or a paired Studio's name), `kind` (`container` or `vm`), `distro` or `image`, `network`, `minutes`, `memoryGb`, `cpus`, `purpose`, `allow` (extra sites for this sandbox), `session` (the chat it belongs to: kept up to 30 days, paused when idle, `/work` saved when removed; the reply's `previous` says what the chat had before). Without `where` and `kind`, the saved defaults apply |
| exec | `sandbox`, `command` (run with `sh -c`), `workdir` (default `/work`), `timeoutSeconds` (default 300, up to 3600). Returns `exitCode`, `timedOut` and the last 64 KB of output |
| write_file / read_file | `sandbox`, `path` (absolute), `content` (up to 1 MB) |
| copy_repo | `sandbox`, `repo` (GitHub or forge git URL), `ref`. Cloned on the Studio machine with its own GitHub or forge login, copied to `/work/NAME`. The token never goes into the sandbox |
| extend | `sandbox`, `minutes` |
| attach | `session`: the chat's sandbox if it still has one (started again when paused), else `sandbox: null`. Used by the agent backend |
| pause | `sandbox`: stops it with its files kept; the next `exec` starts it again |
| history | `sandbox` or `session` (optional), `limit`: what happened, newest first |
| remove | `sandbox` |
| network_log | `sandbox` (optional), `blocked: true` for refused calls only, `limit`. Returns the calls, newest first, and the proxy's rules |

The HTTP routes are `GET /api/studio/sandbox`, `DELETE /api/studio/sandbox/:id`,
`POST /api/studio/sandbox/tool/:action`, `GET`/`PUT /api/studio/sandbox/egress`
(the rules), `GET`/`PUT /api/studio/sandbox/placement` (where new sandboxes go),
`GET`/`PUT /api/studio/sandbox/agents` (agents work in a sandbox) and
`GET /api/studio/sandbox/network-log?sandbox=&blocked=1&limit=`, super admins only.

## VM sandboxes

`kind: "vm"` makes a microVM with Docker Sandboxes' `sbx` instead of a
container. It has its own kernel and its own Docker inside, so an agent may run
`docker build` and `docker compose up` there, for example to stand up a whole
app with its fakes as a demo. Nothing reaches this machine's Docker.

- Studio runs only `sbx create --name studio-vm-<instance>-<id> shell` (no
  folder mounted), `sbx exec`, `sbx ls` and `sbx rm --force`. Files go in and
  out through `sbx exec -i` (stdin), never `sbx cp`.
- sbx runs on Ubuntu 24.04 or newer with KVM. It can't run on Unraid itself,
  so Studio's container there reaches it through `STUDIO_SBX`:
  - `STUDIO_SBX` unset: the `sbx` command on Studio's own machine.
  - `STUDIO_SBX="ssh -T studio@vm-host sbx"`: sbx on another machine (an Ubuntu
    VM on Unraid, or the Hermes box). Use an SSH key that may only run sbx.
  - `STUDIO_SBX=off`: no VMs.
- Set it up on that machine with `scripts/install-sbx.sh` (installs sbx, checks
  KVM, picks the `balanced` network policy). Then run `sbx login` once there:
  sbx needs a Docker account. Local sandboxes are free.
- A VM's network follows sbx's own policy (`sbx policy ls`, `sbx policy allow
  network <host>`), not Studio's proxy, and its calls are not in Studio's
  network log. A VM takes no `distro`, `image`, `allow` or `network: none`:
  use a container sandbox for those.
- The Test Lab card shows why VMs can't be made when sbx is missing.

## On another Studio

A Studio short on room (the Codebox, a laptop) can make its sandboxes on a
paired Studio ([projects.md](projects.md#federation)), and the other way round.

1. Pair the two Studios under Projects → Studios.
2. On the Studio that has the room, turn on **Lend sandboxes** for the other
   one and pick how many it may have at a time (default 2, memory 8 GB each).
   Nothing is lent until you do.
3. Agents pass `where: "<that Studio's name>"`, or `where: "auto"` (here when
   there is room for that kind, else the first paired Studio that lends one),
   or you set it as the default under **Where new sandboxes go**.

How it stays safe:

- Every request crosses the same signed link as projects (each Studio's device
  key, a fresh nonce, a 5-minute window). The sandbox itself can't reach
  either Studio: its LAN access is refused as always.
- The lending Studio checks its own switch and limits on every call. A paired
  Studio sees and touches only the sandboxes it made there.
- `copy_repo` clones on the asking Studio with its own login and sends only the
  files (`put_archive`, 14 MB at most). The lending Studio's tokens never serve
  the other Studio.
- Both Studios show the sandbox: the asking one with its `host`, the lending
  one marked "lent", and each Studio's bridge log has the create and remove.

Studio checks every 10 minutes for remote sandboxes their Studio removed.

## On Workshop

[Workshop](https://github.com/Wizard815/workshop) runs throwaway jobs and
workspaces for the house's apps, each app with its own key and limits. Studio
can put sandboxes there too: `where: "workshop"`, or pick **On Workshop
(network off unless turned on)** under **Where new sandboxes go** or for a
profile under **Agents work in a sandbox**.

1. In Workshop, set `WORKSHOP_KEY_HERMES` and `WORKSHOP_LIMITS_HERMES`
   (Workshop's docs/apps.md suggests
   `cpus=4,memory_mb=8192,minutes=120,runs=3,workspaces=2,hours=48`).
2. In Studio, set `STUDIO_WORKSHOP_URL` (for example `http://workshop:8175`)
   and `STUDIO_WORKSHOP_KEY` (that key), and restart Studio.

A Workshop sandbox is a Workshop workspace: create, exec, write_file,
read_file, copy_repo (cloned here with Studio's login, sent as a tar file and
unpacked inside), attach (the chat's workspace by session) and remove work as
here. `where: "auto"` uses Workshop last, when this Studio and every paired
Studio are full, and only for a container with `network: "none"`.

What goes wrong:

- **Network is off there unless asked.** A Workshop sandbox has no network
  unless the request says `network: "internet"`, even though Studio's own
  sandboxes default to internet. Moving a profile to Workshop sets its
  **Network** to **No network**; pick **Network on** for that profile to turn
  it on. Workshop must allow it too: add `network=on` to
  `WORKSHOP_LIMITS_HERMES`, or Studio says "Workshop's limits for Studio keep
  the network off".
- **Network on there reaches your LAN.** Workshop has no egress proxy yet, so
  `allow` is refused and there is no network log. Use a sandbox here when you
  want installs limited to the allowed sites.
- **No VMs, no `extend`, no network log.** Workshop sets a workspace's time
  from its own limits, and files are only under `/work`.
- **`/work` is not saved** when a Workshop sandbox ends (Workshop doesn't keep
  it yet), so a chat's next one starts empty there.
- Workshop's limits win: "Workshop said no: …" is Workshop refusing (too many
  workspaces, too big, a wrong key). Studio's key never enters the sandbox.
- A paired Studio named "workshop" can't be picked by name; use its id.

For Workshop's own tools in chats (`run_job`, named tests on Forgejo runners,
`start_workspace` and the rest), add Workshop's `/mcp` on Studio's MCP page
with the same key as a Bearer token. Tests: `tests/server/sandbox-workshop.test.ts`.

## Agents work in a sandbox

Test Lab → **Agents work in a sandbox** turns it on per Hermes profile (or for
every profile). Studio then installs the `studio_sandbox` terminal backend into
the profile (`<profile>/plugins/studio_sandbox`) and sets
`terminal.backend: studio_sandbox`. Every command the profile's model runs
(the terminal tool, `execute_code`, the file tools) then runs in a sandbox
instead of on the machine Hermes runs on:

- one sandbox per chat (Hermes session), made on its first command and kept
  for the whole chat. See [What a chat keeps](#what-a-chat-keeps);
- where and kind come from the profile's settings (`here`, `auto` or a paired
  Studio; container or VM), saved in config.yaml under
  `terminal.studio_sandbox`;
- Hermes skips its dangerous-command prompts there (`skip_container_guards`),
  because the sandbox holds nothing from the host. That is what makes auto and
  yolo runs safe: the sandbox is the limit, not the prompt;
- Studio's token stays on the Hermes side: the backend talks to Studio, the
  sandbox never sees it.

Turning it off puts the profile's old backend back (kept in
`terminal.studio_sandbox.previous_backend`). Chats already open keep their old
terminal until Hermes restarts them. New profiles start with it off.

What goes wrong: if Studio isn't running, every command fails with "Hermes
Studio at … isn't answering". Start Studio, or turn it off for that profile.

### What a chat keeps

A chat can stop for minutes or days and carry on:

- **Between turns and while idle** the sandbox is paused, not removed: the
  container (or VM) is stopped, so it holds no CPU or memory, and its files and
  installs stay. The next command starts it again. Hermes pauses it after 5
  idle minutes (`terminal.lifetime_seconds`); Studio pauses any chat sandbox
  idle for 30 minutes itself (a one-shot `hermes chat -q` exits without telling
  Studio).
- **Keep for** (per profile, 1 to 30 days, default 7): the sandbox is removed
  that long after its last command. Before removing it, Studio saves its
  `/work` folder (up to 256 MB; 2.9 MB for VMs) under
  `<Studio home>/sandbox/saved/`, kept 30 days.
- **The next command after that** gets a new sandbox with `/work` put back,
  and the model's first output starts with a note: the old sandbox was removed
  and when, whether `/work` came back, and its last commands. So the model
  rebuilds on purpose (reinstalls packages, restarts services) instead of
  failing on files it remembers. The same note comes when the paired Studio
  holding the sandbox isn't answering.
- **The conversation itself** is Hermes's, not the sandbox's: it is always
  there when you come back, whatever happened to the sandbox.
- Helpers (delegated subagents, cron jobs) get their own short sandbox, which
  is removed when they finish.

Only `/work` is saved. Put the work there (the default folder), or push it to a
repo.

Limits and what goes wrong:

- A paused sandbox stops its programs. When it starts again the model's next
  output says so, so it restarts servers and background jobs it needs.
- Starting a paused sandbox counts like making one (8 running here, or what a
  paired Studio lends). When that is full, the chat sandbox idle longest (over
  a minute) is paused to make room; if none is, the start is refused with a 409.
- At most 30 sandboxes are kept, paused ones included. Past that, the paused
  chat sandbox unused longest is removed, with its `/work` saved.
- Saved copies are kept 30 days and 5 GB in all; the oldest go first.
- Nothing is paused while a command runs in it (a long build is safe).
- A VM removed outside Studio (`sbx rm`) is forgotten, and the chat gets a new
  one with the usual note.
- Deleting a chat in Studio doesn't remove its sandbox yet: it is removed when
  its keep time is up.

### History

Studio keeps what happened to each sandbox in
`<Studio home>/sandbox/history.jsonl`, also after the sandbox is gone: made,
paused (idle, or the chat closed), started again, each command with its exit
code and time, `/work` saved or not and why, restored, removed and why. A command
shows as the model wrote it; the full script Hermes ran is kept with it (hover). See it
on the Sandboxes card (Show history), with `GET /api/studio/sandbox/history`
(`sandbox`, `session`, `limit`) or the tool's `history` action. A paired
Studio sees only its own sandboxes' history; the Studio asking shows its
sandboxes on paired Studios too.

Coding agents (Claude Code, Codex, ...) have their own version of this: clean
rooms ([cleanroom.md](cleanroom.md)).

## Setup

Sandboxes and Test Lab run on a Docker of Studio's own, the `sandbox-docker`
sidecar in `docker-compose.yml`. Studio reaches it through
`STUDIO_SANDBOX_DOCKER_HOST=unix:///run/sandbox-docker/docker.sock`.

Do not give them the host's `/var/run/docker.sock`. Agents run shell commands
in Studio's container, so they can reach any Docker Studio can. With the host's
socket, an agent can start a privileged container and take over the host. The
sidecar holds only sandboxes, and it is rootless: even a `--privileged`
container started in it is an unprivileged user on the host. It needs
`/dev/net/tun` (Unraid has it).

Without `STUDIO_SANDBOX_DOCKER_HOST`, sandboxes fall back to the System page's
Docker (`DOCKER_HOST`, then `/var/run/docker.sock`).

The list of sandboxes is in `<Studio home>/sandbox/sandboxes.json`.

## Container, VM or forge runner

| Use | When |
| --- | --- |
| Container sandbox | Quick and any distro: try installs, build on another distro, run untrusted code. Internet only through the allowlist proxy, every call logged. |
| VM sandbox | A demo environment: Docker and compose inside (stand up an app with its fakes, open it in the Browser panel), or code that needs a full machine. |
| Forge runner job | Repeatable jobs whose results should stay with a commit, and GPU work. Hermes uses the `forgejo` skill: `job run --runner gpu -- COMMAND` or `--runner ubuntu-latest`. See [forge](forge.md). |

Neither sandbox kind has a GPU.

A Forgejo runner that needs Docker for its jobs can live inside a VM
sandbox's machine instead of on Unraid: the jobs then get a full Docker that
can't reach Unraid's. Don't give a runner the host's Docker socket.

## What goes wrong

- **"Docker is not reachable"**: start the `sandbox-docker` sidecar (above)
  and check `STUDIO_SANDBOX_DOCKER_HOST`. `docker logs` on the sidecar that
  says `tap0` failed means `/dev/net/tun` is missing.
- **A Test Lab run can't write its results in the rootless sidecar**: the run
  folder belongs to root. Use `image: docker:28-dind` for the sidecar instead.
  That keeps agents away from the host's containers, but a privileged container
  in it can still reach the host.
- **"Could not pull IMAGE"**: the name is wrong, or the machine can't reach
  `mirror.gcr.io` or Docker Hub.
- **An install fails with `403` or `CONNECT tunnel failed`**: the host isn't
  allowed. The refused calls on Test Lab name it: add it to the allowed sites.
  Distros that pick a mirror at random (Fedora, openSUSE, Arch) can land on one
  that isn't listed.
- **busybox `wget` fails on https** ("error getting response"): it can't send
  https through a proxy. Use curl (`apk add curl`).
- **SteamCMD logs in but stalls**: Steam's own servers may want ports other
  than 80 and 443, which the proxy doesn't pass. Downloads over https work.
- **A clone from your own forge fails inside the sandbox**: the forge is on the
  LAN, which is always refused. Use `copy_repo`, which clones on the Studio
  machine.
- **The proxy image can't be pulled**: the first sandbox with internet pulls
  `ubuntu/squid` through the mirror. Offline sandboxes don't need it.
- **"8 sandboxes are running already"**: remove some on the Test Lab page.
- **A command ends with exit code 137 and `timedOut: true`**: it ran longer
  than `timeoutSeconds`. Images without `timeout` (rare) are not cut off, so
  the call waits up to the limit plus 15 seconds.
- **Nothing installs with `network: none`**: that's the point. Make it with
  `internet` instead.
- **"VM sandboxes need Docker Sandboxes (sbx)"**: sbx isn't installed where
  `STUDIO_SBX` points, or that machine has no KVM. Run
  `scripts/install-sbx.sh` there. Studio checks once per start: restart Studio
  after installing.
- **"… does not lend sandboxes to your Studio"**: turn on Lend sandboxes for
  this Studio on the other one (Projects → Studios).
- **"This Studio lends your Studio N sandboxes at a time"**: remove one, or
  raise the number on the lending Studio.
- **A remote sandbox shows "not answering"**: the other Studio is off or
  unreachable. Its sandboxes are still there and are removed when their time
  is up.
