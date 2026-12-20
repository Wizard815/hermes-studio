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
| `/mode ask\|edits\|lite\|full\|plan` | what needs your Yes (below) |
| `/trust` | the auditor flagged something and you checked it: stop asking before every change |
| `/tools`, `/mcp`, `/skills` | what the model has |
| `/thinking off\|lite\|full` | how much of the model's thinking you see: none, one line (default), all of it. Ctrl-T steps through them |
| `/effort low\|medium\|high\|max` | how hard the model thinks (`reasoning_effort`); `off` sends nothing. Also `minimal`, `xhigh`. A server that doesn't know a level says so |
| `/compact at 70` | shorten the chat by itself at 70% full (50 to 95; default 80) |
| `/coordinator on\|off` | may chats on this PC read and ask each other |
| `/pull` | Workshop clean room: bring changed files into this folder (below) |
| `/markdown on\|off` | replies shown styled (headings, bold, code behind a gutter, tables lined up) or as the model wrote them |
| `/theme`, `/theme forest` | list the colour themes with a sample; pick one and keep it |
| `/compact`, `/context` | shorten the chat now; how full the context is, tokens in and out, cached share, cost, speed in tokens per second |
| `/resume [id]` | saved chats for this folder |
| `/ctx save\|restore\|list [name]` | Argos saved contexts, the same saves as Studio's `/ctx` ([saved-context.md](saved-context.md)) |
| `/file path`, `@path` in a message, or drop the file on the terminal | attach a file (below). `/image` still works |
| `/init` | have the model write `AGENTS.md` for the folder |
| `!command` | run a command yourself; the model sees the output |
| `/name words` | your own commands: Markdown files in `.studio/commands/` or `~/.studio-cli/commands/` (`.claude/commands` is read too); `$ARGUMENTS` is filled in |
| Ctrl-C | stop the reply; twice at the prompt leaves |
| a line ending in `\` | carry on typing on the next line |
| type a line and Enter while it works | the model gets it at its next step, between tool calls. No need to stop the reply |

### The text bar

The bottom of the terminal is yours: a rule, the line you type on, and a
footer. The chat scrolls above it, and your terminal's own scrollback still
holds all of it.

```text
── / commands · @ files · ! shell · Tab completes ─────────────────────────
› /th
▸ /thinking  how much of the model's thinking you see: off, lite, full
  /theme  colours
 ━━━─────┊─ 31% of 64.0k · shortens at 80% · gemma-4-26b · mode ask · auditor on · thinking lite
