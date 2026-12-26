# Each chat's pull requests

Every chat and project thread keeps a list of the pull requests it opened, in
any repository on GitHub or the homelab forge. The agent is shown the list with
live state on every turn, so it knows its own work even after old messages are
compressed.

## How a pull request gets on the list

- **By itself.** Studio reads the chat's tool calls. A call that creates a pull
  request (`gh pr create`, a POST to `repos/<owner>/<repo>/pulls` with `gh api`
  or `curl`, `forge.py pr create`, or an MCP tool named `create_pull_request`)
  adds the link its output names. A link the agent only wrote or read does not.
- **The agent** adds or removes one with `ekko_studio_use_prs`
  (`list`, `add`, `remove`). It acts only on its own chat.
- **You** open the chat's **⋯** menu → **Pull requests**.

A removed pull request stays removed. Adding it again by hand brings it back.

## Where it shows

- The agent's instructions, as `<chat_prs>`: up to 10, open ones first, with
  state, checks and conflicts. Studio waits at most 2 seconds for GitHub or the
  forge, then uses the last state it read, else "state unknown".
- The chat menu's **Pull requests** box.
- A project's **Board**: a thread's card shows each of its pull requests.
- A project coordinator's thread list, with the state of each link.
- **Clean up chats** uses the list when a chat has one.

State needs the same token as the board (docs/projects.md#board). A limited
account's chat lists links only, because the token may see private repos
(docs/accounts.md).

## What goes wrong

- **A pull request is missing.** Studio only sees tool calls stored in the
  chat. A terminal agent that keeps its own history shows none; it adds the
  link with the tool, and a thread there still picks up the last link it wrote
  when it finishes. A script that opens the pull request by another route is
  not recognised either: add the link by hand.
- **The command ran but the output had no link** (quiet flags, output sent to
  a file). Add the link by hand.
- Nothing wakes a chat when a pull request merges or its checks fail. It sees
  the new state on its next turn.

## API

- `GET /api/studio/chat-prs/chats/:id` and `POST …/:id/add|remove` `{ url }`: the chat menu.
- `POST /api/studio/chat-prs/:action` `{ sessionId, url }`: the agents' tool.

Both answer `{ prs: [{ url, source, added_at, status? }] }`, for your own chats only.

## Code map

- `packages/server/src/modules/studio/services/chat-prs/`: `detect.ts` (which calls count), `service.ts` (list, state, the prompt block).
- `packages/client/src/components/hermes/chat/ChatPrsModal.vue`.
- Tests: `tests/server/chat-prs.test.ts`, `tests/e2e/chat-prs.spec.ts`.
