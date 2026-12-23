# Artifacts

Things a Studio chat makes for you to look at and keep, named after Claude's
artifacts: a document, a diagram, slides, a phone widget, a dashboard, a
website design, or any small React app. They live on **Sidebar → Artifacts**.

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
| Document | Markdown | a plan, guide, notes or report, with tables, checklists and diagrams (```` ```mermaid ```` blocks). |
| Diagram | Mermaid | one network map, flowchart, sequence or timeline, with zoom. |
| Slides | Markdown | one slide between two `---` lines. Step through with the buttons or the arrow keys. |

Documents, diagrams and slides are text, never code: HTML in them shows as
text, links open in a new tab, and pictures from the internet are not loaded.
They have no data and no house feed.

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

### Studio asks first

An artifact is something to look at; a quick answer belongs in the chat. So
when a model wants to make one, Studio shows a card in the chat: **Make it** or
**Just answer here**.

- **No card when you asked for one.** Your own message has to say it: "make an
  artifact", "turn this into an artifact". Studio reads your message in code, so
  a model can't claim you asked. "Make slides" or "write a guide" still gets
  the card.
- **One card per message.** The answer holds until you write again.
- On **Just answer here**, no answer in five minutes, or a closed card, nothing
  is made and the model writes a normal answer. Words you type on the card go
  to the model.
- Changing an artifact you already have never asks.
- Group chats, workflows and background agents have nobody at the card, so they
  make one only when the message or the instructions they got say "artifact".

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
- Document, diagram, slides must: every Mermaid diagram parses, at most 80 KB,
  not empty. Documents and slides must be Markdown, not React or HTML; slides
  at most 60. A refusal says what to write instead.
- Document should: starts with a title. Slides should: a heading on each, no
  more than 90 words on one. All: no lorem ipsum.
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

Documents, diagrams and slides are turned into HTML on the server (raw HTML
off) and drawn in the same frame. Mermaid's code (3.5 MB) is loaded only when
there is a diagram. Their links may open a new tab; React's may not. Diagrams
stay on a light sheet in dark mode, since box colours are usually light.

A widget is sketched as the settings page sketches it, with sample values:
counters half way to their goal, and bindings the Data tab (or the type's
sample) has filled in. The phone shows real house data.

## Data

The **Data** tab sets the artifact's own JSON (empty = the type's sample) or a
house feed from `STUDIO_WIDGET_FEEDS` (the same feeds widgets read). A feed
is read live by Studio for each preview; if it fails, the preview says so and
uses the sample.

## In the chat

Artifacts live in the chat, like Claude's. When a chat makes or changes one
(`create` or `update`), it opens in the chat's side panel, and the
conversation shows a card that opens it again, also when Studio folds the tool
calls into a group. The panel has:

- **Preview**, drawn the same sealed way as on the Artifacts page.
- **Comment**: click a spot (a React page) or a piece (a widget, such as its
  "+ Cup" button) and write what should change. Numbered pins mark the
  spots. **Send N notes to the chat** puts them in this chat as your next
  message, with where each points in words (`box "Models loaded" in "House at
  a glance" (18% across, 120 px down)`). The chat then changes the artifact,
  which opens again with the new version. While Comment is on, clicks go to
  Studio, not to the artifact. Send waits while the chat is still answering.
- **Code** (**Edit text** for a document, diagram or slides): the source, in an editor. Change it and press **Save as a new
  version** (or Ctrl/Cmd+S). If a must check fails, nothing is saved and the
  reason shows under the code. Unsaved edits stay when you close the panel,
  until the page reloads. The chat can't undo your edits by accident: its next
  change is refused once and it gets your version to start from.
- **Edit by hand** (widgets): the Studio Own layout editor from
  docs/widgets.md. Click a piece in the sketch, change its text, colour, size
  or tap action, move it with ↑ and ↓, and save a new version. Pieces can't be
  dragged: the phone draws rows and columns, so order is what moves them.
- **Share**: a link for someone without a Studio login (below).
- ↗ opens the Artifacts page, the list of everything your chats made. Its
  **Open the chat** button opens the chat with the artifact beside it.

The frame only reports where a click was and what was under it. An
artifact's own code could fake that report, but nothing is sent until you
write a note and press Send.

## Links

**Share** beside an artifact makes one link that opens it without signing in.

- It opens that one artifact and nothing else: no chat, no other artifact, no
  changes. Anyone who has the link can open it, so send it like a photo.
- It shows a copy of the version you shared. Newer versions stay private until
  you press **Show version N instead**; the address stays the same.
- With a house feed, the link keeps a copy of the numbers from that moment. It
  never reads the house live. If the feed is silent, nothing is shared.
- It lasts 7, 30 or 365 days. **Stop sharing** ends it at once, and so does
  removing the artifact or turning off your account.
- Only the artifact's own person makes, sees or stops its link. Chats and
  agents can't, not even with your key. Widgets have no link: the phone draws them.
- The page is sandboxed: it has no address of its own in the browser, so its
  code can't reach Studio's cookies, storage or API, also when you are signed in.

`HERMES_WEB_UI_PUBLIC_URL` is the address in the link; without it, the address
you use now. If a sign-in page (Authentik, Cloudflare Access) stands before
Studio, let `/shared/artifacts/*` through or your family lands on that page.
`STUDIO_ARTIFACT_SHARING=off` turns all links off, also the ones already made.

## What goes wrong

- "This link doesn't work any more": it ended, was stopped, or sharing is off.
  The page says the same for all of them. Share again for a new link.
- "The diagram does not parse": usually brackets in a label without quotes.
  Write `argos["Argos (:8081)"]`.

- "Not saved: it fails a check it must pass": the reasons follow; fix and send
  the whole thing again.
- "Only "react" can be imported": there is no npm in the frame. Draw charts
  with SVG and style with inline styles.
- The preview says "It hit an error while drawing": often `data` has another
  shape than the code expects. Open Data, or ask the chat (it can read it).
- Pictures from the internet don't show: the frame has no network. Use SVG,
  CSS or a `data:` URL.
- "There is no house feed": add it to `STUDIO_WIDGET_FEEDS`.
- Add to phone needs a super admin and widgets set up (docs/widgets.md).

## Limits and storage

200 artifacts a person, 20 versions each, 80 KB content, 20 KB data, 40
types. Kept in `HERMES_WEB_UI_HOME/artifacts.json` (mode 600). Links are
kept there too, each beside the copy it shows. Everyone sees only their own
artifacts; only super admins change types.

## API

- `GET /api/studio/artifacts`: yours, the types, feed names.
- `POST /api/studio/artifacts`, `GET|PUT|DELETE /api/studio/artifacts/:id`,
  `GET .../:id/preview`, `POST .../:id/seen`, `POST .../:id/revert`,
  `POST .../:id/phone` (super admin).
- `POST|DELETE /api/studio/artifacts/:id/share` (`days`: 7, 30 or 365; not for agents).
- `GET /shared/artifacts/:token`: the shared page, no login.
- `PUT|DELETE /api/studio/artifacts/types/:type` (super admin).
- `POST /api/studio/artifacts/tool/:action` with `sessionId`: the chats' tool.

## How a model reaches the tool

Studio lists `ekko_studio_use_artifacts` beside `ekko_studio_use_toolset`, which
holds every other Studio tool. Gemma 4 26B lost the `tool` field when a whole page
of code was nested inside the toolset call. Nothing was saved, and it still said
"done". A call through the toolset with `tool` in the wrong place is repaired, for
this tool only. If a model says it changed something, check the version number in
the panel.
