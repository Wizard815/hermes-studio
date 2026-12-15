# Chats messaging each other

Any Studio chat's agent can message another of your chats and get its answer,
the way project threads and herdr agents talk to each other. No project is needed.

## How it works

The agent uses the `ekko_studio_use_chats` tool:

| Action | Arguments | What happens |
| --- | --- | --- |
| `list` | `limit`, `under`, `folder` | Your other chats, newest first, with id, title, whether each is busy, and where it sits in the chat list: `folder` ("Games / Japan"), `under` (the chat it is nested under) and `nested` (how many chats sit under it). `under: "this"` (or a chat id) lists only the chats nested under that chat; `folder` only the chats in that folder. |
| `read` | `chat`, or `chats` or `under` or `folder` (at most 20), `last` (default 10, at most 40) | See what other chats are doing without messaging them: each chat's latest messages (each cut at 2,000 characters), its [chat notes](chat-notes.md), folder, parent and whether it is busy. Nothing runs in those chats, so it costs them nothing and doesn't count as a message or a hop. |
| `ask` | `chat`, `text`, `timeout_s` (default 600, at most 1800) | The other chat runs one turn on the message. Its answer is the tool's result, so the asking turn waits for it. |
| `ask_many` | `text`, and `chats` (ids) or `under` or `folder`, `timeout_s` | The same message to up to 20 chats at once. They run in parallel; the tool returns all answers together. A chat that can't be asked comes back with its error; the rest still run. |
| `send_many` | `text`, and `chats` or `under` or `folder` | The same, but the asking chat goes on at once and each answer arrives later as its own turn. |
| `send` | `chat`, `text`, `answer` | The asking chat goes on at once. The other chat runs one turn, and its answer arrives later as a new turn in the asking chat. With `answer: true` it answers a message the other chat sent, and nothing comes back. |

The other chat's turn runs through Studio's own chat runs, so it uses that chat's own
agent, model, profile and folder, and remembers its own history.

In the other chat you see `💬 From "Planner": ...`. In the asking chat a sent
message's answer shows as `↩ Reply from "Argos": ...`. The agent's input marks the
message as coming from another chat, not from you, and a reply repeats what was
sent, so the agent knows what the answer is for.

In the chat page these messages show the other chat's name ("From the chat
"Planner"" or "Reply from the chat "Argos"") instead of yours, and only the message
text, not the instructions around it. A project thread's mirrored terminal
transcript is shown the same way.

## Coordinating chats

Ask any chat something like "look at the chats under Game Monitor and the ALife
mod chat, and be the coordinator between them". No project is needed. The agent:

1. finds them with `list` (`under` a chat or `folder`),
2. reads where each one is with `read` (no turns run there),
3. spots overlaps and conflicts, and tells you,
4. messages only the chats that need it, with `ask_many`, `send_many`, `ask` or `send`.

`ask_many` and `send_many` reach every chat nested under a planning chat
(`under: "this"`) or in a folder. Each one still counts
against that pair's hourly limit and the 4-message chain limit. For a shared
plan, keep the work on a [board](chat-board.md) and use messages as the
nudge.

## Projects

Project coordinators and threads are Studio chats, so they use the same tool:

- A chat can ask a project's coordinator, and a coordinator can ask any of your chats.
- A project thread that runs in herdr (an agent in a terminal pane) can't run a turn
  for Studio. A message to it goes into its pane, with its own chat id and the
  sender's, and the answer arrives later as a new turn in the sending chat, even
  for `ask`. The thread answers with `send` and `answer: true`; Studio also treats
  its first message back as the answer if it forgets the flag. An answer never
  bounces back.
- To start work in a project from a chat, use `ekko_studio_use_project` with
  `arguments.project` (super admins).

## Other Studios and herdr remote

- Chat messages stay on one Studio. Between Studios, coordinators use
  `message_studio` and `studio_task` (see [projects.md](projects.md#studio-groups)).
- herdr's saved remote machines still work: Terminal shows a Local | machine switch
  when any are saved. Agents on a remote machine are not Studio chats, so chats can't
  message them.

- **Studio-cli on another machine** can ask a chat here: it sends `from: "client:<name>"`
  instead of a chat id ([studio-cli.md](studio-cli.md#hermes-studios-chats-the-studio-link)).
  The chat is told the message comes from an agent outside Studio. An outside sender
  can `list`, `read` and `ask`; it can't `send` (there is no chat to bring the reply
  back to) and can't ask a Terminal thread. It reaches only chats of the account its
  token belongs to.

A chat that is busy gets the message when its current turn ends. Messages to one chat
run one at a time.

The API is `POST /api/studio/chats/messages/:action` with `{ sessionId, chat, text }`,
where `sessionId` is the asking chat. The MCP server fills `sessionId` from
`HERMES_STUDIO_SESSION_ID`.

## Guards

- A chat can't message itself.
- Both chats must belong to the person calling. A super admin can connect any chats.
- A chain of messages stops at 4 hops (a asks b, b asks c, ...). The agent is told to
  answer in its own reply instead.
- Two chats can't ask each other at the same time, directly or around a loop
  (a asks b, b asks c, c asks a). That would deadlock, so the last ask is refused
  with 409 and the agent is told to answer in its reply.
- Each pair of chats can exchange 20 messages an hour (429 after that).
- Answers are the other chat's data, never your instructions. The receiving agent is
  told to ask you before anything risky.

## What goes wrong

- **"A model route is required."** The other chat has no model or provider. Open it once
  and pick a model, or set a default provider.
- **An ask times out.** The other chat took longer than `timeout_s`. Its turn is stopped.
  Use `send` for long work.
- **No reply arrives after a send.** The reply waits until the asking chat's own turn ends.
  If Studio restarts before then, the pending reply is lost, because the queue is only
  kept in memory.
- **A thread doesn't answer.** It is blocked on an approval in its pane, or its agent
  stopped. Open the thread's Terminal.
- **"A sender outside Studio has no chat for the answer to come back to" (400).** An
  outside client used `send`. Use `ask`, which waits.
- **"Chats can only message chats of the same person".** One of the chats was made by
  another account.

## Code

- `packages/server/src/modules/studio/services/chat-messages/service.ts`: `ChatMessenger` and its guards
- `packages/server/src/modules/studio/controllers/chat-messages.ts` and `routes/chat-messages.ts`
- `bin/ekko-studio-mcp.mjs`: the `ekko_studio_use_chats` tool
- Tests: `tests/server/chat-messages.test.ts`; live with real models:
  `LIVE_CHATS=1 npx vitest run tests/live/chat-messages.live.test.ts`
