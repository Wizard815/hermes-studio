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

**Pictures with a model that can't see:** set `vision_model` (or
`STUDIO_CLI_VISION_MODEL`). `view_image` then asks that model and gives the
main model the description. Pictures you attach yourself still go to the main
model.

If `studio-batch` is on the PATH the prompt mentions it.

## What needs your Yes

Code decides this, never the model.

| Mode | Runs without asking | Asks |
| --- | --- | --- |
| `ask` (default) | reading files, look-only commands (`ls`, `grep`, `git status`, `docker ps`, `sed -n` …), web search | every other command, file edits, web fetches (per site), MCP tools |
| `edits` | the above, plus file edits inside the working folder | commands, edits outside the folder |
| `full` (`--full`) | everything | commands that can wreck the machine |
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

## The house (MCP)

Studio-cli is an MCP client (web addresses and local commands). It adds these
by itself from the env names Studio already uses:

| Env | Server | What the model can do |
| --- | --- | --- |
| `STUDIO_RADIO_URL`, `STUDIO_RADIO_KEY` | `radio` | Radio Tower, as the hermes desk: read its rooms, post |
| `STUDIO_WORKSHOP_URL`, `STUDIO_WORKSHOP_KEY` | `workshop` | Workshop: throwaway jobs and workspaces |
| `HERMES_WEB_UI_URL`, `HERMES_WEB_UI_TOKEN` (and `ekko-studio-mcp` on the PATH) | `studio` | Studio itself: chats, boards, notes (`STUDIO_CLI_STUDIO_TOOLSET` picks the toolset, default `use`) |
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
  profile). At 80 % the chat first shortens old tool output and drops old
  pictures, then summarises the older part.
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
- **Pictures fail on a text-only model**: set `vision_model`.
- **WebP/BMP pictures over 5 MB** can't be shrunk (Go has no decoder): convert
  to PNG or JPEG.
- **Old chats and big pictures**: pictures are kept inside the session file
  until the chat is compacted, so those files can get large.
- **Windows**: needs bash (WSL). Process-group stop is Unix-only.

## Not built yet

- Studio listing Studio-cli as a chat agent (the ACP side is done here; Studio
  needs the registry entry, model list and install check).
- Hooks, a status line, Markdown rendering, parallel tool calls.
- A sandbox of its own. To box a run, start it inside a Workshop workspace or a
  Studio clean room.
- Tests against the real Argos, Radio Tower and Workshop.

## Tests

```bash
cd packages/studio-cli
gofmt -l . && go vet ./... && go test ./...
```

Fakes for the model server and an MCP server are in `internal/fakes`. Test
names: `TestLLM_*`, `TestTools_*`, `TestPolicy_*`, `TestAgent_*`, `TestMCP_*`,
`TestACP_*`, `TestConfig_*`.
