# Lite coordinators

A project's coordinator can run in one of three modes. The Lite mode runs no
model at all, so it can stay on all the time and never takes GPU room.

| Mode | What coordinates | When to use it |
| --- | --- | --- |
| **Full** (default) | A model, in the coordinator chat, as in [projects.md](projects.md#the-coordinator) | Planning, writing briefs, judging results |
| **Lite** | Word matching in Studio, no model | Passing messages to threads, starting threads, showing updates |
| **Auto** | Lite while Argos is busy, Full otherwise | When the GPUs are often full |

Switch any time, and switch back: **Edit project → Coordinator**, or type
`/lite`, `/full` or `/auto` on its own line in the coordinator chat. The mode
shows in the project list (a Lite or Auto badge on the coordinator) and in the
pane's Context tab.

## What Lite does

Lite reads your message as words. It never calls a model unless you set a
ranker (below).

| You write | Lite does |
| --- | --- |
| anything | sends it to the open thread whose title, brief and last messages match best; with no clear match it starts a new thread on the project's default agent |
| `@<thread id or number> text` | sends it to that thread (`@"Fix login" text` for a title with spaces) |
| `new: text` | always starts a new thread |
| `status` (or "what's going on") | lists the open threads with their stage, numbered |
| `resolve done` | resolves every done thread |
| `help` | lists these |

Its answers show in the coordinator chat as Studio notes. They are never sent
to a model, so the Full coordinator's history stays clean.

- **Two threads fit about the same:** Lite does nothing and asks you to start
  the message with `@<id>` or `new:`.
- **A thread waits for you** (an approval on its screen): Lite never types
  into it, and tells you to answer in the thread.
- **Thread updates** (done, needs you, failed) become one short note, with the
  first line of the thread's last message. Lite never resolves on its own.
- **A thread messages the coordinator:** a message that starts with
  `@<thread>` is passed to that thread; anything else is shown to you.
- **You write through another app** (FAITH, `POST /api/studio/projects/:id/message`):
  routed like a message in the chat.
- **Another Studio writes:** shown only. Lite never acts on another Studio's words.

**Back to Full.** Lite keeps a short log of what it did (the last 30 actions).
The Full coordinator sees the last 10 in its context block, so it knows which
threads Lite started or messaged.

## Auto

Auto asks Argos (`GET ARGOS_URL/api/schedule/status`, cached 15 seconds) and
is Lite when any of these is true:

- requests are queued, or a model is loading;
- Argos's serving switch is off;
- the coordinator chat's model is not loaded (Full would make Argos load it).

With `ARGOS_URL` unset or Argos not answering, Auto is Full, because the
coordinator may run on another provider.

## A ranker (optional)

Word matching misses synonyms ("the build broke" vs "CI fails"). For better
matching without a chat model, point Lite at a small reranker in Argos:

| Variable | What |
| --- | --- |
| `STUDIO_LITE_RANKER_MODEL` | Reranker model id in Argos, e.g. a 0.6B Qwen3 reranker. Unset: words only |
| `STUDIO_LITE_RANKER_URL` | Default `ARGOS_URL` |
| `STUDIO_LITE_RANKER_API_KEY` | Default `ARGOS_API_KEY` |
| `STUDIO_LITE_RANKER_MIN` | Lowest score that counts as a match, default 0.5 |
| `STUDIO_LITE_RANKER_TIMEOUT_MS` | Default 4000 |

Lite calls `POST /v1/rerank` with `X-Argos-Priority: low`, so it never makes
Argos unload a model. When the ranker fails or times out, Lite uses the word
scores.

## The overall coordinator

**All projects** at the top of the Projects list opens one more chat: the
overall Lite coordinator. It runs no model either.

- What you write goes to the project it fits best (its name, instructions,
  open threads, board tasks and memory). A Lite project handles it at once, as
  above. A Full project gets it as a message for its coordinator ("From your
  person, sent through the overall coordinator"), and answers in its own chat.
- `@<project> text` picks the project. `status` lists every project with what
  needs you.
- No clear match: it lists the projects to pick from. It never starts
  projects.

Overseer can feed this later (house history for better routing); it does not
replace it.

## Switches

**Projects → Coordination** (the switch button next to New project) turns the
extras off. Project coordinators and project boards stay either way.

| Switch | Off means |
| --- | --- |
| Overall coordinator | No All projects entry; its chat no longer answers |
| Chat boards | The Boards page shows project boards only; the chat-board API and `ekko_studio_use_board` answer "Boards are switched off" |

Kept in `HERMES_WEB_UI_HOME/projects/coordination.json` (with the overall
chat's id). API: `GET`/`PUT /api/studio/coordination` `{ overall?, boards? }`,
`POST /api/studio/projects/overall` (the chat's id, made on first use). Both
need a super admin.

## What goes wrong

- **Lite starts a thread you didn't want:** nothing matched. Start the
  message with `@<id>`, or say more of the thread's words.
- **"Could not start a thread":** herdr is off or the default agent isn't
  installed, the same as New thread.
- **Auto never goes Lite:** `ARGOS_URL` is unset, or the key can't read
  `/api/schedule/status` (scheduler access `none`).
- **"The overall coordinator is switched off":** turn it on in Projects →
  Coordination.

## Code map

- `packages/server/src/modules/studio/services/projects/lite.ts`: words,
  scores, the pick rule, the commands, the ranker, Auto's rule.
- `services/projects/service.ts`: `liteTurn`, `liteProjectTurn`, `liteWake`,
  `overallTurn`, `effectiveMode`.
- `services/projects/coordination.ts`: the switches.
- `sockets/chat-run.ts` `liteCoordinatorTurn`: a Lite turn instead of a run.
- Client: `ProjectsList.vue` (mode, All projects, Coordination dialog),
  `ThreadPane.vue` (Context row), `BoardsView.vue` (boards off).

Tests: `tests/server/lite-coordinators.test.ts`, `tests/e2e/lite-coordinators.spec.ts`.
