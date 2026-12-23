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

### Apps, tags and skills

Every tool on the shelf has a parent and tags (`internal/getmytools/tags.go`):

- **App:** the MCP server it came from (`unraid`, `faith`, `radio`...).
- **Kind:** `does` (its name changes something: action, set, start, send...)
  or `reads` (get, list, search, logs...). Some names say neither.
- **Topics,** made by code from the name and description: containers, vms,
  disks, gpus, hardware, logs, alerts, home (lights, switches, locks),
  cameras, calendar, tasks, notes, messages, email, photos, media, memory,
  docs, jobs, network, food, inventory, agents, updates, backups.
- **Your tags:** `getmytools.tags` in `config.json`, a tool name glob to a
  comma list, for example `{"mcp__unraid__container_*": "restart, docker"}`.
- **Skills:** a SKILL.md whose `allowed-tools` lists `mcp__...` names or
  globs is a parent of those tools.

Where they show up:

- `get_tool` takes optional `app`, `tag` and `skill`. They only narrow what
  the picker chooses from; an unknown one hands nothing and lists the apps.
- Handed tools come back grouped by app, each with its tags, and sit in the
  list in name order (grouped by app, same order every time).
- `put_back` takes `app` or `tag` to give back every held tool of it.
- `/getmytools tools` lists the shelf by app with tool counts and top tags;
  `/getmytools tools unraid` (or a tag or skill) lists those tools.
- The ranker and the embedding do not read the tags. Tested 2026-12-22 with
  Qwen3-Reranker-0.6B on a CPU: tags in the ranker's text took holdout2 from
  91% to 88% and holdout from 87% to 85%, and made it slower. Many tools
  share a tag, so the look-alikes looked even more alike.
- Tags add no powers: the caller still holds only handed tools.

## Full or Lite

The picker comes in two kinds. `/getmytools full` or `/getmytools lite NAME`
switches; the settings page has the same row (Picker kind).

- **Full** (default): a chat model reads the whole toolbox, one line per tool,
  and answers with names. Code checks the names. Best picks, one chat call per ask.
