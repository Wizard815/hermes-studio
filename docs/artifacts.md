# Artifacts

Things a Studio chat makes for you to look at and keep, named after Claude's
artifacts: a phone widget, a dashboard, a website design, or any small React
app. They live on **Sidebar → Artifacts**.

An artifact **type** is the template that helps the model make one:

- **rules**: what the model must follow;
- **sample data**: what the component gets as its `data` prop;
- **starter**: a working start it copies and changes;
- **checks**: code checks its answer must pass.

## Types Studio ships

| Type | Made with | What it is |
|---|---|---|
| Widget | phone widget (JSON) | a Studio Own home screen widget: the custom layout language from [widgets.md](widgets.md). Data, never code. **Add to phone** makes it a widget. |
| Dashboard | React | big numbers first, then SVG charts or tables, from `data` or a live house feed. |
| Website design | React | a page someone could ship: header, hero, sections from the brief. |
| React app | React | **the default**: any small interactive thing. |

A super admin edits any type on the **Types** tab (rules, sample, starter,
extra checks). Editing a built-in type keeps your copy; **Reset to Studio's**
brings Studio's back. **New type** adds your own (an id like `menu-board`).
**Try it** makes an artifact from the type's starter so you can see it work.
The widget type's rules hold `{{LAYOUT_GUIDE}}`; the chat gets the layout
language there. Keep it if you edit the rules.

## How a chat makes one

Every chat type (Hermes, Ekko, coding agents) has `ekko_studio_use_artifacts`:

1. `types`: the list, with one line each on when to use it.
2. `type` (`type`): rules, sample, starter, checks, house feeds and what they hold.
3. `create` (`type`, `title`, `content`; `data`, `feed`, `note` optional).
   No type means `react`.
4. `update` (`id`, then `content`, `data`, `title`, `note`): always the whole
   content. Each change is a new version.
5. `get` (`id`): its content, failed checks and whether the page's preview
   drew or the error it hit. `list`: this chat's (`{"all": true}` for all).

The answer gives a link (`/artifacts?open=<id>`) to hand to the person.

## Checks

Checks are code, never a model. **Must** checks always run for their stack and
block the save: the tool answers "Not saved" with every reason in words.
**Should** checks are the type's pick and only warn.

- React must: compiles (sucrase, JSX/TSX), exports a component, imports only
  `react`, sealed (no `fetch`, WebSocket, storage, cookies, `eval`, frames,
  script tags, `dangerouslySetInnerHTML`, `window.parent`), at most 80 KB.
- React should: reads `data`, `<img>` has alt, no lorem ipsum or TODO, no
  pictures or fonts from the internet.
- Widget must: JSON with a layout the phone can draw.
- Widget should: nothing dropped by the widget check, every `{{binding}}`
  starts with a known name and every feed it reads exists.

## How it is drawn

React is compiled on the server and **never run there**. The page draws it in
an iframe with `sandbox="allow-scripts"` (no same-origin: no Studio cookies,
storage or API) and its own CSP (`default-src 'none'`, no `connect-src`).
React 18's browser build is inlined, so the frame fetches nothing. The frame
tells the page only whether it drew; the page stores that, so the chat reads
draw errors with `get`. Phone / Tablet / Full width switch the frame's width.

A widget is sketched as the settings page sketches it, with sample values:
counters half way to their goal, and bindings the Data tab (or the type's
sample) has filled in. The phone shows real house data.

## Data

The **Data** tab sets the artifact's own JSON (empty = the type's sample) or a
house feed from `STUDIO_WIDGET_FEEDS` (the same feeds widgets read). A feed
is read live by Studio for each preview; if it fails, the preview says so and
uses the sample.

## Working on it with the chat

There are five ways to change an artifact:

1. **Pins.** On Preview, press **Comment** and click a spot (a React page) or
   a piece (a widget, such as its "+ Cup" button). Write the note and press
   Add note. A numbered pin shows on that spot. While Comment is on, clicks
   go to Studio, not to the artifact.
2. **Ask for a change.** The box on the right is a note on the whole thing.
   Send to chat sends it at once, with any pins not sent yet.
3. **Send N notes to the chat.** Every new note goes to the chat that made
   the artifact, in one message (`📌 2 notes on "Water"`). Each note says
   where it points: `button "+ Cup" (40% across, 120 px down)`. The chat reads
   the artifact, makes one update, and answers each note with the `answer`
   action. A note shows Not sent, Sent, waiting, Answered or Done. You reply
   on a note (it goes with the next send) or mark it Done. Undo the last
   change brings back the version before.
4. **Edit by hand** (widgets). The Studio Own layout editor from
   docs/widgets.md: click a piece in the sketch or the outline, change its
   text, colour, size or tap action, move it with ↑ and ↓, then save a new
   version. Pieces can't be dragged: the phone draws rows and columns, so
   order is what moves them.
5. **Code and Data** tabs, and **Versions** to bring any version back.

An artifact made on this page has no chat. Sending its notes asks you to pick
one of your own chats; that chat keeps it from then on.

Notes are data: the frame only reports where a click was and what was under
it, in words. An artifact's own code could fake a pin report, but nothing
happens until you write a note and press Add note. Max 30 notes an artifact
(done ones go first), 1000 characters a note, 10 replies a note.

## What goes wrong

- "Not saved: it fails a check it must pass": the reasons follow; fix and send
  the whole thing again.
- "Only "react" can be imported": there is no npm in the frame. Draw charts
  with SVG and style with inline styles.
- The preview says "It hit an error while drawing": often `data` has another
  shape than the code expects. Open Data, or ask the chat (it can read it).
- Pictures from the internet don't show: the frame has no network. Use SVG,
  CSS or a `data:` URL.
- "There is no house feed": add it to `STUDIO_WIDGET_FEEDS`.
- "That chat is answering something now": wait until it is done, then send.
- A note stays "Sent, waiting": the chat's turn failed or it did not call
  `answer`. Open the chat to see why; reply on the note to send it again.
- Add to phone needs a super admin and widgets set up (docs/widgets.md).

## Limits and storage

200 artifacts a person, 20 versions each, 80 KB content, 20 KB data, 40
types. Kept in `HERMES_WEB_UI_HOME/artifacts.json` (mode 600). Everyone sees
only their own artifacts; only super admins change types.

## API

- `GET /api/studio/artifacts`: yours, the types, feed names.
- `POST /api/studio/artifacts`, `GET|PUT|DELETE /api/studio/artifacts/:id`,
  `GET .../:id/preview`, `POST .../:id/seen`, `POST .../:id/revert`,
  `POST .../:id/phone` (super admin).
- Notes: `POST .../:id/notes` (`text`, and `x`, `y`, `target`, or
  `spot: false`), `POST .../:id/notes/send` (`chat` to pick one of yours),
  `POST .../:id/notes/:cid/reply`, `POST .../:id/notes/:cid/done` (`done`),
  `DELETE .../:id/notes/:cid`.
- `PUT|DELETE /api/studio/artifacts/types/:type` (super admin).
- `POST /api/studio/artifacts/tool/:action` with `sessionId`: the chats' tool (types, type, create, update, get, list,
  notes, answer).
