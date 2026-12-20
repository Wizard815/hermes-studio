# getmytools: house tools behind a picker

Small models pick badly from a long tool list. getmytools (after
[Wizard815/getmytools](https://github.com/Wizard815/getmytools)) keeps only the
basic tools in the model's list. Every other tool waits behind a picker: the
model says what it wants to do, and a decision model that sees the whole
toolbox hands the one to three tools that fit. It is built in, no MCP server
or extra container. One switch per Studio-cli and one per Hermes profile.

## Studio-cli

- `/getmytools` turns it on or off (saved in `config.json` → `getmytools`).
  `/getmytools on|off|status|forget|max N|model NAME|memory on|off`.
- `/getmytools settings` (or `/settings` → getmytools) opens its page: the
  switch, the picker model, tools per ask, memory, Forget.
- From a shell: `studio-cli getmytools on|off|status|forget`.
  `STUDIO_CLI_GETMYTOOLS=on|off` wins over the saved switch.
- When on, the MCP servers' tools leave the list. The model gets `get_tool`
  (say what you want to do), `use_tool` (run a handed tool by name) and
  `put_back`. Handed tools join the list as `mcp__<server>__<tool>`. The basic
  tools (bash, files, web, todo, task, keys, studio, chats, runs) stay.
- The picker model is the chat's model unless you set one. It sees every tool
  (one line each, up to 400; past that the best 40 by words). Code checks its
  answer: only names on the shelf, at most `max` (1-5, default 3). A failed
  answer falls back to words (BM25) and memory.
- Memory: `~/.studio-cli/getmytools/memory.json`, ask words → tools, +1 when a
  handed tool was used, -0.5 when it went back unused. Tool names and words
  only, never arguments or results.
- `use_tool` runs only tools handed to this chat. A new chat starts with none.
  Code: `packages/studio-cli/internal/getmytools`, `internal/agent/getmytools.go`.

## Hermes chats in Studio

- `/getmytools` in a Hermes chat turns it on or off for the chat's profile.
  `/getmytools on|off|status|max N|model NAME`. `/getmytools settings` opens
  Settings → Tools, which has the same switch, the picker model and tools per
  ask. Changes need a super admin: the profile is shared by its chats.
- It writes `tools.getmytools: {enabled: on|off, model, max}` to the profile's
  `config.yaml`. The Hermes fork (`tools/getmytools_pick.py`) then turns tool
  search on with no listing, and a decision model answers each `tool_search`
  with the tools that fit, with their parameters. The model runs them with
  `tool_call`. Every MCP and plugin tool is behind it; Hermes's core tools stay.
- The picker model is the auxiliary `getmytools` task's route (the main model
  by default), or the model you set. If it fails, the search falls back to
  Hermes's word search, so it never gets worse than plain tool search.
- The bridge rebuilds an idle chat's tools when the switch changes, like the
  tool search switch (docs/hermes-tool-load.md). That one message misses the
  prompt cache. A running chat keeps its tools until the run ends.

## What goes wrong

- Every pick is one model call. On a busy Argos it adds a few seconds per ask.
- A picker model smaller than about 26B picks worse (getmytools eval: Gemma 4
  26B-A4B 97%, Gemma 3 12B 88%). Set a bigger picker model if the chat model is small.
- Hermes keeps its bridge names (`tool_search`, `tool_call`); only Studio-cli
  shows `get_tool`/`use_tool`/`put_back`.
- Memory is Studio-cli only. Hermes chats do not learn yet.
- Ekko and coding-agent chats are not covered.

## Tests

`go test ./...` in `packages/studio-cli` (`TestAgent_GetMyTools*`,
`TestPicker_*`, `TestMain_GetMyToolsCommand`), `tests/server/getmytools.test.ts`,
`tests/e2e/tool-load.spec.ts` (Settings → Tools), hermes-agent
`tests/tools/test_getmytools_pick.py`.
