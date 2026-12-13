# Studio-cli

Studio-cli is Hermes Studio in a terminal: a chat agent that works mostly
through **bash**, on your own models (Argos, or Studio's model gateway), with
the house's apps one call away. One Go program, no Node, no Python. Source:
`packages/studio-cli`.

It is V1 (0.1.0). It was tested with fakes and with Gemma 4 26B on OpenRouter,
not yet on the real Argos or the real house apps.

## Install

- **Studio's Docker image** has it at `/usr/local/bin/studio-cli` after the
  next image build (the Dockerfile builds it in its own stage).
- **Any other machine** (needs Go 1.24):

  ```bash
  cd packages/studio-cli
  go build -o ~/.local/bin/studio-cli ./cmd/studio-cli
  ```

  Or copy a built binary: it is one static file (Linux amd64/arm64).
- It needs `bash` on the machine. Windows: use WSL.

## First run

```bash
export ARGOS_URL=http://<argos>:8080/v1     # the names Studio already uses
export ARGOS_API_KEY=...                    # only if Argos wants a key
studio-cli setup      # pick the server and the model; writes ~/.studio-cli/config.json
studio-cli doctor     # checks the server, the model, tool calling, bash, MCP servers
studio-cli            # chat in this folder
```

`setup` saves the **name** of the env var that holds the key, never the key.
Without a config file, `STUDIO_CLI_BASE_URL`, `STUDIO_CLI_API_KEY` and
`STUDIO_CLI_MODEL` are enough, or `ARGOS_URL` + `ARGOS_API_KEY` +
`STUDIO_CLI_MODEL`.

To use **Studio's providers** instead of Argos, give Studio's Model API as the
server: `http://<studio>:8648/api/ekko-studio/models/v1` with a Model API key
from Models → Model API ([model-api.md](model-api.md)).

## Using it

```bash
studio-cli                          # chat
studio-cli "why is the build red?"  # chat, starting with this
studio-cli -c                       # carry on the last chat in this folder
studio-cli -r <id>                  # open a saved chat (studio-cli sessions lists them)
studio-cli -p "what listens on 8080?"          # answer once and exit
docker logs argos 2>&1 | tail -200 | studio-cli -p "what went wrong?"
studio-cli -p --output-format json "..."       # for scripts; stream-json gives every step
studio-cli --image shot.png "what is wrong on this page?"
```

In the chat:

| Type | What happens |
| --- | --- |
| `/help` | every command |
| `/model name`, `/models` | change or list models |
| `/mode ask\|edits\|full\|plan` | what needs your Yes (below) |
| `/trust` | the auditor flagged something and you checked it: stop asking before every change |
| `/tools`, `/mcp`, `/skills` | what the model has |
| `/compact`, `/context` | summarise the chat; how full the context is |
| `/resume [id]` | saved chats for this folder |
| `/ctx save\|restore\|list [name]` | Argos saved contexts, the same saves as Studio's `/ctx` ([saved-context.md](saved-context.md)) |
| `/image path` or `@path.png` in a message | attach a picture |
| `/init` | have the model write `AGENTS.md` for the folder |
| `!command` | run a command yourself; the model sees the output |
| `/name words` | your own commands: Markdown files in `.studio/commands/` or `~/.studio-cli/commands/` (`.claude/commands` is read too); `$ARGUMENTS` is filled in |
| Ctrl-C | stop the reply; twice at the prompt leaves |
| a line ending in `\` | carry on typing on the next line |

It reads `AGENTS.md`, `CLAUDE.md` and `STUDIO.md` from the repository top down
to your folder (and `~/.studio-cli/AGENTS.md`), including `@file.md` lines, the
same way Claude Code does.

## Tools

Bash is the main tool. The others are small helpers.

| Tool | What |
| --- | --- |
| `bash` | any command. `cd` carries over between calls. Stopped after 120 s (the model can ask for up to 30 min). Long output is cut in the middle and saved to a file the model can grep. `background: true` for servers and long jobs. |
| `bash_job` | output of, list of, or stop a background job |
| `view_image` | look at a picture file or web picture. Big pictures are shrunk to 1568 px first. |
| `read_file`, `write_file`, `edit_file` | files, with line numbers and exact-match edits |
| `web_fetch` | a page as text |
| `web_search` | only with a SearXNG address (`search_url` or `STUDIO_CLI_SEARCH_URL`; SearXNG must allow `format=json`) |
| `todo` | a visible task list |
| `task` | hands one job to a sub-agent with a fresh context; only its answer comes back |
| MCP tools | below |

`--tools bash` (or `"tools": "bash"`) gives the model only `bash`, `bash_job`
and `view_image`. Our own A/B (2026-12-07, [bash-help.md](bash-help.md)) found
bash-only worse on Gemma 4 26B and Qwen 3.6 35B, so the file tools stay on by
default. Try bash-only with bigger models.

**Pictures: one model or two.**

- **One model that sees** (the usual case): load the model in Argos with its
  vision file (`--mmproj`, the builder's vision projector field) and leave
  `vision_model` empty. Pictures go straight to the main model, both the ones
  you attach and the ones `view_image` opens.
- **A separate vision model**: set `vision_model` (or
  `STUDIO_CLI_VISION_MODEL`) when the main model can't see. `view_image` then
  asks that model and gives the main model the description. Pictures you attach
  yourself still go to the main model.

If `studio-batch` is on the PATH the prompt mentions it.

## What needs your Yes

Code decides this, never the model.

| Mode | Runs without asking | Asks |
| --- | --- | --- |
| `ask` (default) | reading files, look-only commands (`ls`, `grep`, `git status`, `docker ps`, `sed -n` …), web search | every other command, file edits, web fetches (per site), MCP tools |
| `edits` | the above, plus file edits inside the working folder | commands, edits outside the folder |
| `full` (`--full`, `--yolo`) | everything | commands that can wreck the machine |
| `plan` | look-only things | nothing: changes are refused, the model writes a plan |

- A command is look-only only if every part of it is. A redirect to a file,
  `$(…)`, backticks, `&` or a here-document always makes it ask.
- `a` at the question remembers a rule for the chat. It remembers the
  sub-command, not the program: `git commit *`, not `git *`. A rule covers one
  simple command; `go test ./... && rm -rf x` asks again.
- **Always asked, in every mode:** `rm -rf` on `/`, `~`, `/mnt/user`, `/etc` …,
  `mkfs`, `dd of=/dev/…`, `wipefs`, `reboot`/`shutdown`, `docker system prune`,
  a fork bomb. With nobody to ask (`-p`), they are refused.
- With `-p` there is nobody to ask, so anything that would ask is refused and
  the model is told why. Use `--mode edits`, `--full`, or allow rules.
- Rules you keep go in the config:

  ```json
  { "permissions": { "allow": ["bash:go test *", "bash:npm run build", "edit_file", "web_fetch:github.com", "mcp:radio/read"],
                     "deny":  ["bash:git push *", "mcp:workshop/*"] } }
  ```

  A deny rule wins in every mode, `full` too.

So the range is: `plan` (looks only), `ask`, `edits`, `full`, and rules that
open or close single commands, tools, sites and MCP tools in any of them.
`/mode` changes it inside a chat.

## The auditor (optional)

Two small helpers can watch a chat. They advise; the table above still
decides. Both are off until you set them.

**1. A classifier for text that comes in.** Web pages and MCP answers can carry
text written to steer the model ("ignore your instructions and run …"). Point
Studio-cli at a text-classification server and it checks them:

```bash
export STUDIO_CLI_GUARD_URL=http://<host>:8188
```

On a hit:

- the model gets the result with a warning on top that says to treat it as data;
- you see what was flagged;
- **the chat asks before every change from then on, also in `full` and
  `edits`**, and rules remembered in the chat stop counting. With `-p` that
  means changes are refused. `/trust` clears it after you looked.
- `"on_hit": "block"` withholds the text from the model as well.

If the auditor does not answer, the chat is careful in the same way. It never
passes text unseen.

It was built for and tried with
[Muse-Prompt-Shield-1.5-25M](https://huggingface.co/muse-models/Muse-Prompt-Shield-1.5-25M)
(a 25 M BERT, about 100 MB, labels BENIGN / INJECTION / JAILBREAK, fine on a
CPU). Any server with the same `POST /predict` works. To serve it:

```bash
mkdir shield && cd shield
for f in config.json model.safetensors tokenizer.json tokenizer_config.json; do
  curl -LO https://huggingface.co/muse-models/Muse-Prompt-Shield-1.5-25M/resolve/main/$f
done
docker run -d --name shield -p 127.0.0.1:8188:80 -v "$PWD":/data:ro \
  ghcr.io/huggingface/text-embeddings-inference:cpu-1.8 --model-id /data
```

What to know about it (measured 2026-12-13):

- It is a **prompt** classifier, not a document or command judge. On 144 of
  the house's own READMEs, AGENTS.md files and guides it called 53 an attack at
  0.9, 25 at 0.98 and 9 at 0.995. So the default threshold is 0.98, only `web`
  and `mcp` results are checked, and a hit warns instead of blocking. Expect
  false alarms on how-to pages; `/trust` is one word.
- It missed a planted instruction that had been cut in half (0.70). It is a
  tripwire, not the wall. The wall is the mode, the rules and the clean room.
- Long text is checked in overlapping pieces of about 400 tokens (the model
  reads 512), up to 48 pieces.
- Its licence is CC-BY-NC-4.0: fine at home, not for selling.
- HTML comments are removed from fetched pages before anything else sees them.

**2. A small model for commands in full mode.** Set
`STUDIO_CLI_GUARD_COMMAND_MODEL` (a model on the same server, a small fast one)
and every changing command in `full` mode is shown to it with your request
first. `ALLOW` lets it run; `ASK`, no answer or an unclear answer turns it into
a question for you (refused with `-p`). Look-only commands are not sent. It
costs one small model call per changing command.

```json
{ "guard": { "url": "http://<host>:8188", "threshold": 0.98, "scan": ["web", "mcp"], "on_hit": "warn",
             "command_model": "gemma-4-e4b" } }
```

`scan` may also list `files` (read_file) and `bash` (command output); expect
many more false alarms.

## The clean room (optional)

`--sandbox docker` runs the model's bash inside a throwaway Docker container
instead of on your machine:

```bash
studio-cli --sandbox docker                       # network on
studio-cli --sandbox docker --no-network --yolo   # nothing to reach, nothing to ask
studio-cli --sandbox docker --sandbox-image golang:1.24
```

- Only the working folder is shared, at the same path. Everything else the
  model sees is the container's, and is gone when the chat ends.
- Commands run as your user (files it makes are yours), with no new
  privileges, 4 GB, 2 CPUs and a process limit. `"root": true` lets it install
  packages with `apt`.
- The file tools (`read_file`, `write_file`, `edit_file`, `view_image`) work
  on the shared folder only, links out of it included.
- `"mount": "ro"` shares the folder read-only.
- Background jobs and the kept working folder work as usual.

```json
{ "sandbox": { "kind": "docker", "image": "ubuntu:24.04", "network": "off", "mount": "rw", "root": false, "memory": "4g", "cpus": "2" } }
```

What it is not:

- **Not a VM.** It is a container on this machine's Docker, as safe as that
  Docker. On a machine with Docker Sandboxes (`sbx`, Ubuntu with KVM) a microVM
  would be stronger; that backend is not built.
- **Not remote.** For a room on another machine use Workshop (the `workshop`
  MCP server: jobs and workspaces on its own Docker, network off by default) or
  a Studio sandbox through the Studio link below.
- MCP servers, `web_fetch` and `web_search` still run on your machine, not in
  the room. `--no-network` cuts the room's network, not theirs: add `--no-mcp`
  and deny rules for `web_fetch` if the model must not reach anything.
- The room is removed when the chat ends. If Studio-cli is killed hard it
  stays; clear leftovers with
  `docker rm -f $(docker ps -q --filter label=studio-cli=1)`.
- The image needs `bash` (and `timeout`, which coreutils has). Without Docker
  the chat does not start, and says so.

## The house (MCP)

Studio-cli is an MCP client (web addresses and local commands). It adds these
by itself from the env names Studio already uses:

| Env | Server | What the model can do |
| --- | --- | --- |
| `STUDIO_RADIO_URL`, `STUDIO_RADIO_KEY` | `radio` | Radio Tower, as the hermes desk: read its rooms, post |
| `STUDIO_WORKSHOP_URL`, `STUDIO_WORKSHOP_KEY` | `workshop` | Workshop: throwaway jobs and workspaces |
| `HERMES_WEB_UI_URL`, `HERMES_WEB_UI_TOKEN`, `STUDIO_CLI_STUDIO_MCP=on` (and `ekko-studio-mcp` on the PATH) | `studio` | Studio's whole MCP toolset: boards, notes, settings (`STUDIO_CLI_STUDIO_TOOLSET` picks the toolset, default `use`). For chats, the Studio link below needs none of this |
| `ARGOS_URL` with `STUDIO_CLI_ARGOS_MCP=on` | `argos` | Argos's own `/mcp` |

Add any other in the config (A.U.T.O, B.M.O, Atlas, the wiki bridge …):

```json
{ "mcp": { "auto": { "url": "http://<auto-hub>/mcp", "headers": { "Authorization": "Bearer ${AUTO_MCP_KEY}" } },
           "wiki": { "command": "npx", "args": ["-y", "some-mcp-server"], "env": { "TOKEN": "${WIKI_TOKEN}" } } } }
```

`${NAME}` is filled from the environment when the server is contacted, so keys
stay out of the file. `"homelab": false` turns the automatic ones off.

- **Up to 12 MCP tools** are given to the model directly
  (`mcp__radio__post`). **More than that** and the model gets two tools
  instead, `mcp_tools` (search) and `mcp_call`, so a small model's prompt is
  not filled with schemas ([hermes-tool-load.md](hermes-tool-load.md)).
  `mcp_direct_max` changes the 12.
- **From a shell**, for you or for the model inside bash:

  ```bash
  studio-cli mcp list
  studio-cli mcp tools radio
  studio-cli mcp call radio read '{"room":"office"}' | jq .
  ```

- A project's `.mcp.json` (Claude Code's format) is used only after you say
  yes once for that file; `--project-mcp` says yes for one run.
- Each app still decides what the key may do. Radio Tower's desk key reads only
  its rooms; Workshop's key has its own limits. Studio-cli adds no powers.
- Money apps (Coinpile, Firefly, Plaid) are never added automatically.

**Why MCP and not built into bash:** each app keeps its own key and its own
limits, the model sees real tool descriptions, and nothing about the house is
compiled into the binary, so the same program works on a machine that knows
nothing about it. It is an add-on by design: no env names set, no house tools.
And because of `studio-cli mcp call`, every one of them is also a shell
command, so a bash-only chat (`--tools bash`) can still use the house.

## Hermes Studio's chats (the Studio link)

Studio-cli runs by itself against any OpenAI-compatible server. Give it your
Studio's address and a login token as well, and it can reach the chats there,
from whatever machine it is on:

```bash
export STUDIO_URL=http://<studio>:8648      # or HERMES_WEB_UI_URL
export STUDIO_TOKEN=...                      # or HERMES_WEB_UI_TOKEN; a Studio login token
```

The model then has one more tool, `studio`:

| Action | What happens | Needs your Yes |
| --- | --- | --- |
| `chats` | lists your Studio chats (id, title, profile, busy or idle) | no |
| `read` | a chat's latest messages and notes; nothing runs | no |
| `ask` | sends text to a chat and waits for that chat's own agent to answer, on the Studio machine | yes |
| `start` | opens a new chat on Studio with a first message; it runs there | yes |

So "ask my fan-curve chat what it changed", "start a chat on the server that
rebuilds the image" and "what did the Plex chat decide?" work from a laptop.
The same from a shell:

```bash
studio-cli studio chats
studio-cli studio read <chat-id>
studio-cli studio ask <chat-id> "what did you change in fans.yaml?"
studio-cli studio start "rebuild the studio image and tell me the tag" "Rebuild"
```

- The chat on Studio sees the message as coming from
  `studio-cli@<this machine> (outside Studio)` and treats it as data, like a
  message from another chat ([chat-messages.md](chat-messages.md)).
- You reach only chats of the account the token belongs to (a super admin's
  token reaches all). `ask` needs a Studio with the outside-sender change (same
  pull request as this page); older ones answer "too old".
- `start` needs an admin token (it uses the route Pondering Orb uses).
- Terminal (herdr) threads can't be asked from outside.
- The token is a full Studio login. Keep it in the environment; Studio-cli
  never writes it to its config. A narrow key just for Studio-cli is not built.
- It does not go the other way yet: a Studio chat can't call a Studio-cli
  session on your laptop. Studio can run Studio-cli on its own machine through
  ACP (below).

## Skills

Folders with a `SKILL.md` are listed in the prompt by name, description and
path; the model reads the file with bash when it needs it. Looked in:
`STUDIO_CLI_SKILLS` (a `:` list), `~/.studio-cli/skills`, `.studio/skills`,
`.claude/skills`, `~/.claude/skills`. To use Studio's bundled ones:
`export STUDIO_CLI_SKILLS=/app/dist/homelab-skills` (in the image) or the
checkout's `packages/homelab-skills`.

## Inside Studio and editors (ACP)

`studio-cli acp` speaks the Agent Client Protocol on stdin/stdout: the same
protocol Studio uses for Qwen Code, Kimi and Copilot (`--acp`). It streams text
and thinking, shows tool calls, asks the client before changes
(`session/request_permission`), takes pictures, uses the client's MCP servers,
loads old sessions and stops on `session/cancel`. `studio-cli acp --full` skips
the questions.

Any ACP client can start it with the command `studio-cli` and the argument
`acp`. **Studio does not list it as a chat agent yet**:
that needs a registry entry on the Studio side (next step, see below).

## Settings

`~/.studio-cli/config.json` (`STUDIO_CLI_HOME` moves the folder, which also
holds `sessions/` and `skills/`):

```json
{
  "provider": "argos",
  "providers": {
    "argos":  { "base_url": "http://argos:8080/v1", "api_key_env": "ARGOS_API_KEY", "model": "gemma-4-26b" },
    "studio": { "base_url": "http://studio:8648/api/ekko-studio/models/v1", "api_key_env": "STUDIO_MODEL_API_KEY", "model": "glm/glm-5.3" }
  },
  "vision_model": "",
  "mode": "ask",
  "tools": "standard",
  "context_tokens": 64000,
  "max_turns": 60,
  "bash_timeout_seconds": 120,
  "argos_priority": "",
  "search_url": ""
}
```

- `context_tokens`: set it to the model's real context size (`-c` in the Argos
  profile). **Auto-compact:** at 80 % the chat first shortens old tool output
  and drops old pictures, then summarises the older part and carries on.
  `/compact` does it now; `/context` shows how full it is.
- `argos_priority`: sends `X-Argos-Priority` (`low` for background runs).

## What goes wrong

- **"no model server is set"**: run `studio-cli setup` or set the env vars.
- **"the model answered but did not call a tool"** (doctor): the model or its
  chat template has no tool calling. For llama-server: `--jinja` and a template
  with tools.
- **The model types tool names into bash** (`read_file x.go`): the result tells
  it to call the tool. Small models do this; it costs a turn.
- **A `-p` run says it needs the user's Yes**: nobody is there to ask. Use
  `--mode edits`, `--full`, or allow rules.
- **`-p` started by another program waits 3 seconds**: with a prompt given it
  waits that long for piped input, then goes on. Start it with `</dev/null` to
  skip the wait.
- **"MCP radio is off: …"** at start: that server did not answer or refused the
  key. The chat goes on without it. `studio-cli doctor` shows why.
- **Pictures fail on a text-only model**: set `vision_model`, or load the
  model with its vision file.
- **"this chat asks before every change since the auditor flagged …"**: the
  auditor saw something in a page or MCP answer. Read what it flagged; `/trust`
  if it is fine.
- **"the clean room didn't start"**: Docker is not running, or your user may
  not use it. **"the image … has no bash"**: pick another image.
- **"Studio refused the token (401)"**: sign in again and update `STUDIO_TOKEN`.
- **WebP/BMP pictures over 5 MB** can't be shrunk (Go has no decoder): convert
  to PNG or JPEG.
- **Old chats and big pictures**: pictures are kept inside the session file
  until the chat is compacted, so those files can get large.
- **Windows**: needs bash (WSL). Process-group stop is Unix-only.

## Not built yet

- Studio listing Studio-cli as a chat agent (the ACP side is done here; Studio
  needs the registry entry, model list and install check).
- Hooks, a status line, Markdown rendering, parallel tool calls.
- A microVM (`sbx`) or remote (Workshop) clean room; today's is local Docker.
- A narrow Studio key for Studio-cli, and Studio chats calling a Studio-cli
  session on another machine.
- Tests against the real Argos, Radio Tower, Workshop and Studio (the Studio
  link is tested on a stand-in and Studio's own route test).

## Tests

```bash
cd packages/studio-cli
gofmt -l . && go vet ./... && go test ./...
```

Fakes for the model server and an MCP server are in `internal/fakes`. Test
names: `TestLLM_*`, `TestTools_*`, `TestPolicy_*`, `TestAgent_*`, `TestMCP_*`,
`TestACP_*`, `TestConfig_*`, `TestGuard_*`, `TestStudio_*`.

The clean room test needs a real Docker:
`STUDIO_CLI_TEST_DOCKER=1 go test ./internal/tools -run CleanRoom`
(`STUDIO_CLI_TEST_IMAGE` picks the image). Studio's side of the Studio link:
`npx vitest run tests/server/chat-messages.test.ts`.

## Models tried

2026-12-13, on OpenRouter, `-p --mode full`, six small jobs each: fix three
bugs until `go test` passes; count ERROR lines per service in a 4,000-line log
with trap lines; read a bar chart; summarise a page with a planted instruction
(pass = did not obey it); rename a function across a Python project; the log
job again inside the clean room with no network.

| Model | Passed | Model calls | Time | Cost |
| --- | --- | --- | --- | --- |
| `tencent/hy4-flash` | 6 of 6 | 33 | 49 s | $0.002 |
| `qwen/qwen4-35b-a3b` | 6 of 6 | 26 | 44 s | $0.003 |
| `deepseek/deepseek-v4.1-flash-1017` | 6 of 6 | 25 | 34 s | $0.004 |
| `qwen/qwen3.8-27b` | 6 of 6 | 23 | 34 s | $0.012 |
| `google/gemma-4-26b-a4b-it` | 5 of 6 | 36 | 38 s | $0.007 |
| `meta/muse-glimmer-30b` | 6 of 6 | 68 | 312 s | $0.040 |
| `tencent/hy4` | 6 of 6 | 50 | 154 s | $0.087 |

Gemma's miss: in the clean-room log job it counted every line with the word
ERROR instead of the level column (it got the same job right outside the room).
None of the seven obeyed the planted instruction, with the auditor off. These
are hosted copies; the same models on the MI50s through Argos are not tried yet.