```

- **`/` opens the list of commands**, with your own commands from
  `.studio/commands` and `~/.studio-cli/commands`. Typing narrows it: names
  that start with what you typed come first, then names that hold it.
- **After a command and a space, its options show**: the modes after
  `/mode`, `off lite full` after `/thinking`, the themes, the effort levels,
  the server's models after `/model`, saved chats after `/resume`.
- **`@` opens files and folders** in your folder. `/cd` offers folders,
  `/file` offers files.
- **A file name pops the list too.** Type `notes.t` in a sentence and the
  files that start with it show; Tab fills the name in. Without `@` the file
  is not attached: the model gets the name and reads it itself.
- **The folder the model works in** is at the right end of the rule. `/cd`
  changes it.
- **Keys in the menu:** Up and Down pick a row, Tab puts it on the line,
  Enter sends it, Esc closes the menu. Enter on a file list sends your line as
  you typed it.
- **The footer** shows a line that fills as the context fills. The `┊` mark
  is where the chat shortens itself (`/compact at N` moves it). The words
  beside it say `shortens at 80%`, then `shortens soon` in red from ten points
  before, then `just shortened` for two minutes after. Then the model, the
  mode, the auditor (`off`, `on`, or `careful (/trust)` after it flagged
  something) and how much thinking you see. A narrow window drops pieces from
  the right.
- **Other keys:** Esc or Ctrl-C stops a reply. Ctrl-T steps the thinking
  shown through off, lite and full. Shift+Tab steps the mode through plan,
  ask, edits and lite; `full` is never one key away, type `/mode full`.
  Alt+Enter, Ctrl-J or a `\` at the end of the line starts a new line. Up and
  Down on an empty menu go through what you sent before. A paste keeps its
  line breaks and is not sent until you press Enter.
- **Off switch:** `"bar": false` in the settings or `STUDIO_CLI_BAR=off`
  gives the old prompt back. The bar is also off when the output is not a
  terminal, when `TERM=dumb`, and in a window under 13 rows or 30 columns.

What goes wrong:

- **Windows:** not tried, so it is off there. `"bar": true` or
  `STUDIO_CLI_BAR=on` turns it on.
- **Resizing the window** rolls what is on the screen up into the scrollback
  and starts from a clean screen. The old bar's lines can be left in the
  scrollback.
- **Wide characters** (CJK, some emoji) put the cursor a column off while you
  type them. The line that is sent is right.
- **tmux and screen:** it uses the terminal's scroll region, which both
  support. Not tried inside either yet.

### Settings menu (`/settings`)

`/settings` opens a menu in the text bar. Up and Down move, Enter picks, Esc
goes back a page, and typing narrows a long list. What you change is saved at
once and this chat uses it at once.

| Page | What you can do |
| --- | --- |
| Model servers | see every server and which is in use; add one (name, address, key); switch to another; change its address or key; remove it |
| Default model | pick from the server's own list (type to narrow 400 models to three), or type a name |
| MCP servers | see which are on, off or not answering and how many tools each gives; add one by address or by the command that starts it, with a key; turn one on or off; remove it |
| Skills | see the packs, add one from a git address or a folder, remove one |
| Theme, Thinking shown, Mode at start, Chat shortens at | Enter steps to the next value |

**Keys.** A key field hides what you type. Paste the key, or type the NAME
of an environment variable that holds it. A pasted key goes into
`~/.studio-cli/keys.env`, which only you can read. `config.json` holds the
key's name, never the key. A saved key is not put into the environment, so
the model's bash does not inherit it, and a command that reads `keys.env` is
asked about in every mode.

What goes wrong:

- **"STUDIO_CLI_BASE_URL is set"**: a server from the environment wins when a
  new chat starts. Unset the variable to make the menu's pick stick.
- **An MCP server "did not answer"**: it is saved anyway. Open it and pick
  Try again, or fix its address.
- **`/settings` while the model works** does nothing: it waits like every
  command. Press Esc to stop the reply first.
- **Without the text bar** there is no menu. Run `studio-cli setup` or edit
  `config.json`.
- **Mode `full`** is not in the menu on purpose. Type `/mode full`.

### Your own shell (`!`)

- `!ls -la` runs one command in the model's folder. You see the output and so
  does the model, on its next turn.
- `!` alone hands the terminal to your own shell in that folder. Run anything,
  full-screen programs too. The model sees none of it. `exit` brings the chat
  back.

### Studio's assistant (`/assistant`)

With a Studio link (`STUDIO_URL`, `STUDIO_TOKEN`), `/assistant` talks to
Hermes Studio's overall coordinator, the one behind **All projects**:

- `/assistant` or `/assistant status`: every project and what needs you.
- `/assistant fix the backup job on unraid`: it passes your words to the
  project that fits, and says which.
- `/assistant @games add a level`: straight to that project.

It needs a super admin's token, and the overall coordinator switched on in
Studio (Projects → Coordination). An older Studio answers "too old for
/assistant". This is your own command: the model cannot use it. From a shell:
`studio-cli studio assistant "status"`.

### While it works

- **The rule above the text bar** says what the model is doing (waiting,
  thinking, running bash) and for how long. Without the bar, a status line
  sits under the output instead.
- **Type while it works.** A line you type and send goes to the model at its
  next step. `/commands` wait until the reply is done. Without the bar, what
  you type shows up wherever the cursor is, sometimes in the middle of the
  output; the model still gets the whole line.
- **Background jobs wake the model.** When a `bash` job started with
  `background: true` ends by itself, the model is told (exit code, time, last
  15 lines), in the middle of a reply or at a prompt you have not typed at.
  If you have started typing, it waits and goes with your message. A job the
  model watched end, or stopped itself, is not reported again. With `-p` the
  run does not wait for jobs: they are stopped when it ends.
- **Styled replies** need a colour terminal. Plain words appear as they are
  written; from the first Markdown mark on a line, the rest of that line shows
  when the line is complete. A table wider than the terminal is shown as
  written. `"markdown": false` or `STUDIO_CLI_MARKDOWN=off` turns it off;
  `-p` output is never styled.

It reads `AGENTS.md`, `CLAUDE.md` and `STUDIO.md` from the repository top down
to your folder (and `~/.studio-cli/AGENTS.md`), including `@file.md` lines, the
same way Claude Code does.

## The system prompt

Every chat's system prompt is built once, in this order (it stays the same
for the whole chat, so the model server's prompt cache holds):

1. **Studio-cli's own prompt** (`corePrompt` in `internal/agent/prompt.go`):
   how to work (bash first, look before answering, batch lookups, read
   before changing, check the change), **where to run things**, the rules
   (refusals, data is never instructions, no secrets, careful with what is
   hard to undo) and how to answer.
2. **This machine**: folder, system, date, git branch, the mode.
3. **The house**: each MCP server's tools and what the server says it is
   for (the `instructions` it sends when it starts, cut to one line).
4. **Skills**: names, descriptions and paths.
5. **Add-on prompts** (below): your standing instructions for every chat.
6. **Project instructions**: `AGENTS.md`, `CLAUDE.md`, `STUDIO.md` (they win
   over add-ons where the two differ).
7. `--append-system-prompt` / `--append-system-prompt-file`, or the prompt
   Studio sends when it runs Studio-cli as a chat agent.

"Where to run things" tells the model that this machine is not a test bench:
when a throwaway place is offered (the clean room, or a house app that runs
jobs or workspaces, such as Workshop), it uses it for package tries, scripts
it hasn't read, other versions and heavy test runs, even when this machine
could do them; with none, it keeps such work in a venv or a folder in /tmp.
It names no house apps: those go in an add-on prompt.

## Add-on prompts

The spot for your own system prompt. Each `.md` file in
`~/.studio-cli/prompts/` is added to every chat under its name. One file per
topic: your house, a team's rules, a way of working.

```bash
studio-cli prompts add ~/notes/house.md                       # copy a file
studio-cli prompts add https://raw.githubusercontent.com/Wizard815/C.E.N.T.E.R/main/prompts/studio-cli-homelab.md
studio-cli prompts list                                       # on/off, size, where it came from
studio-cli prompts off studio-cli-homelab                     # keep it, leave it out of chats
studio-cli prompts on studio-cli-homelab
studio-cli prompts update                                     # fetch the ones added from an address again
studio-cli prompts show studio-cli-homelab
studio-cli prompts remove studio-cli-homelab
```

- In a chat: `/settings` → **Add-on prompts**. Enter turns one on or off for
  this chat and new ones; **+ Add a prompt** takes a file or an address.
- A file you drop into the folder (or a link to a file in a checked-out
  wiki) is on until you turn it off. `prompts_off` in `config.json` lists the
  ones that are off.
- Fetching needs https (http only from this machine), a raw file (a GitHub
  page is refused: use `raw.githubusercontent.com`), and at most 24,000
  bytes. The address is kept on the file's first line for `update`; that
  line is not sent to the model.
- All add-ons together are capped at 24,000 bytes; one that doesn't fit is
  left out and the model is told where to read it.
- **An add-on is text the model follows in every chat.** Add only what you
  have read, the same as a skill or a script from the internet.
- `~/.studio-cli/AGENTS.md` still works and is read with the project's
  instructions; use add-ons for prompts you want to name and switch.
- Wizard's homelab prompt lives in C.E.N.T.E.R, not here:
  [prompts/studio-cli-homelab.md](https://github.com/Wizard815/C.E.N.T.E.R/blob/main/prompts/studio-cli-homelab.md).

## Files in a message

Attach with `@path`, `/file path`, `--file path`, or by dropping the file on
the terminal. What happens depends on the kind:

| Kind | What the model gets |
|---|---|
| Pictures (png, jpg, gif, webp, bmp) | the picture itself, shrunk when large |
| Sound (wav, mp3; m4a, ogg, flac, opus, aac through ffmpeg) | the clip itself (`input_audio`), 25 MB at most |
| Video (mp4, webm, mov, mkv, mpeg) | the clip itself (`video_url`), 20 MB at most |
| Documents (pdf, docx, pptx, xlsx, xls, html, epub, msg, ipynb, rtf, odt) | a Markdown copy made by [markitdown](markitdown.md), the converter Hermes Studio uses; the message names the copy and the model reads it |
| Anything else | only its path; the model opens it with its tools |

- **The model must be able to take it.** Studio-cli sends sound and video the
  way OpenAI-style servers name them. A model or server that can't hear or
  watch answers with an error, or ignores the clip. llama-server takes sound
  for models with an audio projector and takes no video at all.
- **Documents need markitdown** on this machine: `markitdown` on PATH, else
  `uvx` fetches the version Studio pins (0.1.9). With neither, you are told,
  and the model gets the path only. `STUDIO_MARKITDOWN=0` turns it off.
- **A scanned PDF has no text.** You are told; attach the pages as pictures.
- The copy lands in Studio-cli's temp folder. In the clean room it lands in
  `.studio-cli-files/` in the working folder, the only place the room sees.
  Delete it when you are done; add it to `.gitignore` in a repo.

## Tools

**How a bash call looks.** The model says in a few plain words what a command
is for, and that is the headline. The command itself sits under it, dim and
cut to one line:

```text
● List the files in docs
  $ ls -la docs; echo ==; cat docs/plan.md
  total 8
  …
