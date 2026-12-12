# Chat notes

A few short, labelled notes pinned to one chat, like Letta's memory blocks:
`rules` ("answer in short sentences"), `facts` ("Argos runs on port 8082"),
`decisions`, `todo`. The chat's agent gets them on every turn, in its
instructions, so they survive compression: they are never part of the message
history that gets summarised.

## Using them

- **You:** the chat's menu (⋯ in the chat header) → **Chat notes**. Add a
  note, give it a label, write it, Save. An empty note is deleted.
- **The agent:** `ekko_studio_use_chat_notes` with `list`, `set` (label,
  value: the whole note), `append` (label, text: adds a line), `replace`
  (label, old, new: changes one exact piece) and `delete` (label). Ask it
  "remember in this chat's notes that ..." or let it keep them up to date.
  Notes it changed last say "Last changed by the agent" in the box.

Every chat type gets them: Hermes, Ekko and coding agents. Group chats don't.

## Limits

At most 8 notes, 2,000 characters each, 6,000 in all. They cost tokens on
every turn, so keep them to facts and rules, not transcripts.

Changing a note changes the start of the prompt, so a local model reads the
prompt again once on the next turn (its prompt cache can't be reused). A
saved context ([saved-context.md](saved-context.md)) taken before the change
no longer matches exactly.

## What goes wrong

- "Chat notes are full": shorten or delete a note first.
- "That text is in the note ... 2 times": `replace` needs a piece that is
  found once; give more of it.
- A change from the agent shows from its next turn, not the one it is in.

## API

- `GET /api/studio/chat-notes/chats/:id`, `POST /api/studio/chat-notes/chats/:id/:action`
  (`set`, `append`, `replace`, `delete`): the chat menu's box, marked as yours.
- `POST /api/studio/chat-notes/:action` with `sessionId`: the agents' tool,
  marked as the agent's.

Only the chat's own person (or a super admin) can read or change them. They
are kept in the `chat_notes` column of the chat's row.
