# Home screen widgets (Studio Own)

Make small widgets for your phone's home screen in Studio, and the Studio Own
app shows them: a water counter, a shopping list, your next event, a
countdown, a sticky note, or how many approvals wait for you. Pick a template,
or describe your own and your house model fills it in.

## Make one

**Settings → Android app → Widgets**:

- **Templates**: Next event, Water tracker, Countdown, Shopping list,
  Approvals, Sticky note. Tap one, change what you like, **Save widget**.
- **Describe your own**: type what you want ("count my push-ups, 50 a day").
  Studio asks the widget model in Argos and puts its answer in the form. You
  check it and save it. Nothing is saved until you press **Save widget**.
- **Your widgets**: what each one shows right now, **Edit** and **Delete**.

On the phone: long-press the home screen, **Widgets**, **Studio Own**, drag
**Studio widget** out, then pick which of your widgets it shows. The phone
must be paired first (Settings → Android app, the same pairing as approval
alerts). Long-press a placed widget to pick another one (Android 12 and
newer).

## Kinds

| Kind | Shows | Taps |
|---|---|---|
| Counter | "5 of 8" with a goal, or just the number | **+ Cup** adds one, **↶** undoes. Daily counters start at 0 each day (Studio's time zone) |
| Checklist | open items first, up to 4, and how many are left | tap an item to check it off or back; **+** asks what to add |
| Next event | the next calendar event today or tomorrow, its time and up to 3 note lines | opens Studio |
| Countdown | time left to the next timed event, or to a date you set | a live "In 48:59" under a day |
| Sticky note | your text | opens Studio |
| Approvals | how many approvals wait, and the first three | opens Studio |
| Custom layout | anything you build from the pieces below | whatever its buttons do |

A checklist is kept in Studio, or is a Vikunja list through ALLGlance (give
the list's name, like `Groceries`). Next event and countdown read the house
calendar (dayGLANCE) through ALLGlance. Both use the ALLGlance address and
token from **Connections → Agent work**, so they show what that token may see:
a household token shows household items only.

## Custom layouts

For anything the kinds above can't show, a widget can be a **custom layout**:
a tree of listed pieces with values from the house and listed tap actions.
"Describe your own" writes one when the simple kinds don't fit, two templates
use one (Day at a glance, Argos GPUs).

### Editing a widget

Open a widget (a template, one the model made, or Edit on one of yours). Two
ways to change it, and you can mix them:

- **By hand.** For a custom layout, **Edit by hand** shows every piece in an
  outline. Click a piece there or in the sketch, then change its text, size,
  colours, what a tap does, and so on. **Add a piece** puts it inside the
  picked row or column, or just after the picked piece; ↑ ↓ move it, Remove
  takes it out. Counters and lists are below. **JSON** shows the same layout
  as text. The simple kinds have plain fields.
- **By talking.** Type in **Change it by talking to the house model** ("make
  the button bigger and add a reset"). The model gets the widget as it is now
  and what you asked before, and changes only what you ask. Your asks are
  listed; **Undo** goes back one step. The box at the top always starts a new
  widget.

Nothing reaches the phone until you press **Save widget**.

| Piece | What |
|---|---|
| `column`, `row`, `stack` | hold other pieces (up to 12 each); `gap`, `pad` 0-24, `align`, `bg` |
| `text`, `chip` | words with values, `size` xs-xxl, `bold`, `color`, `lines` 1-6; a chip is a pill (`bg`) |
| `icon` | one of the widget icons |
| `progress` | a bar: `value` and `max` are values (`counter.water`, `goal.water`, `feed.argos.x`) |
| `spark` | a line chart of a list of numbers (`feed.NAME.path`, or `history.NAME.path` for a number over time) |
| `list` | items from a list of the widget's own, or `today`, `tasks`, `approvals`, or a feed's own list (`feed.argos_schedule.models`, each row's text from `item`, like `{{item.id}} · {{item.busy}} busy`) |
| `button` | a label and one action |
| `timer` | counts down to a time (`next.at`); Android ticks it itself under a day |
| `spacer`, `divider` | room and lines |

Values are `{{root.path|filter}}` in text. Roots: `counter`, `goal`, `next`,
`today`, `tasks`, `approvals`, `list`, `ha`, `feed`, `history`, `now` (and
`item` inside a feed list). Filters: `round`,
`pct`, `upper`, `lower`, `time`, `date`, `in`, `gb` (MB to GB), `yesno`
(true/on to Yes). A list of plain values reads as `a, b`. Studio fills them in
(`services/widgets/custom.ts`) and fetches only the roots a layout uses.

Actions: `counter.add`, `counter.undo`, `counter.reset`, `list.add`,
`list.clear`, `open` (a Studio page, a path like `/hermes/boards`), `chat` (a
new Studio chat with that text; you press Send), `ha`, `refresh`. Resetting,
clearing and Home Assistant ask first on the phone; `list.add` asks for the
words.

Limits: 60 pieces, 6 deep, 8 counters, 4 lists, text 200 characters.

A custom layout is the whole widget: the phone draws no title bar over it,
and the outermost piece never gets a background (the widget is already the
card). Put a short header in the first line if you want one.
Colours are names (`muted`, `green`, `glass` and so on), never values.

### House feeds

`STUDIO_WIDGET_FEEDS` lists the JSON addresses a layout may read, as
`[{"name":"argos","url":"http://argos:8080/api/overview","token_env":"ARGOS_API_KEY"}]`.
`token_env` names the variable holding a Bearer token; the token itself never
goes in the list. A layout reads `{{feed.argos.pcs.0.gpus.0.util}}`. Studio
reads each feed at most once a minute, with a 6 s timeout, 512 KB at most and
no redirects. A layout can't name an address: only feed names from this list.

Each feed may say what it is with `about` (one line, 300 characters) or name
a `preset`. Argos's `/api/overview` (`argos-overview`) and
`/api/schedule/status` (`argos-schedule`) are known by their address. A
second Argos feed for the scheduler:
`{"name":"argos_schedule","url":"http://argos:8080/api/schedule/status","token_env":"ARGOS_API_KEY"}`.
The **Argos scheduler** template uses it.

`history.NAME.path` is a number from a feed over time, for a `spark`
(`history.argos.pcs.0.gpus.0.util`). Studio starts keeping a path the first
time a layout asks and adds one reading per feed read (at most one a minute),
40 readings, 20 paths per feed. Histories live in memory: a restart starts
them again.

### Home Assistant

| Variable | What |
|---|---|
| `STUDIO_WIDGET_HA_URL` | Home Assistant's address. Empty: no `ha` values or actions |
| `STUDIO_WIDGET_HA_TOKEN` | a long-lived token. Make an HA user just for this, with only what widgets need |
| `STUDIO_WIDGET_HA_ACTIONS` | services a button may call. Default `scene.turn_on,script.turn_on` |

A layout reads `{{ha.sensor.outside.state}}` or an attribute. A button may
call a listed service on an entity of the same domain only
(`scene.turn_on` on `scene.movie`, never on `lock.front_door`).

### Links: open an app or a website

A button (or any piece) can open another app or a website:
`{"do":"link","link":"plex","path":"/web"}`. It names a link from a list,
never an address. The tap opens the app when it is on the phone, else the
website in the browser. `path` adds a page on the website.

The list starts with the house apps: `faith` (FAITH), `dash` (D.A.S.H),
`orb` (Pondering Orb) and `home-assistant`. Add websites, and more apps, in
`STUDIO_WIDGET_LINKS`:

```json
[{"name":"faith","url":"https://faith.example.com"},
 {"name":"plex","url":"https://plex.example.com/web","about":"Plex, movies and shows"},
 {"name":"vikunja","url":"https://tasks.example.com","app":"io.vikunja.app"}]
```

An entry with a house app's name adds its website; `"app": ""` there leaves
the app out. The widget model sees only the names and `about`, never the
addresses. A site with a JSON API can also be a feed (`STUDIO_WIDGET_FEEDS`),
so the widget shows its data and a button opens it.

Widgets live in Studio Own by default. FAITH and D.A.S.H also have their own
widgets in their own apps (their docs/widgets.md and docs/app/README.md).

## The widget model

| Variable | What |
|---|---|
| `STUDIO_WIDGET_MODEL` | The Argos model name for "Describe your own". Empty: only templates (the box says so). A small model (2-8B) is plenty |
| `STUDIO_WIDGET_URL` | Its OpenAI-compatible address. Default: `ARGOS_URL` |
| `STUDIO_WIDGET_API_KEY` | Its key. Default: `ARGOS_API_KEY` |
| `STUDIO_WIDGET_MAX_TOKENS` | Default 1500 (custom layouts are long) |
| `STUDIO_WIDGET_TIMEOUT_MS` | Default 30000 |

Requests carry `X-Argos-Priority: high` (you are waiting) and thinking off.

The model is shown what the house offers, inside `<sources>` (data, not
instructions): the built-in values, then each feed with its `about`, the
preset's field meanings and the real field names read from it now (a sample
when it can't be read), then up to 80 Home Assistant entities (scenes and
sensors first). No addresses or tokens. It is told to build from the source
the person names: an Argos, GPU, model or scheduler widget uses that feed
only, with no calendar or tasks unless asked.
One retry, then a plain error ("try other words, or pick a template").

## What keeps it safe

- **A widget is data, never code.** A kind from a fixed list, a colour and an
  icon from fixed lists, and a few short one-line fields. Every widget passes
  `sanitizeWidgetDraft` (`packages/shared/widgets.ts`), whoever wrote it: a
  template, the form or the model. Unknown values fall back, text is cut to a
  short single line, numbers are clamped, extra fields are dropped.
- **The model's answer is data.** The description goes in a
  `<description>` block with rules in the system message; Studio keeps only
  the first JSON object, and only if its kind is on the list. Nothing the
  model writes is run, linked or shown as HTML; you see it in the form before
  saving.
- **The phone draws listed pieces.** The simple kinds use one fixed layout.
  A custom layout is checked by `sanitizeCustom`
  (`packages/shared/widget-layout.ts`) when it is saved: unknown pieces,
  colours, actions, paths and names are dropped. Studio sends the phone
  plain values, and the app checks them again (`Widgets.parseNode`) and
  draws each piece with its own small Android layout (`res/layout/node_*`).
  There is no web view and no script anywhere in a widget.
- **A tap sends a place, not an action.** The phone sends the piece's place in
  the tree (`0.2.1`); Studio looks up what that piece does in the saved layout
  and checks it again. `open` goes only to pages on your Studio server.
  `link` goes only to a link on the list, looked up when the widget is
  drawn, so taking one off the list stops its taps. The phone checks the
  website is plain http(s) and the app is a package name, and never runs
  `intent:` or `javascript:` links.
- **The phone's key stays narrow.** Besides approvals, a paired phone's key
  may only `GET /api/studio/widgets/device` and
  `POST /api/studio/widgets/device/<id>/act` with one of `add`, `undo`,
  `toggle`, `clear-done` or `tap`, on its owner's widgets
  (`services/approval-alerts/scope.ts`). It cannot make, change or delete
  widgets, or ask the model.
- **ALLGlance writes stay small.** A Vikunja checklist can add a task to its
  own list and tick tasks that are in that list, nothing else.

## Files

- `packages/shared/widgets.ts`: kinds, colours, icons, templates, the check,
  the model prompt and answer reader.
- `packages/shared/widget-layout.ts`: the layout pieces, limits, check,
  values and the guide the model is shown.
- `packages/server/src/modules/studio/services/widgets/`: store
  (`widgets.json` under `HERMES_WEB_UI_HOME`), ALLGlance reads, house feeds
  and Home Assistant (`house.ts`), custom layouts (`custom.ts`), the service.
- `packages/client/src/components/hermes/settings/WidgetsSettings.vue`: the page;
  `WidgetLayoutPreview.vue` sketches a layout.
- `packages/android/.../Widgets.kt` (parsing, unit tested) and
  `StudioWidgets.kt` (provider, the layout `Drawer`, pick screen, ask box,
  15-minute refresh). Debug builds have a page that draws sample layouts:
  `adb shell am start -n com.ekkostudio.own/.WidgetPreviewActivity`.
- Tests: `tests/server/widgets.test.ts`, `tests/server/widget-layout.test.ts`,
  `tests/client/widget-layout-preview.test.ts`, `packages/android/.../WidgetsTest.kt`.

## What goes wrong

- **"Pair this phone in Studio first"**: the widget has no key. Pair in
  Settings → Android app.
- **"Can't load right now"** with a small line under it: ALLGlance did not
  answer, or is not set in Connections → Agent work. The rest still works.
- **A Vikunja list shows nothing**: the list name must match Vikunja's, and
  ALLGlance must be new enough to send list names (`project_title`); an id
  (`7`) works with any version.
- **Times look an hour off**: Studio reads calendar times in its own time
  zone. Set `TZ` on the Studio container.
- **"That layout had nothing a widget can show"**: every piece was dropped by
  the check. Look at the JSON in the editor: types and colours must be from
  the lists above.
- **A pill is missing**: its value came out empty, so the phone leaves it
  out instead of drawing a blank pill. Text never shows a raw `{{...}}`.
  Studio also mends two common model slips: `{{sensor.x.state}}` becomes
  `{{ha.sensor.x.state}}`, and a layout put next to `kind` instead of inside
  `custom` is used.
- **A value shows empty**: the binding's path is wrong, or its source (feed,
  Home Assistant, ALLGlance) did not answer; the small line under the widget
  says which.
- **An Argos widget shows calendar or task bits**: Studio has no feed for
  Argos, so the model had nothing else. Add `argos` (and `argos_schedule`) to
  `STUDIO_WIDGET_FEEDS`.
- **A usage chart is flat or one dot**: histories start when the widget is
  first drawn and fill at one reading a minute; a Studio restart clears them.
- **Bars are white on Android 11 and older**: Android before 12 can't colour a
  widget's progress bar from code.
- **A link button does nothing, and the line under the widget says "not on
  the link list"**: its name was taken off `STUDIO_WIDGET_LINKS`. Add it back
  or pick another link.
- **"That app is not on this phone"**: the link has only an app, and it is
  not installed. Install it, or give the link a `url` so the website opens.
- **A link opens the website, not the app**: the app is not installed, or
  its package name is wrong in `STUDIO_WIDGET_LINKS`.
- **Widgets update late**: Android refreshes at most every 15 minutes. A tap,
  opening the app, or an approval change refreshes at once.