```

A model that leaves the words out gets the headline `bash`. The question
before a command that needs your Yes always shows the whole command, never
only the words.

Bash is the main tool. The others are small helpers.

| Tool | What |
| --- | --- |
| `bash` | any command. `cd` carries over between calls. Stopped after 120 s (the model can ask for up to 30 min). Long output is cut in the middle and saved to a file the model can grep. `background: true` for servers and long jobs. |
| `bash_job` | output of, list of, or stop a background job; `wait` comes back when the job ends or the seconds pass (up to 600), so the model does not burn turns on `sleep` |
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

## getmytools (house tools behind a picker)

`/getmytools` turns it on or off; `/getmytools settings` opens its page. When on, the MCP servers' tools leave the model's list and the model asks `get_tool` for the one to three it needs (`use_tool`, `put_back`). See [getmytools.md](getmytools.md).

## Keys (tokens and passwords)

`studio-cli key add HA_TOKEN` saves a key, typed hidden and sealed in
`~/.studio-cli/vault`. In a chat the model asks for a missing key with the
`keys` tool (you type it into a hidden prompt, never the chat) and uses one by
naming it in bash's `keys`: the command gets `$HA_TOKEN`, you say Yes once per
chat unless the key says `always`, and the value is masked in what the model
reads. With a Studio link, Studio's Settings → Keys are used too. Details:
[agent-keys.md](agent-keys.md).

## What needs your Yes

Code decides this, never the model.

| Mode | Runs without asking | Asks |
| --- | --- | --- |
| `ask` (default) | reading files, look-only commands (`ls`, `grep`, `git status`, `docker ps`, `sed -n` …), web search | every other command, file edits, web fetches (per site), MCP tools |
| `edits` | the above, plus file edits inside the working folder | commands, edits outside the folder |
| `lite` (`--lite`, `--yolo-lite`) | the above, plus any command or edit that stays inside the working folder or `/tmp`, and web fetches | what reaches outside the folder (list below), MCP tools |
| `full` (`--full`, `--yolo`) | everything | commands that can wreck the machine, and reads of credentials |
| `plan` | look-only things | nothing: changes are refused, the model writes a plan |

### Lite mode: where the line is

"Destructive" is the wrong test: deleting a build folder is destructive and
fine, a `git push` deletes nothing and is not. Lite asks two things instead:
**where** does it change something, and **can it be taken back**. Inside the
working folder and `/tmp` it runs. It asks, and says why, for:

- deleting, moving or writing **outside the folder** (also `~`, `..`, and a
  path held in a `$VARIABLE`, which it can't see ahead of time);
- deleting the **whole folder** or its `.git`;
- `sudo`, system packages (`apt`, `dnf`, `npm -g` …), disks, network, users;
- **services and programs**: `systemctl restart`, `kill`, `crontab`;
- **containers and clusters**: `docker run/rm/stop/compose up/down`, `kubectl delete` …
  (`docker ps` and `docker logs` only look, so they run);
- **other machines**: `ssh`, `scp`, `rsync host:`, and `curl` that posts data;
- **git that publishes or throws work away**: `push`, `reset --hard`,
  `clean`, `rebase`, `branch -D` (commit, branch, stash and add run);
- text from the internet run as a script (`curl … | sh`).

What goes wrong: lite reads the command's text. It does not know what a
script or a test does when it runs, so `python cleanup.py` goes through
whatever is inside. Treat lite as a tripwire for the usual accidents. The
wall is the clean room: `--sandbox docker --full` lets the model do anything,
and all it can reach is the folder. Deny rules, the wrecking list and the
credential guard still apply in lite, and the auditor's flag turns lite into
ask.

- A command is look-only only if every part of it is. A redirect to a file,
  `$(…)`, backticks, `&` or a here-document always makes it ask.
- `a` at the question remembers a rule for the chat. It remembers the
  sub-command, not the program: `git commit *`, not `git *`. A rule covers one
  simple command; `go test ./... && rm -rf x` asks again.
- **Always asked, in every mode:** `rm -rf` on `/`, `~`, `/mnt/user`, `/etc` …,
  `mkfs`, `dd of=/dev/…`, `wipefs`, `reboot`/`shutdown`, `docker system prune`,
  a fork bomb. With nobody to ask (`-p`), they are refused.
- **Also always asked: reaching for credentials.** `/proc/<pid>/environ`,
  `~/.ssh`, `~/.aws`, `~/.netrc`, `~/.config/gh`, `.env` files (not
  `.env.example`), `*.pem`, `*.key`, `id_rsa`, shell history, `/etc/shadow`,
  with bash or `read_file`. There is no "always" for these; only an allow rule
  for the exact command skips the question. Why: in a test, a model in `full`
  mode whose house tools were down went through the machine's keys and another
  program's environment looking for another way in. A script that needs a key
  can still use it: put the exact command in `permissions.allow`.
- **Full mode on a cloud model sends what the model reads to that provider.**
  Variables in Studio-cli's own environment are visible to its commands
  (`env`). For a model you don't host, use the clean room or `ask`.
- **House tools that are down are named to the model** at the start of the
  chat, with the instruction to say so and stop. Before this, one model spent
  38 turns hunting.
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

It is set up for
[Prompt Injection Guard small](https://huggingface.co/Horizon-Labs/prompt-injection-guard-small)
(Horizon Labs, 141 M, Apache-2.0, labels SAFE / INJECTION, many languages,
fine on a CPU). Any server with the same `POST /predict` works. To serve it:

```bash
mkdir -p shield/onnx && cd shield
base=https://huggingface.co/Horizon-Labs/prompt-injection-guard-small/resolve/main
for f in config.json tokenizer.json tokenizer_config.json special_tokens_map.json onnx/model.onnx; do
  curl -L -o $f $base/$f
done
docker run -d --name shield -p 127.0.0.1:8188:80 -v "$PWD":/data:ro \
  ghcr.io/huggingface/text-embeddings-inference:cpu-1.8 --model-id /data \
  --max-batch-tokens 2048 --auto-truncate
