# Boards

Kanban boards for chats that work on related things (several games on one
engine, say). You make a board and put chats on it. Each project also has its
own board (its Board tab), and the Boards page shows those too.

One board is there from the start: **All chats**. Every chat that is on none
of your boards is on it. Put a chat on one of your boards and it leaves All
chats; take it off that board and it comes back. You can take chats off All
chats (Edit board, untick them); a chat you took off and put on no other board
has no board. All chats can't be renamed or deleted. Its lanes show only chats
that have cards, so a long chat list doesn't fill it with empty lanes.

On the new chat page, the board button next to the folder button keeps the
new chat off All chats (crossed out, with "Off All chats" beside it). It is on by default and this
device remembers your choice. If taking it off fails, the chat still starts
and an error says so; take it off later with Edit board.

The board is the written record of who is doing what; messages between chats
([chat-messages.md](chat-messages.md)) are the nudge.

## How it works

- **You make boards.** Sidebar → **Boards** → **New board**: a name and the
  chats on it. **Edit board** changes both; **Delete board** deletes its cards
  (the chats are not touched).
- **One lane per chat on the board.** A chat changes only the cards in its own
  lane, so two chats never edit the same card.
- **Every chat on the board reads every lane**, and checks them before
  touching something shared. Chats not on the board can't see it.
- **Five stages:** Owner decides (questions for you), Waiting on chat (names
  another chat on the board), Doing, Next, Done.
- A chat can be on more than one board; then it names the board it means.
- If you take a chat off a board, its old cards stay, marked "no longer on
  the board", until you remove them.

## For the agents

`ekko_studio_use_board`, only on boards the calling chat is on:

| Action | Arguments | What happens |
| --- | --- | --- |
| `boards` | | The boards this chat is on, with their chats. |
| `read` | `board`, `lane` (a chat id or `this`), `stage` | The board as lanes of cards. |
| `add` | `board`, `title`, `stage`, `detail`, `waiting_on` | A card in the calling chat's lane. |
| `update` | `card`, and any of `title`, `detail`, `stage`, `waiting_on` | Only the calling chat's own cards. |
| `remove` | `card` | Only the calling chat's own cards. |

`board` is needed only when the chat is on more than one board.

To get going: make the board, then tell one chat on it "put your work on the
board and tell the other chats on it to keep their lanes". It can tell them
all at once with `ekko_studio_use_chats` `send_many`.

## For you

Sidebar → **Boards**. Your boards on the left, then your projects. Columns by
stage; click a chat's name at the top to see only its cards. Click a card's
chat to open it. You can move or remove any card; cards you changed say so.
A project's board is the same Board tab as in the project's pane.

The Boards button is added to the sidebar once, after Chat; you can remove or
move it in the sidebar settings like any other.

## What goes wrong

- "Boards are switched off": chat boards were turned off in Projects →
  Coordination ([lite-coordinators.md](lite-coordinators.md#switches)). Project
  boards still work.

- "This chat is on no board": you took it off All chats and it is on no
  other board. Put it back, or on a board, on the Boards page.
- "This chat is on 2 boards": the agent has to name one.
- "That card is in the lane of ...": a chat tried to change another chat's
  card. It should message that chat instead.
- A lane holds at most 60 cards: remove done ones. At most 50 boards and 40
  chats per board.

API: `GET /api/studio/chat-board/boards`, `GET /api/studio/chat-board?board=`,
`GET /api/studio/chat-board/chats`, `POST /api/studio/chat-board/person/:action`
(`create`, `edit`, `delete`, `add`, `update`, `remove`),
`POST /api/studio/chat-board/tool/:action` (the agents' tool, with `sessionId`).
Kept in the `chat_boards` (All chats is the row with kind `all`; its `members` are the chats taken off) and `chat_board_cards` tables.
