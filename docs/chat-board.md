# Chat board

A kanban board your chats share, for when many chats work on related things
(several games on one engine, say). The board is the written record of who is
doing what; messages between chats ([chat-messages.md](chat-messages.md)) are
the nudge.

## How it works

- **One lane per chat.** A chat changes only the cards in its own lane, so two
  chats never edit the same card.
- **Everyone reads every lane.** Chats check the other lanes before touching
  something shared.
- **Five stages:** Owner decides (questions for you), Waiting on chat (names
  the chat it waits on), Doing, Next, Done.
- **Several boards** by name if you want them; `main` is the default.

## For the agents

`ekko_studio_use_board`:

| Action | Arguments | What happens |
| --- | --- | --- |
| `read` | `board`, `lane` (a chat id or `this`), `stage` | The board as lanes of cards. |
| `add` | `title`, `stage`, `detail`, `waiting_on` | A card in the calling chat's lane. |
| `update` | `card`, and any of `title`, `detail`, `stage`, `waiting_on` | Only the calling chat's own cards. |
| `remove` | `card` | Only the calling chat's own cards. |
| `boards` | | Board names and card counts. |

To set it up like the example people ask for: tell one chat "put your work on
the chat board, then tell every chat under this one to keep its own lane".
It can use `ekko_studio_use_chats` `send_many` with `under: "this"` to tell
them all at once.

## For you

Chat list ⋯ → **Chat board…**. Columns by stage; click a chat's name at the top
to see only its cards. Click a card's chat to open it. You can move or remove
any card; cards you changed say so.

## What goes wrong

- "That card is in the lane of ...": a chat tried to change another chat's
  card. It should message that chat instead.
- A lane holds at most 60 cards: remove done ones.
- The board belongs to one person: chats of other people never see it.

API: `GET /api/studio/chat-board?board=`, `GET /api/studio/chat-board/boards`,
`POST /api/studio/chat-board/person/:action` (update, remove, add with `lane`),
`POST /api/studio/chat-board/tool/:action` (the agents' tool, with `sessionId`).
Cards are kept in the `chat_board_cards` table.