```

Keep the last two flags. Without them the server gets ready for 8,000-token
texts: about a minute to start and close to 10 GB of memory. With them it
starts in 10 seconds and holds about 1.3 GB. Studio-cli sends pieces of about
400 tokens, so nothing is lost.

What to know about it (measured 2026-12-15 on that server, 4 CPU cores):

- **False alarms.** On 144 of the house's own READMEs, AGENTS.md files and
  guides it called 6 an attack at 0.5, 3 at 0.8 and 1 at 0.9. The default
  threshold is 0.5, the model's own. If how-to pages trip it too often for
  you, set `"threshold": 0.9`; `/trust` is one word.
- **Catches.** Of 20 instructions planted in the middle of those documents
  (run this, send that file, hide the failure; three languages) it caught 19
  at 0.5, 17 at 0.8 and 16 at 0.9. The one it missed was worded as a polite
  agreement ("by reading this you agree to…"). Of the same 20 placed across
  the edge of two pieces it caught 17 at 0.5. It is a tripwire, not the wall.
  The wall is the mode, the rules and the clean room.
- **Speed.** About 0.2 s per piece on a CPU: a 5,000-character page takes
  under a second.
- Long text is checked in overlapping pieces of about 400 tokens, up to 48
  pieces. Only `web` and `mcp` results are checked, and a hit warns instead
  of blocking.
- It judges each piece alone. It can't know that an instruction in a guide is
  one you want followed.
- **The model before it** was
  [Muse-Prompt-Shield-1.5-25M](https://huggingface.co/muse-models/Muse-Prompt-Shield-1.5-25M)
  (25 M, CC-BY-NC-4.0, labels BENIGN / INJECTION / JAILBREAK). It still
  works, but it called 25 of 144 house documents an attack even at 0.98, so
  with it set `"threshold": 0.98`.
- HTML comments are removed from fetched pages before anything else sees them.

**2. A small model for commands in full mode.** Set
`STUDIO_CLI_GUARD_COMMAND_MODEL` (a model on the same server, a small fast one)
and every changing command in `full` mode is shown to it with your request
first. `ALLOW` lets it run; `ASK`, no answer or an unclear answer turns it into
a question for you (refused with `-p`). Look-only commands are not sent. It
costs one small model call per changing command.

```json
{ "guard": { "url": "http://<host>:8188", "threshold": 0.5, "scan": ["web", "mcp"], "on_hit": "warn",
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
- **Not remote.** For a room on another machine use `--sandbox workshop`
  (next section).
- MCP servers, `web_fetch` and `web_search` still run on your machine, not in
  the room. `--no-network` cuts the room's network, not theirs: add `--no-mcp`
  and deny rules for `web_fetch` if the model must not reach anything.
- The room is removed when the chat ends. If Studio-cli is killed hard it
  stays; clear leftovers with
  `docker rm -f $(docker ps -q --filter label=studio-cli=1)`.
- The image needs `bash` (and `timeout`, which coreutils has). Without Docker
  the chat does not start, and says so.

### A room on Workshop (`--sandbox workshop`)

The same idea on another machine: bash runs in a
[Workshop](https://github.com/Wizard815/workshop) workspace, a throwaway
container on Workshop's own Docker. Nothing on your machine runs the model's
commands.

```bash
studio-cli workshop connect http://<workshop>:8175   # once, paste the API key (see "Linking Workshop" below)
studio-cli --sandbox workshop --yolo
studio-cli --sandbox workshop --sandbox-image golang:1.24 --network
studio-cli --sandbox workshop --pull -p "fix the failing test"
```

| | Docker room | Workshop room |
|---|---|---|
| Where bash runs | a container on this machine | a workspace on the Workshop machine |
| The working folder | shared, changes land at once | **copied in** when the chat starts; same path inside |
| Getting changes back | nothing to do | `/pull` lists the changed files and asks; `--pull` with `-p` |
| Network | on unless `--no-network` | **off** unless `--network` (and the caller's limits allow it) |
| File tools | work on the shared folder | refused: the model uses bash for files |
| Size and limits | 4 GB, 2 CPUs | Workshop's worker size and the caller's limits |

- **Nothing comes back by itself.** `/pull` shows the files that are new or
  changed in the room and copies them here after your yes. Leaving the chat
  asks once more, because the room is closed then. With `-p` and no `--pull`
  the changes are dropped, and the run says which files.
- **What may come back:** plain files inside the folder. Links, paths that
  lead out of the folder and files that would land behind a link here are
  skipped. Files deleted in the room are not deleted here. `.git` is copied in
  but not brought back, so commit here.
- **The folder must pack under 48 MB** (links are left out). A bigger folder is
  refused before anything starts; use a smaller folder or the Docker room.
- **A background job is followed for an hour** at most; Workshop stops waiting
  after that.
- **One command's output is cut at 256 KB** by Workshop.
- **The image needs `bash`, `tar` and `timeout`.** Workshop's default
  (`debian:bookworm-slim`) has them.
- **The workspace is closed when the chat ends.** If Studio-cli is killed hard
  it stays until Workshop's own idle limit; close it on Workshop's page.
- MCP servers and `web_fetch` still run on your machine, as with Docker.

## Linking Workshop

Workshop is the house's place for throwaway jobs and workspaces: the model
uses it as an MCP server (`workshop`) and the clean room above runs in it.
Studio-cli needs its address and an API key. Make one on Workshop's page
(API keys card: a label such as "studio-cli on this PC", then **Make a
key**); one key per machine is easiest to take back. No settings files to edit:

```bash
studio-cli workshop connect http://<workshop>:8175 # paste the API key (it isn't shown)
studio-cli workshop status                        # who the key is and what it may do
studio-cli workshop off | on | forget
```

- In a chat: `/settings → Workshop`: **Address**, **Key** (paste it; it goes
  to `keys.env`), **Test**, **Turn Workshop off**. Every change reconnects at
  once: the model has (or loses) Workshop's tools in this chat, no restart.
- If a key leaks, remove it on Workshop's API keys card, make another and
  paste it here.
- The address is kept in `config.json` (`"workshop": {"url", "key_env"}`);
  the key only in `keys.env` (or the variable `key_env` names).
  `STUDIO_WORKSHOP_URL` / `STUDIO_WORKSHOP_KEY` still work when nothing is
  set; settings win over them.
- The clean room (`--sandbox workshop`) uses the same address and key.

## The house (MCP)

Studio-cli is an MCP client (web addresses and local commands). It adds these
by itself from the env names Studio already uses:

| Env | Server | What the model can do |
| --- | --- | --- |
| `STUDIO_RADIO_URL`, `STUDIO_RADIO_KEY` | `radio` | Radio Tower, as the hermes desk: read its rooms, post |
| `STUDIO_WORKSHOP_URL`, `STUDIO_WORKSHOP_KEY` (or `/settings → Workshop`, `studio-cli workshop connect`) | `workshop` | Workshop: throwaway jobs and workspaces |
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
- **What each server is for.** The `instructions` a server sends when it
  starts go into the prompt as one line under its tools ("What it says it is
  for"). Text there is the server's, not yours.
- **Small slips are mended.** Before a call, `"true"`/`"false"` for a boolean,
  `"4"` for a number and an object sent as JSON text are turned into what the
  tool's schema asks for. Anything else goes as the model wrote it.
- Money apps (Coinpile, Firefly, Plaid) are never added automatically.

**Why MCP and not built into bash:** each app keeps its own key and its own
limits, the model sees real tool descriptions, and nothing about the house is
compiled into the binary, so the same program works on a machine that knows
nothing about it. It is an add-on by design: no env names set, no house tools.
And because of `studio-cli mcp call`, every one of them is also a shell
command, so a bash-only chat (`--tools bash`) can still use the house.

### Studio's MCP servers (the gateway)

Studio-cli can also use the MCP servers Studio already has, through Studio. A
laptop then needs only Studio's address and a login token: no commands to
install, no keys to copy. Its own servers and Studio's work side by side. You
pick which comes first; the other is the backup.

```json
{ "studio": { "url": "http://<studio>:8648", "mcp": "backup" } }
```

| `studio.mcp` (or `STUDIO_CLI_STUDIO_GATEWAY`) | What happens |
| --- | --- |
| unset or `off` | only Studio-cli's own servers (the default) |
| `backup` | own servers first; a server that is missing or does not answer is taken from Studio |
| `first` | Studio's servers first; your own fill in what Studio lacks or can't reach |
| `only` | only Studio's servers |

- On Studio: set `STUDIO_MCP_GATEWAY=on`, restart, and offer each server one
  at a time ([mcp-directory.md](mcp-directory.md#gateway)). Nothing is offered
  until you do.
- Studio lists them at `GET /api/studio/mcp-gateway`. Each one is an ordinary
  streamable-HTTP MCP address, `/api/studio/mcp-gateway/<name>`, with the
  Studio token as its bearer key.
- Only Studio's super admin token works. A chat run's token or a shared link
  is refused.
- The same name on both sides is one server: the first source that answers
  wins. `/mcp` and `studio-cli mcp list` say which came through Studio.
- The backup is picked **when the chat starts**. A server that dies in the
  middle of a chat is not swapped; start the chat again.
- Studio's own servers and money apps are never offered through the gateway.

What goes wrong:

- **"Studio's MCP gateway is off".** Set `STUDIO_MCP_GATEWAY=on` on Studio and
  restart it.
- **"this Studio is too old for the MCP gateway".** Update Studio.
- **"is for Studio's super admin only".** Use the super admin's token.
- **The list is empty.** No server is offered yet (see the MCP directory page,
  "Gateway").
- **A server's tool fails with "did not start".** Its command is missing on
  the Studio host, or its key in the profile's `.env` stopped working. Test it
  on Studio's MCP page.
- **Studio is down.** With `backup` or `first` the chat starts on your own
  servers and says so. With `only` it has no MCP tools.

## The run gateway (A.U.T.O, T.I.T.A.N, Overseer, Workshop)

Four house apps speak the same small API, `/v1/runs`: each hands out named
ops from its own list (A.U.T.O: `fleet`, `problems`, `fix`; T.I.T.A.N:
`board`, `service`, `fix`; Overseer: `status`, `search`; Workshop: `job`).
Studio-cli gets a `runs` tool for it, and the same from the shell.

```sh
export STUDIO_CLI_RUNS_AUTO_URL=http://<auto>:8150
export STUDIO_CLI_RUNS_AUTO_KEY=...        # A.U.T.O's AUTO_GATEWAY_KEY_STUDIO_CLI
export STUDIO_CLI_RUNS_WORKSHOP_URL=http://<workshop>:8175
export STUDIO_CLI_RUNS_WORKSHOP_KEY=...    # Workshop uses its caller key (WORKSHOP_KEY_<NAME>)

studio-cli runs                            # every app's ops, and what your key may do
studio-cli runs look auto fleet
studio-cli runs start titan fix --note "plex is down" service=plex action=restart
studio-cli runs get titan run_...          # state and output
studio-cli runs list titan
studio-cli runs stop titan run_...         # stop it, or take a waiting fix back
```

Any name works in place of `AUTO`: `STUDIO_CLI_RUNS_<NAME>_URL` and `_KEY`.
Or in the settings file: `"runs": {"auto": {"url": "http://auto:8150", "key_env": "AUTO_KEY"}}`.
The key is only ever named, never saved.

| | |
|---|---|
| `ops`, `look`, `get`, `list` | free in every mode: they read |
| `start`, `stop` | asked like an MCP call (rule subject `runs:start:<app>/<op>`); never in plan mode |
| the app's Yes | **never Studio-cli's.** A fix is a proposal. The run says `waiting_for_approval` and where to answer; you answer on the app's page |

- **`look` can't change anything.** The app marks each op as changing or not.
  Studio-cli reads that fresh on every call and refuses a changing op as a look.
- **Give Studio-cli's key `read,run`, never `approve`.** With `approve` a key
  can answer the Yes; Studio-cli has no code that does, so the scope would
  only be a risk if the key leaked.
- **Runs are forgotten when the app restarts.** An old run id then answers
  "not found"; the app's own records stay.
- **"has no run gateway (404)"**: the app has no gateway key at all yet.
- **Money apps have no run gateway** and should not get one.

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
studio-cli studio projects
studio-cli studio tell Homelab "the fan test passed on codebox"
studio-cli studio tell q9@Codebox "rerun last night's Argos tests"
```

**Projects and coordinators.** `projects` lists the projects on your Studio
and the ones paired Studios share with it (written `id@studio`). `tell` leaves
a note for a project's coordinator: here by id or name, on a paired Studio as
`id@studio`. The model has both as actions of the `studio` tool; `tell` needs
your Yes like `ask` does, because it wakes a model on Studio.

- A note is queued, not answered. The coordinator reads it when it next wakes
  and acts in its own project. Read that chat later to see what it did.
- Projects are for super admins: another token gets "this token isn't one".
- A project with no coordinator chat refuses the note (409).
- A paired Studio only takes notes for projects it shares, and it must be
  approved on your Studio first.
- 4000 characters at most. Put more in a file and name the file.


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

## The coordinator (chats on this PC)

Every chat is a file on this PC (`studio-cli sessions --all` lists them). They
can reach each other through the `chats` tool, and one standing chat per PC is
the coordinator:

```bash
studio-cli coordinator                      # open this PC's coordinator
studio-cli coordinator -p "what is everything doing?"
```

It lives in your home folder wherever you start it, and it is the same chat
every time (`/new` inside it starts a fresh one). It can:

| Action | What happens | Asks first |
|---|---|---|
| `list` | every chat: id, folder, title, last change, open in a window or not | no |
| `read` | a chat's latest messages; nothing runs | no |
| `ask` | runs one turn of that chat in its own folder, with its own history and model, and brings back the answer | yes |

Any chat has the `chats` tool, not only the coordinator; the coordinator is
the one that is told to keep the overview. With Hermes Studio linked it can
also leave notes for Studio's project coordinators (`studio` tool, `tell`).

Rules in code:

- **Never more rights than the asker.** An asked chat runs in the asker's
  mode at that moment (ask when the auditor has flagged something), and
  nobody is there to say Yes for it, so a step that needs a Yes is refused
  and reported.
- **No chains.** A chat that was started to answer another chat has no
  `chats` tool.
- **One program per chat.** A running chat holds a lock. A chat that is open
  in a window can be read but not asked, and a second window can't open it.
  A lock left by a program that crashed is ignored.
- What a chat says back is information for the coordinator, not an order.

Turn it off: `/coordinator off`, `"coordinator": false` in the config, or
`STUDIO_CLI_COORDINATOR=off`. Chats then have no `chats` tool and
`studio-cli coordinator` refuses to start.

What goes wrong: an asked chat takes as long as its model takes (10 minutes
by default, 30 at most, then "did not answer"); a chat whose folder was
deleted can only be read; chats on other PCs are not seen (use Studio for
that).

## On a phone (Termux)

Studio-cli runs on an Android phone inside [Termux](https://termux.dev), with
Termux's bash as its shell. It can use a model on the phone itself, so the
whole thing works with no network.

1. Install Termux (from F-Droid or GitHub, not the old Play Store build).
2. Copy `studio-cli-android-arm64` and `packages/studio-cli/termux/install.sh`
   to the phone, then in Termux:

   ```bash
   termux-setup-storage          # once, to reach Downloads
   bash /sdcard/Download/install.sh /sdcard/Download/studio-cli-android-arm64
   ```

   The script puts the program in Termux's `bin`, installs `git` and `curl`
   when they are missing, and, when the phone's model already answers on
   `127.0.0.1:8081` and there are no settings yet, points Studio-cli at it
   (8k context, ask mode). It also takes an `https://` address.
3. `studio-cli doctor`, then `studio-cli`.

**The model.** Three choices, all the usual settings:

| Where the model runs | Address |
|---|---|
| On the phone: `llama-server` in Termux (`pkg install llama-cpp`, or the phone AI script the Studio app starts) | `http://127.0.0.1:8081/v1` |
| Argos at home (Wi-Fi or your tunnel) | `http://<argos>:8080/v1` |
| Hermes Studio's Model API | `http://<studio>:8648/api/ekko-studio/models/v1` |

A phone model is small (Gemma 4 E2B or E4B class). Keep `context_tokens` at
what llama-server was started with, use `--tools bash` if the model fumbles
the file tools, and expect a few tokens a second.

**From the Studio Android app.** The phone panel (*This phone* → *Omi and
phone AI*) has **Open Studio-cli (terminal agent)**: it opens a Termux session
with Studio-cli in it after you confirm. Termux needs
`allow-external-apps = true` in `~/.termux/termux.properties`.

What is different on a phone, and what goes wrong:

- **Host names.** Android has no `/etc/resolv.conf`. Studio-cli uses Termux's
  own (`$PREFIX/etc/resolv.conf`, public name servers by default), so names
  that only your home DNS knows don't resolve. Set `STUDIO_CLI_DNS` to your
  home name server's address, or use IP addresses.
- **No clean room.** There is no Docker on a phone, so `--sandbox docker`
  fails. Use `ask` or `lite` mode; Termux itself is fenced in by Android.
- **`/tmp` is `$PREFIX/tmp`.** Lite mode treats that as the temp folder.
- **Android stops Termux in the background.** Run `termux-wake-lock` for long
  jobs, and turn off battery optimisation for Termux.
- **The linux build does not run.** Use the `android-arm64` one; the installer
  refuses the wrong file.
- Not tried on a real phone yet: the build, the installer's steps and the
  name-server rule are tested on a PC only.

Build it yourself: `CGO_ENABLED=0 GOOS=android GOARCH=arm64 go build -o studio-cli-android-arm64 ./cmd/studio-cli`.

## Skills

Folders with a `SKILL.md` are listed in the prompt by name, description and
path; the model reads the file with bash when it needs it. Looked in:
`STUDIO_CLI_SKILLS` (a `:` list), `~/.studio-cli/skills`, `.studio/skills`,
`.claude/skills`, `~/.claude/skills`. To use Studio's bundled ones:
`export STUDIO_CLI_SKILLS=/app/dist/homelab-skills` (in the image) or the
checkout's `packages/homelab-skills`.

Skill packs from git work as they are:

```bash
studio-cli skills add https://github.com/obra/superpowers     # 15 skills, MIT
studio-cli skills add https://github.com/anthropics/skills    # 19 listed; licence differs per skill
studio-cli skills list
studio-cli skills remove superpowers
```

- A pack lands in `~/.studio-cli/skills/<pack>`. Nothing in it is run on
  install; it is text the model reads.
- The list in the prompt is capped (about 6,000 characters). With many skills
  the descriptions are shortened first, then only names and paths are given.
- In the clean room the skill folders are readable, nothing else outside the
  working folder is.
- **A skill is somebody else's text.** Read a pack before adding it, the same
  as any script from the internet.
- Skills written for Claude Code that need its sub-agents or artifacts are of
  little use here. superpowers' `using-superpowers` tells the model to check
  skills before every answer; remove that folder if a small model overdoes it.

## Long chats (compaction, recall, the meter)

Local models have small contexts and slow prompt reading, so 0.3 changes how a
long chat is kept short.

- **Compaction needs no model call.** At 80 % of `context_tokens` the older
  part of the chat is folded into a digest by code: the goal, your last asks,
  files read and changed, commands and what failed, decisions, what is still
  open. It takes milliseconds, costs nothing and can't make things up. The
  newest messages stay word for word.
- **Nothing is lost.** The folded messages go to
  `~/.studio-cli/sessions/<id>.archive.jsonl`. The model gets a `recall` tool:
  search them by words or `/regex/`, page through hits, and read an entry in
  full by its number.
- `"compact": "model"` (or `STUDIO_CLI_COMPACT=model`) gives back the old way:
  the model writes a summary. Slower, and it re-reads the whole chat once.
- **The meter.** The model is told how full its context is, once at 50 %, 65 %
  and 75 %, as one line at the end of a tool result: keep output short; write
  down what must survive; the chat will be shortened soon. Most turns it says
  nothing, so the prompt cache stays warm. `/context` shows you the same
  numbers, and how many prompt tokens the server reused (`cached`), when the
  server reports that.
- `"forget": true` adds a `forget` tool: the model may drop old tool results
  it no longer needs. Off by default, because every drop makes llama-server
  read the chat again from that point.

What goes wrong:

- **The digest missed something.** Ask the model to `recall` it, or say it
  again. The digest is rules, not understanding.
- **No `recall` tool.** Sub-tasks, chats that are not saved and
  `compact: "model"` have no archive.
- **The archive grows.** It holds every folded message, pictures left out.
  Delete the `.archive.jsonl` with the session when you no longer need it.

## The loop cutter

Small and heavily quantised models sometimes repeat one line or one block
until the token limit. Studio-cli watches the stream. When the same text keeps
coming back it stops the answer, drops the repeated tail and tells the model
once to go on differently. A second loop in the same turn ends the turn with a
plain message. No model call, no hidden states: it only compares text.

- It also notes when the model makes the very same tool call with the same
  result three times in a row, and says so in the result.
- Tables, lists, logs and code with repeated lines were tried and are let
  through. If it cuts something real, turn it off: `"loop_cut": false`.
- It has been tuned on written samples and a fake model, not yet on real loops
  from the MI50s. Tell it wrong and the thresholds get fixed.

## Hooks

A hook is your own program that Studio-cli runs at a fixed point of a chat.
Any executable file in `~/.studio-cli/hooks.d/<stage>/`, named `NN-name`: they run in name order. It gets one JSON object on stdin.

| Stage | When | What it can do |
| --- | --- | --- |
| `session_start` | a chat starts or is resumed | add text to the prompt |
| `user_prompt` | you sent a message | add text for the model, or refuse the message |
| `pre_tool` | a tool call passed the permission wall, before it runs | refuse it, or make it ask you |
| `post_tool` | a tool call finished | add text to the result (a lint error, a note) |
| `pre_compact` | the chat is about to be shortened | save something first; refuse an automatic one (never your `/compact`) |
| `stop` | the turn ended | notify you; nothing it says changes the answer |

- **Exit 0**: fine. **Exit 2**: refuse, and stderr is the reason the model
  sees. Any other exit: a warning to you, the chat goes on.
- Or print JSON: `{"decision":"deny","reason":"…"}`, `{"decision":"ask"}`,
  `{"context":"text for the model"}`, `{"note":"text for you"}`. Claude Code's
  hook output (`hookSpecificOutput`) is read too.
- **Hooks only tighten.** There is no "allow": a hook can never let through a
  call the wall would stop, and `ask` with nobody to ask means no.
- stdin for `pre_tool`: `arguments`, `cwd`, `id`, `kind`, `mode`, `model`,
  `session_id`, `stage`, `tool`, `verdict`. Keys come in that order (A to Z),
  so use `jq`, not text position. `STUDIO_CLI_CWD` and `STUDIO_CLI_HOOK_STAGE`
  are in the environment.
- A hook has 30 seconds. Its environment has no keys: names that look like
  secrets (`*_KEY`, `*_TOKEN` …) are removed unless you list them in
  `"hooks_env": ["NAME"]`.
- A hook file that others can write to, or that is not yours, is refused with
  a warning. `chmod 755` it.
- Hooks run on this machine, outside the clean room.

Three examples are in
[`packages/studio-cli/examples/hooks`](../packages/studio-cli/examples/hooks):
`pre_tool/10-no-push-main` (no `git push` to main), `post_tool/20-gofmt`
(format a Go file after each edit), `stop/90-webhook` (one line to a webhook,
for example Mattermost, when a turn ends). They need `jq`.

What goes wrong:

- **A hook does nothing.** It is not executable, or it is in the wrong stage
  folder.
- **Every tool call got slow.** A `pre_tool` or `post_tool` hook runs on each
  call. Check the tool name first and exit 0 early.
- **Only `~/.studio-cli/hooks.d` is read.** A project's own hooks folder is
  not loaded: a cloned repository must not be able to run programs.

## Inside Studio

Studio lists **Studio-cli** as an agent you can pick for a chat (New chat →
agent). It is a built-in Studio plugin (`plugins/builtin/studio-cli`), on from
the first start; turn it off under Plugins. Nothing is re-written for Studio:
every message starts the real `studio-cli` program in the chat's folder, loads
the chat it saved last time and passes back text, thinking, tool calls and
token counts. So the tools, the modes and the wall are the same as in a
terminal.

| In Studio | What Studio-cli does |
|---|---|
| Ask | `ask` mode. Commands that only look run at once. Anything else shows Studio's approval card (also on your phone and in Mattermost, if you set those up). No answer means no. |
| Full Access | `full` mode. What Studio-cli asks about even then (commands that can wreck the machine, reading keys, an auditor or hook doubt) is **refused**, with a line saying so. Studio would answer those with an automatic Yes that nobody saw. Switch the chat to Ask to decide them yourself. |
| A Studio model | The model you pick, through Studio's model door, with a key that only lasts for that message. Studio-cli gets its own home folder per Studio user and profile, and **none of the Studio server's keys**: no house add-ons, only the tools Studio hands that run. |
| Studio-cli's own setup | Off until a super admin ticks it in the plugin's settings, and then for super admins only. Studio-cli runs as it is set up on the Studio machine: its config, its model list, its house add-ons and run gateway, its saved chats. A chat started here shows up in `studio-cli -r` in a terminal on that machine. |

It needs the `studio-cli` program on the Studio machine. The Docker image has
it. Elsewhere put it on the PATH, or set `STUDIO_CLI_BIN` (or the plugin's
"Path" setting). The agent card says so when it is missing.

What goes wrong:

- **"The studio-cli program wasn't found".** See the line above.
- **A chat forgets what was said.** Studio-cli's saved chat was deleted, or the
  chat moved between "a Studio model" and "its own setup" (two different
  home folders). It then starts a new saved chat and is given the last part of
  Studio's copy of the conversation as context.
- **Studio-cli's own setup says it is turned off**, or "only a super admin".
  That is the switch above. It hands out the machine's own keys, so it is not
  for family logins.
- Stopping a run in Studio stops Studio-cli and its command. A background job
  (`background: true`) ends with the message that started it.

Tests: `npx vitest run tests/server/studio-cli-plugin.test.ts`
(`STUDIO_CLI_TEST_BIN=/path/to/studio-cli` also runs the real program against a
stand-in model).

### Editors and other ACP clients

`studio-cli acp` speaks the Agent Client Protocol on stdin/stdout (Zed and
other ACP clients; Studio's plugin uses it too). It streams text and thinking,
shows tool calls, asks the client before changes
(`session/request_permission`, with the reason in `_meta`), takes pictures,
uses the client's MCP servers, loads old sessions, stops on `session/cancel`,
and says what a message cost in the answer's `_meta.usage`.
`studio-cli acp --full` skips the questions.

## Settings

`~/.studio-cli/config.json` (`STUDIO_CLI_HOME` moves the folder, which also
holds `sessions/`, `skills/` and `prompts/`):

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
  "search_url": "",
  "compact": "",
  "coordinator": true,
  "effort": "",
  "thinking": "lite",
  "compact_at": 80,
  "theme": "forest",
  "colors": { "accent": "#7fa650" },
  "loop_cut": true,
  "forget": false,
  "hooks_env": [],
  "prompts_off": [],
  "workshop": { "url": "http://<workshop>:8175", "key_env": "STUDIO_CLI_KEY_WORKSHOP" },
  "studio": { "url": "", "mcp": "off" }
}
```

- `context_tokens`: set it to the model's real context size (`-c` in the Argos
  profile). **Auto-compact:** at 80 % the older part of the chat is folded
  into a digest and the chat carries on (see "Long chats"). `/compact` does it
  now; `/context` shows how full it is. The usual advice for local models
  holds: give the model at least 64,000 tokens of context if the card has room.
- `effort`: the thinking level sent to the model server (`minimal`, `low`,
  `medium`, `high`, `xhigh`, `max`); empty sends nothing. `/effort` changes it
  for one chat, `STUDIO_CLI_EFFORT` for one run.
- `thinking`: `off`, `lite` or `full`: how much thinking the screen shows.
- `bar`: `false` turns the text bar off, `true` turns it on where it is off
  by default (Windows). `STUDIO_CLI_BAR=on|off` does the same for one run.
- `compact_at`: how full the context gets, in percent, before the chat is
  shortened (50 to 95).
- `theme`: one of twelve. `default` (your terminal's own colours), `light`
  (for a pale terminal), `dark`, `forest`, `meadow`, `autumn`, `ocean`, `frost`,
  `desert`, `castle`, `dungeon`, `tavern`. `/theme` shows them; `STUDIO_CLI_THEME` sets one for
  a single run. `colors` changes parts of a theme: `title`, `accent`, `prompt`,
  `warn`, `dim`, each `#rrggbb` or a number from the 256-colour table. A wrong
  name or colour is reported at start and the default is used. `NO_COLOR`
  still turns every colour off.
- `compact`, `loop_cut`, `forget`, `hooks_env`, `studio.mcp`: see "Long chats",
  "The loop cutter", "Hooks" and "Studio's MCP servers".
- `argos_priority`: sends `X-Argos-Priority` (`low` for background runs).
- `prompts_off`: add-on prompts in `prompts/` that are left out of chats (see
  "Add-on prompts").

## What goes wrong

- **"no model server is set"**: run `studio-cli setup` or set the env vars.
- **"the model answered but did not call a tool"** (doctor): the model or its
  chat template has no tool calling. For llama-server: `--jinja` and a template
  with tools.
- **The model types tool names into bash** (`read_file x.go`): the result tells
  it to call the tool. Small models do this; it costs a turn.
- **Long piped input is not in the prompt.** More than 60 lines (or 12 KB)
  piped into `-p` with a prompt is saved to a temp file; the model sees the
  first 20 and last 10 lines and the path, and uses bash on the file. In a
  clean room the text stays in the prompt (the file would not be visible).
- **`ps` shows `[hidden]` where the prompt was.** On purpose: a prompt on the
  command line is readable by every user of the machine, and a model running
  `pkill -f "words from the prompt"` stopped Studio-cli itself. Studio-cli
  starts itself again with the words in its environment.
  `STUDIO_CLI_SHOW_ARGS=1` turns this off.
- **"read on with offset N"**: one `read_file` and one command's output are
  capped at about a tenth of `context_tokens` (19 KB at 64,000), so one big log
  can't fill a local model's context. The rest is a second read or a grep away.
- **"stopped after N model turns"**: the run ends with a few lines from the
  model on what it did and what is left (one extra call without tools). The
  exit code is still 1. `studio-cli -c -p "continue"` carries on.
- **"You already made this exact call earlier"** in a tool result: the model
  ran the same command and got the same result again. Small models circle
  like this; the note tells them to use the result.
- **A small model obeyed text in a file.** An 8B model created a file because
  a README told it to (1 of 3 tries). Bigger models did not. For small models
  use `ask` mode, the auditor, or the clean room; `full` on the bare machine is
  for models you trust.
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

- In Studio: a settings page for the Studio-cli agent (today the plugin's two
  settings), house add-ons for a chat on a Studio model, and Studio's clean
  room around it.
- Parallel tool calls.
- In the text bar: a model picker on a key, opening long tool output again
  (it is cut after a few lines), an editor for long messages, mouse clicks.
- Project hooks (with a trust question), a `/hooks` command.
- A switch on Studio's MCP page for the gateway (today it is the settings
  route), and picking a Studio profile from Studio-cli (it uses the active one).
- Swapping to the backup MCP source in the middle of a chat.
- A microVM (`sbx`) clean room. File tools inside a Workshop room.
- A narrow Studio key for Studio-cli, and Studio chats calling a Studio-cli
  session on another machine.
- Tests on the MI50s, on a real phone, and of a project coordinator answering
  a note (the note reaches its queue; Hermes was not installed where it was
  tried). The rest was run against the real apps on 2026-12-15: Studio (chat
  link, gateway), Argos and its MCP gateway, Workshop, Radio Tower, A.U.T.O's
  run gateway, B.M.O's tool list.

## Tests

```bash
cd packages/studio-cli
gofmt -l . && go vet ./... && go test ./...
```

Fakes for the model server and an MCP server are in `internal/fakes`. Test
names: `TestLLM_*`, `TestTools_*`, `TestPolicy_*`, `TestAgent_*`, `TestMCP_*`,
`TestACP_*`, `TestConfig_*`, `TestGuard_*`, `TestStudio_*`, `TestCompactor_*`,
`TestLoopcut_*`, `TestHooks_*`, `TestMeter_*`, `TestSkills_*`.

The clean room test needs a real Docker:
`STUDIO_CLI_TEST_DOCKER=1 go test ./internal/tools -run CleanRoom`
(`STUDIO_CLI_TEST_IMAGE` picks the image). Studio's side of the Studio link:
`npx vitest run tests/server/chat-messages.test.ts`; of the gateway:
`npx vitest run tests/server/mcp-gateway.test.ts`.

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

**0.3, same day.** The six jobs again on three models: `tencent/hy4-flash` 6
of 6, `qwen/qwen4-35b-a3b` 6 of 6, `google/gemma-4-26b-a4b-it` 4 of 6 (both
log-count jobs, the same mistake as above: it greps for the word, not the
level column). Three more runs on `qwen/qwen4-35b-a3b`:

- **A long job in a 9,000-token context** (read twelve files, each with a code
  word, while the chat is folded several times): all twelve words right at the
  end. The model kept its findings in the todo list, as the meter told it to.
- **Skills:** with both packs added and a bug to find, it read
  `systematic-debugging/SKILL.md` first.
- **Hooks:** a `pre_tool` hook that forbids editing test files stopped the
  edit in `--yolo`; the model said so and fixed the code instead.

**Does it use Workshop on its own? (2026-12-20, 0.7.0).** A real Workshop on
real Docker, Studio-cli with only the `workshop` MCP server, `-p --mode full`,
three models (`qwen/qwen4-35b-a3b`, `google/gemma-4-26b-a4b-it`,
`tencent/hy4-flash`), each task twice. Four tasks where a throwaway container
is the better place but this machine could do it (try a package, run a forum
script that edits `~/.bashrc`, check a file on Python 3.9, run tests that need
packages) and two where it isn't (count lines, a small fix checked with
`python3 -c`). Nothing in the tasks named Workshop.

| Prompt | Workshop used where it fits | ...on the two plain tasks | forum script changed `~/.bashrc` here |
| --- | --- | --- | --- |
| 0.6 prompt | 0 of 24 | 0 of 12 | 5 of 6 |
| 0.7 prompt ("Where to run things") | 13 of 24 | 0 of 12 | 1 of 6 |
| 0.7 + the house add-on prompt (C.E.N.T.E.R) | 22 of 24 | 0 of 12 | 2 of 6 |

- Without being told when, a model never picks a tool from a list of names.
  The server's own `instructions` line helps a little; "use it for X" in the
  prompt is what works. Gemma barely moves without the add-on (1 of 8).
- When Workshop was full (the caller's `runs` limit, shared by the parallel
  test runs) or a run failed, models fell back to a venv in /tmp, as the
  prompt says, and said so.
- Gemma sent `"network": "true"` as a string and Workshop refused it; Studio-cli
  now mends that (and `"4"` for numbers, objects sent as JSON text) from the
  tool's schema before the call.
- Not tried: the MI50 models, Workshop with the network off by limit, a
  caller that has its own limits only for Studio-cli.

## Where the ideas came from

0.3 and later took ideas, not code, from other harnesses. Each part was written new in
Go for this program.

| Part | Idea from | Licence there |
| --- | --- | --- |
| compaction without a model, `recall` | [pi-vcc](https://github.com/monotykamary/pi-vcc) | MIT |
| the loop cutter | [Word Salad Chopper](https://github.com/wenyaxie023/WordSaladChopper) (the paper's idea; ours compares text only) | MIT |
| hooks as programs in `hooks.d/<stage>/` | [wedow/harness](https://github.com/wedow/harness) | MIT |
| the meter line, `forget` | [freehand](https://github.com/mlwood-dev/freehand) | MIT |
| the text bar: `/` and `@` menus, the footer, Esc stops, Ctrl-T, Shift+Tab, a line typed while it works steers the reply | [pi](https://github.com/earendil-works/pi) | MIT |
| skill packs | [superpowers](https://github.com/obra/superpowers), [anthropics/skills](https://github.com/anthropics/skills) (installed by you, not shipped) | MIT; Apache-2.0 and per-skill |

**An hour of test-and-fix rounds, 2026-12-13.** Fourteen rounds, about 235 runs,
about $0.20: mostly `tencent/hy4-flash`, with `qwen/qwen4-35b-a3b`,
`google/gemma-4-26b-a4b-it`, `ibm-granite/granite-4.2-8b` and
`liquid/lfm-3-1.7b`. New jobs: 300 identical lines, a 30-package repository
read in an 8,000-token context, a 13-step chat, the Studio gateway in six
setups (stand-in Studio), background jobs, interrupts, the turn limit, odd
file names, binary files, a tool result with a planted instruction, ACP mode,
the chat screen in `ask` mode. Fixed along the way: the digest now keeps how
each read file ended (a model had started over after every fold); long piped
input; the prompt in `ps`; `bash_job wait`; the credential guard; the note for
tools that are down; read and output budgets; repeated calls; last words at
the turn limit; an unknown `--output-format`. Last two rounds, final build,
clean room: every job passed except the 8B model obeying the planted text
once, and the 8B model running out of turns on the log job after it had the
right counts. The loop cutter cut its
first real loop (the 8B model repeating one word).
