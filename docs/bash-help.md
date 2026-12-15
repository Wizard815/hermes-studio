# Shell batching help

Studio teaches every agent it runs to do several lookups in one go: several
tool calls in one reply, or one shell call with the bundled `studio-batch`
script. It also catches the shell mistakes that tool-trained models make.

## What the agents get

- **A short block in the system prompt** of Hermes, Ekko, Claude Code, Codex,
  the other coding agents and group chats (`getSystemPrompt` and the group /
  Ekko prompts). It starts with `Shell batching (Studio):` and shows:

  ```bash
  studio-batch <<'BATCH'
  # where Parse is defined
  grep -rn "func Parse" .
  # the start of the config
  sed -n 1,40p config.yaml
  BATCH
  ```

  Plugin agents do not get it (they have no shell).
- **The `studio-batch` script** (`packages/homelab-skills/bash-batch/scripts/studio-batch`).
  One command per line, `# label` lines, `\` continues a line. Each command gets
  a section (`=== [2/3] label`), its output, and `--- ok, 12 lines`,
  `--- no matches` (grep with no hits) or `--- FAILED, exit 2`. Long output is
  cut in the middle (80 lines; `-n` changes it). `-p` runs the commands at the
  same time, `-t` sets the time limit per command (60 s). The Docker image links
  it to `/usr/local/bin/studio-batch`; elsewhere the prompt names
  `bash <full path>`.
- **The `bash-batch` skill**, copied with the [homelab skills](homelab-skills.md),
  for agents that read skills.
- **Hermes only:** Hermes's `terminal` tool description ends with a line that
  says to read, search and edit files with the file tools, not the shell.
  Tool-trained models follow it over the system prompt, so they never touched
  the script (see below). The Hermes fork has a switch for that line,
  `terminal.file_tools_hint` in the profile's `config.yaml`: `files` (Hermes's
  default), `batch` (one lookup with the file tools, several in one terminal
  call with studio-batch) or `off`. Studio sets `batch` where this help is on
  and `files` where it is off, when Studio starts and when you flip the switch.
  New chats pick it up. A profile you set to `off` by hand is left alone. This
  also holds in the Hermes CLI and gateways for that profile. Before 2026-12-15
  Studio's bridge rewrote the sentence itself (`bridge_bash_help.py`); that
  stopped working when Hermes changed the sentence.

The agent runs the script through its own shell tool, so the harness's
approvals, sandbox and working folder apply as usual.

## Mistakes the script catches

| The model types | What happens |
| --- | --- |
| a tool name as a command (`read_file x.go`, `patch …`) | the section fails with "'read_file' is your tool's name, not a shell command" |
| a here-document on one line (`cat <<EOF > f`) | skipped before it runs, so no empty file; says to use the file tool |
| a command that is not installed | "not installed here" |
| a command that hangs | stopped at the time limit, says how to narrow it |

## Switches

- **Settings → Tools → Shell batching help for <profile>** (super admins).
  On by default. The prompt block applies from each chat's next message; Hermes's
  terminal line from its next new chat.
- `GET /api/studio/bash-help`; `PUT` with `{ "enabled": false }` for the
  default, `{ "profile": "rea", "enabled": false }` for one profile, or
  `"enabled": null` to make the profile follow the default again. Stored in
  `HERMES_WEB_UI_HOME/bash-help.json`.
- `STUDIO_BASH_HELP=0` on the container turns it off everywhere.
- `STUDIO_BATCH_SCRIPT=/path/studio-batch` when agents see the script under
  another path (a remote Hermes host, for example).

## Does it help? (2026-12-10)

Real Hermes (`AIAgent`, terminal + file + code tools) on OpenRouter, five
lookups in a Go repo, 6 runs each. Turns are model calls.

| Model | Setup | Turns (avg) | Tokens (avg) | Right | Used the script |
| --- | --- | --- | --- | --- | --- |
| Gemma 4 26B-A4B | no help | 4.0 | 46k | 5/6 | 0 |
| Gemma 4 26B-A4B | prompt only, terminal line unchanged | 5.2 | 58k | 5/6 | 1 |
| Gemma 4 26B-A4B | prompt + terminal line (what ships) | 2.7 | 23k | 6/6 | 6 |
| Qwen 3.6 35B-A3B | no help | 2.8 | 34k | 6/6 | 0 |
| Qwen 3.6 35B-A3B | prompt + terminal line | 4.2 | 43k | 5/6 | 0 |

- For Gemma it halves the tokens and saves a turn or two.
- Qwen already sends several tool calls in one reply; the block makes it a bit
  slower. Turn the switch off for a profile that runs Qwen-like models.
- On an edit task (rename a function, then build and vet) the block made no
  clear difference for either model (3 runs each, noisy): models batch lookups,
  not edits.
- An earlier run with a long `bash /full/path` name and the terminal line
  unchanged: no model ever called the script.

## What goes wrong

- **The model still makes one call per lookup.** Small models vary run to run.
  Check that the chat's profile has the switch on and that the system prompt has
  the block (Hermes: the context panel).
- **Hermes chats from before the switch keep the old terminal line.** Hermes
  pins a chat's tools for the prompt cache. New chats get the new line.
- **`studio-batch: command not found`.** Studio is not in the Docker image, or
  the agent runs on another machine. The prompt then names `bash <path>`; if
  that path is not there either, set `STUDIO_BATCH_SCRIPT`, or the agent falls
  back to `cmd1; echo "== label"; cmd2`.
- **Clean rooms** do not have the script; the fallback line applies.
- **Windows without bash**: the script needs bash. Git Bash or WSL works.
