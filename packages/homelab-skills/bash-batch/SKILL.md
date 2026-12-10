---
name: bash-batch
description: Do several shell lookups (grep, file reads, listings, git, counts) in one tool call with Studio's studio-batch script, with a labelled section per command.
metadata:
  keywords:
    - batch
    - bash
    - shell
    - several greps
    - many lookups
    - fewer tool calls
    - parallel commands
    - check after edit
---

# Bash batch

One tool call per lookup is slow and fills the context with turns. When you
need several things, ask for all of them at once.

## When to use

- You need two or more lookups that do not depend on each other: where a
  function is defined, who calls it, what a config says, how many tests there
  are.
- You changed files and want to check everything: build, tests, vet, and a
  grep for leftovers.

Do not batch a lookup that needs the answer of another one; wait for that
answer first.

## How

The script is `scripts/studio-batch` in this skill's folder. Run it with your
shell tool (terminal, Bash, shell, exec_command):

```bash
bash <this-skill-folder>/scripts/studio-batch <<'BATCH'
# where Parse is defined
grep -rn "func Parse" .
# who calls it
grep -rn "Parse(" --include=*.go . | head -20
# the test file's size
wc -l internal/command/command_test.go
BATCH
```

- One shell command per line. A line ending in `\` continues on the next.
- A `# ...` line labels the next command.
- Each result comes back as its own section: `=== [2/3] who calls it`, the
  output, then `--- ok, 12 lines`, `--- no matches` or `--- FAILED, exit 2`.
  The last line sums up: `=== done: 3 commands, all ok`.
- Long output is cut in the middle (80 lines a section by default). Keep each
  command narrow: `grep -m 20`, `head`, `sed -n 40,90p`. `-n 200` raises the cap.
- `-p` runs the commands at the same time. Use it only for read-only lookups.
- `-t 120` gives each command up to 120 seconds (60 by default).
- Arguments work too: `bash studio-batch 'grep -rn foo src' 'ls tests'`.

## Mistakes the script catches

These come from models that are trained on tools, not on a shell:

- **A tool name typed as a command** (`read_file x.py`, `patch ...`): the
  section says it is a tool, not a shell command. Call that tool on its own.
- **A here-document on one line** (`cat <<EOF > file`): skipped before it runs,
  so it cannot leave an empty file. Write files with your file tool.
- **A command that is not installed**: the section says so.
- **A command that hangs**: stopped after the time limit.

## Without the script

If the script is missing (another machine, a clean room), chain the commands
with `;` and print a label before each:

```bash
echo "== defs"; grep -rn "func Parse" . ; echo "== callers"; grep -rn "Parse(" . | head -20
```
