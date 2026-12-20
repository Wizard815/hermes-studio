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

A checklist is kept in Studio, or is a Vikunja list through ALLGlance (give
the list's name, like `Groceries`). Next event and countdown read the house
calendar (dayGLANCE) through ALLGlance. Both use the ALLGlance address and
token from **Connections → Agent work**, so they show what that token may see:
a household token shows household items only.

## The widget model

| Variable | What |
|---|---|
| `STUDIO_WIDGET_MODEL` | The Argos model name for "Describe your own". Empty: only templates (the box says so). A small model (2-8B) is plenty |
| `STUDIO_WIDGET_URL` | Its OpenAI-compatible address. Default: `ARGOS_URL` |
| `STUDIO_WIDGET_API_KEY` | Its key. Default: `ARGOS_API_KEY` |
| `STUDIO_WIDGET_MAX_TOKENS` | Default 300 |
| `STUDIO_WIDGET_TIMEOUT_MS` | Default 30000 |

Requests carry `X-Argos-Priority: high` (you are waiting) and thinking off.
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
- **The phone draws fixed layouts.** One layout in the app; Studio only
  decides which parts show and what text goes in them.
- **The phone's key stays narrow.** Besides approvals, a paired phone's key
  may only `GET /api/studio/widgets/device` and
  `POST /api/studio/widgets/device/<id>/act` with one of `add`, `undo`,
  `toggle`, `clear-done`, on its owner's widgets
  (`services/approval-alerts/scope.ts`). It cannot make, change or delete
  widgets, or ask the model.
- **ALLGlance writes stay small.** A Vikunja checklist can add a task to its
  own list and tick tasks that are in that list, nothing else.

## Files

- `packages/shared/widgets.ts`: kinds, colours, icons, templates, the check,
  the model prompt and answer reader.
- `packages/server/src/modules/studio/services/widgets/`: store
  (`widgets.json` under `HERMES_WEB_UI_HOME`), ALLGlance reads, the service.
- `packages/client/src/components/hermes/settings/WidgetsSettings.vue`: the page.
- `packages/android/.../Widgets.kt` (parsing, unit tested) and
  `StudioWidgets.kt` (provider, pick screen, add box, 15-minute refresh).
- Tests: `tests/server/widgets.test.ts`, `packages/android/.../WidgetsTest.kt`.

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
- **Widgets update late**: Android refreshes at most every 15 minutes. A tap,
  opening the app, or an approval change refreshes at once.