- **Lite**: no chat model. A ranker model (any `/v1/rerank` endpoint:
  llama-server `--rerank`, Argos, OpenRouter) scores every tool against the
  ask, and code makes the move, like Studio's Lite ranker cop:
  - The best tool must stand out from the toolbox (4 spreads above the middle,
    `ranker_stand`), or nothing is handed and the nearest are named. A best
    tool that shares no word with the ask must stand out half as much again.
  - The runner-up far behind (under 0.4 of the best's lead, `ranker_clear`):
    the best goes alone.
  - Otherwise the close ones (0.6 of the lead or more, `ranker_close`) go
    together, a doing tool first for a doing ask, a reading tool first for a
    question. The working model picks between them.
  - Memory nudges a score by up to a fifth of the lead, never more.
  - `ranker_check`: a second ranker. When it picks a different single tool,
    both are handed.
  - The rules use the scores' spread, not the raw numbers, because rankers
    score on different scales (Nemotron's best is about 0.07, Qwen3's 0.9).
  - Ranker down: the word scores go through the same rules.
- Embeddings first (`embed_model`, `/getmytools embed NAME`): an embedding
  model gives every tool a vector once; they are kept in
  `~/.studio-cli/getmytools/vectors-<model>.json` and only new or changed
  tools are embedded again. Each ask is one short embedding, the closest 12
  tools (`shortlist`) plus the best 4 word hits and remembered tools go to the
  ranker, so a ranker on a CPU scores about 15 tools instead of 303. On the
  house test the top 12 held the right tool 97% of the time (Qwen3-Embedding
  0.6B), the same as the top 24. Embedding down: the ranker sees every tool.
- The yardstick: with a shortlist the ranker also scores 12 far tools, taken
  evenly from the rest of the toolbox by embedding rank. They are never
  handed; their middle and spread say what "no fit" looks like for this ask.
  Without them, 15 look-alikes have almost no spread, so any best looked like
  a clear pick. The rules also work on log-odds, not 0..1 probabilities: a
  ranker scores far tools all near 0, which made every fit look thousands of
  spreads up.
- After a shortlist the move also mixes in the embedding: each tool's
  log-odds ranker score gets half (`Meaning`, 0.5) of how many yardstick
  spreads closer the embedding put it, and the bar is lower (stand 3, close
  0.5) since every candidate is plausible. Tuned on 153 asks, checked on a
  third set: 82% -> 87%. It hands a few more tools (about 2.3 per ask, was
  1.7). The 8B rankers without a shortlist keep the old bar (4, 0.6).
- Config: `getmytools.mode` (`full`|`lite`), `ranker_model`, `ranker_url`
  (empty = the chat's model server), `ranker_key_env`, `ranker_check`,
  `embed_model`, `embed_url` (empty = the ranker's address), `shortlist`.

Live test, 2026-12-20 (OpenRouter, the 303 real house tools from the
getmytools repo, 64 asks not used for tuning, including two that no tool fits;
`TestPicker_Live`):

| Picker | Right | Tools per ask | Cost per 64 asks |
|---|---|---|---|
| words only | 75% | 2.4 | 0 |
| lite: nvidia/nemotron-3.5-rerank-8b | 89% (87% on a second set) | 1.9 | $0.05 |
| lite: qwen/qwen3-reranker-8b | 83% | 2.4 | $0.06 |
| lite: cohere/rerank-4-fast | 78% | 2.6 | $0.02 |
| lite: qwen/qwen3-reranker-0.6b | 73% | 1.9 | $0.44 on OpenRouter |
| full: qwen/qwen4-35b-a3b | 100% (98% on a second set) | 1.4 | $0.02 |
| full: openai/gpt-oss-20b | 97% | 1.0 | $0.01 |
| full: google/gemma-4-26b-a4b-it | 94% | 1.2 | $0.04 |

Full is the better picker. Lite is for when no spare chat model is free: a
ranker is small, quick and can sit on a CPU. A check ranker added nothing on
this set. Run it on Argos:

```
cd packages/studio-cli
GMT_LIVE=http://<argos>/v1 GMT_LIVE_KEY=$ARGOS_API_KEY \
GMT_LIVE_PICKERS=words,full:<chat model>,lite:<ranker> \
go test ./internal/getmytools -run TestPicker_Live -v -count=1 -timeout 60m
```

`GMT_LIVE_SET=holdout|dev` picks another ask set, `GMT_LIVE_CACHE=<dir>`
keeps ranker scores so the rules can be tuned for free, and
`GMT_LIVE_RULES=stand,close,clear` tries other rules.
`GMT_LIVE_EMBED_URL="<url>|<embedding model>"` adds the embedding step
(`GMT_LIVE_SHORTLIST`, default 12).

### Example asks (Tool2Vec)

`/getmytools examples` has the picker model (else the chat's) write six
example asks per house tool once, from the tool's own description. They are
kept in `~/.studio-cli/getmytools/examples.json` with a hash of the tool, so
only new or changed tools are written again. `/getmytools examples off` stops
using them.

With example asks the embedding step matches the ask against asks, not
against the description: a tool's vector is the mean of its example asks'
vectors (the Tool2Vec idea, arXiv 2409.02141). On the house test (Qwen3
Embedding 0.6B, 214 asks; examples written by Qwen 4 35B for $0.02, never
shown the test asks):

| Embedding of | Top pick right | Right tool in top 3 | in top 12 |
|---|---|---|---|
| the description | 58-68% | 81-84% | 90-95% |
| the example asks | 76-83% | 90-93% | 98% |

Lite with an embedding model and no ranker model (`/getmytools embed NAME`,
no `lite NAME`) is the embedding-only picker: one short embedding per ask,
no ranker. Live on CPU (2026-12-23), with example asks:

| Picker | dev | holdout | holdout2 | Time per ask |
|---|---|---|---|---|
| embedding only + example asks | 90% | 85% | 89% | one embedding (under a second once tool vectors are kept) |
| 0.6B ranker + shortlist, descriptions | | 87% | 91% | 20-35 s |
| 0.6B ranker + shortlist + example asks | | 89% | 89% | 20-35 s |

The embedding-only picker ties the CPU ranker. Its weak spot: it can't say
no, so asks no tool fits ("call my mom", "AMD stock price") get a close
tool. Use the ranker if that matters more than speed.

### A ranker on a CPU

Tested 2026-12-20 on a 4-core cloud box, llama.cpp CPU build, Q8_0 GGUFs,
Qwen3-Embedding-0.6B first, then the ranker on the shortlist (64 asks):

| Ranker | Right | Wall time per ask |
|---|---|---|
| Qwen3-Reranker-0.6B, tool instruction, yardstick + log-odds + meaning mix (now) | 91% (87% on a third set never used for tuning, was 82%) | ~20-35 s (28 tools) |
| Qwen3-Reranker-0.6B, tool instruction, yardstick + log-odds | 86% | ~20 s (28 tools) |
| Qwen3-Reranker-0.6B, tool instruction (below) | 78% | ~15 s (24 tools) |
| Qwen3-VL-Reranker-2B, tool instruction | 77% | ~15 s |
| R3-rerank-0.6b (Tencent, skill routing), tool instruction | 75% | ~8 s |
| R3-rerank-0.6b as shipped | 73% | ~8 s |
| Qwen3-Reranker-0.6B as shipped | 72% | ~8 s |
| SkillRouter-Reranker-0.6B | 72% | ~8 s |
| words only | 75% | none |

Small rankers barely beat words; only the 8B ones (Nemotron 89%) do. The
embedding step keeps them quick: the ranker scored 72% on 12-24 tools, the
same as on all 303. A bigger CPU is faster than these numbers.

The instruction matters: Qwen3 rerankers ship with "Given a web search
query...". Rewrite the GGUF's rerank template with llama.cpp's
`gguf-py/gguf/scripts/gguf_new_metadata.py --chat-template
'[{"name":"rerank","template":"<|im_start|>system\nJudge whether the Document
meets the requirements based on the Query and the Instruct provided. Note that
the answer can only be \"yes\" or \"no\".<|im_end|>\n<|im_start|>user\n<Instruct>:
Given a request to an AI assistant, judge whether this tool is the one that
does what the request asks\n<Query>: {query}\n<Document>: {document}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"}]'`.
A converted fine-tune must keep "qwen3-reranker" in its folder name, or
llama.cpp's converter drops the yes/no head and every score is 0.

## Hermes chats in Studio

- `/getmytools` in a Hermes chat turns it on or off for the chat's profile.
  `/getmytools on|off|status|full|lite RANKER|ranker NAME|max N|model NAME`.
  `/getmytools settings` opens Settings → Tools, which has the same switch,
  Full or Lite, the picker or ranker models and tools per ask. Changes need a super admin: the profile is shared by its chats.
- It writes `tools.getmytools: {enabled: on|off, model, max}` to the profile's
  `config.yaml`. The Hermes fork (`tools/getmytools_pick.py`) then turns tool
  search on with no listing, and a decision model answers each `tool_search`
  with the tools that fit, with their parameters. The model runs them with
  `tool_call`. Every MCP and plugin tool is behind it; Hermes's core tools stay.
- Lite writes `mode: lite` and `ranker_model` (plus `ranker_url`,
  `ranker_check`). An empty ranker address means the profile's own model
  server (`model.base_url`). A ranker that needs a key reads it from the env
  var named in `ranker_key_env`, set by hand in `config.yaml`; Studio keeps it.
- A linked Studio-cli follows the card's Full/Lite and ranker settings too,
  until they are set on that machine.
- The picker model is the auxiliary `getmytools` task's route (the main model
  by default), or the model you set. If it fails, the search falls back to
  Hermes's word search, so it never gets worse than plain tool search.
- The bridge rebuilds an idle chat's tools when the switch changes, like the
  tool search switch (docs/hermes-tool-load.md). That one message misses the
  prompt cache. A running chat keeps its tools until the run ends.

## What goes wrong

- Every pick is one model call. On a busy Argos it adds a few seconds per ask.
- A picker model smaller than about 20B picks worse (getmytools eval: Gemma 3
  12B 88%). Set a bigger picker model if the chat model is small, or use Lite.
- Lite misses more: it can't tell "find it, then act" asks, and close tools
  (logs vs info) both get handed. When the picker model fails, the pick's note
  says why and words pick instead.
- Hermes keeps its bridge names (`tool_search`, `tool_call`); only Studio-cli
  shows `get_tool`/`use_tool`/`put_back`.
- Memory is Studio-cli only. Hermes chats do not learn yet.
- Ekko and coding-agent chats are not covered.

## Tests

`go test ./...` in `packages/studio-cli` (`TestAgent_GetMyTools*`,
`TestPicker_*`, `TestMain_GetMyToolsCommand`; `TestPicker_Live` only with `GMT_LIVE`), `tests/server/getmytools.test.ts`,
`tests/e2e/tool-load.spec.ts` (Settings → Tools), hermes-agent
`tests/tools/test_getmytools_pick.py`.
