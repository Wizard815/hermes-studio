import { randomUUID } from 'node:crypto'
import {
  cleanEarlier, cleanLine, readWidgetAnswer, sanitizeWidgetDraft, widgetMakerPrompt,
  WIDGET_ACTIONS, WIDGET_COLORS, WIDGET_LIMITS, WIDGET_MAKER_RULES, WIDGET_TEMPLATES,
  type PhoneWidget, type WidgetAction, type WidgetDraft, type WidgetSpec, type WidgetTemplate, type WidgetView,
} from '../../../../../../shared/widgets'
import { localTime, type AllGlanceEvent, type WidgetAllGlance } from './allglance'
import { MAX_LIST_ITEMS, WidgetsError, type WidgetsFile } from './store'
import { renderCustom, tapCustom, type CustomContext } from './custom'
import { House } from './house'

/**
 * Home screen widgets (docs/widgets.md). Studio keeps each user's widgets and
 * what they show; the Studio Own app draws them with fixed layouts and sends
 * back only the listed actions. "Describe your own" asks a house model for a
 * widget, and the same code check as every other widget decides what is kept.
 */

export interface WidgetsDeps {
  file: WidgetsFile
  allglance: WidgetAllGlance
  /** The user's waiting approvals (titles only). */
  approvals: (userId: number) => Array<{ title: string }>
  /** House feeds and Home Assistant for custom layouts; built from env when left out. */
  house?: House
  env?: NodeJS.ProcessEnv
  fetcher?: typeof fetch
  now?: () => number
}

/** Where "Describe your own" asks: its own URL, else Argos. Null when no model is set. */
export function widgetModelEndpoint(env: NodeJS.ProcessEnv = process.env): { url: string; apiKey: string; model: string } | null {
  const model = String(env.STUDIO_WIDGET_MODEL || '').trim()
  const base = String(env.STUDIO_WIDGET_URL || env.ARGOS_URL || '').trim().replace(/\/+$/, '')
  if (!model || !/^https?:\/\//i.test(base)) return null
  return {
    url: /\/v1$/i.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`,
    apiKey: String(env.STUDIO_WIDGET_API_KEY || env.ARGOS_API_KEY || '').trim(),
    model,
  }
}

/** `YYYY-MM-DD` in this server's time zone. */
export function dayKey(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Up to three short lines from an event's notes ("- Bring Q1 dates"). */
export function noteLines(notes: string): string[] {
  return String(notes || '').split(/\r?\n/).map(line => cleanLine(line.replace(/^\s*(?:[-*•]|\d+[.)]|\[[ xX]?\])\s*/, ''), 60)).filter(Boolean).slice(0, 3)
}

export class WidgetsService {
  private readonly env: NodeJS.ProcessEnv
  private readonly fetcher: typeof fetch
  private readonly now: () => number
  private readonly house: House

  constructor(private readonly deps: WidgetsDeps) {
    this.env = deps.env || process.env
    this.fetcher = deps.fetcher || fetch
    this.now = deps.now || Date.now
    this.house = deps.house || new House(this.env, this.fetcher, this.now)
  }

  /** What custom layouts can bind beyond the built-in data, by name only. */
  houseExtras() {
    const ha = this.house.ha()
    return { feeds: this.house.feedNames(), haEntities: !!ha, haActions: ha?.actions || [], links: this.house.links().map(l => ({ name: l.name, about: l.about })) }
  }

  templates(): WidgetTemplate[] { return WIDGET_TEMPLATES.map(t => ({ ...t, draft: { ...t.draft } })) }

  modelReady(): boolean { return !!widgetModelEndpoint(this.env) }

  list(userId: number): WidgetSpec[] { return this.deps.file.list(userId) }

  create(userId: number, draft: unknown): WidgetSpec { return this.deps.file.create(userId, sanitizeWidgetDraft(draft)) }

  update(userId: number, id: string, draft: unknown): WidgetSpec {
    return this.deps.file.update(userId, id, sanitizeWidgetDraft(draft, this.deps.file.get(userId, id)))
  }

  remove(userId: number, id: string): void { this.deps.file.remove(userId, id) }

  /**
   * "Describe your own": the house model fills in a widget. Nothing is saved;
   * the page shows it and the person saves it. The answer is data: it must be
   * one JSON object and passes the same check as a template.
   */
  async make(description: string, startFrom?: unknown, earlier?: unknown): Promise<WidgetDraft> {
    const text = cleanLine(description, 600)
    if (!text) throw new WidgetsError('Describe the widget in a few words first.')
    const endpoint = widgetModelEndpoint(this.env)
    if (!endpoint) throw new WidgetsError('No widget model is set. Set STUDIO_WIDGET_MODEL (an Argos model name), or pick a template.', 503)
    const start = startFrom && typeof startFrom === 'object' ? sanitizeWidgetDraft(startFrom) : undefined
    const body = JSON.stringify({
      model: endpoint.model,
      messages: [
        { role: 'system', content: WIDGET_MAKER_RULES },
        { role: 'user', content: widgetMakerPrompt(text, start, { ...this.houseExtras(), sources: await this.house.catalog(), entities: await this.house.entities(), earlier: start ? cleanEarlier(earlier) : [] }) },
      ],
      // Custom layouts are longer than the simple kinds.
      max_tokens: Number(this.env.STUDIO_WIDGET_MAX_TOKENS) || 1500,
      temperature: 0.2,
      chat_template_kwargs: { enable_thinking: false },
    })
    let reason = 'The widget model did not answer.'
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.fetcher(endpoint.url, {
          method: 'POST',
          redirect: 'error',
          headers: { 'content-type': 'application/json', 'x-argos-priority': 'high', 'x-argos-app': 'hermes-studio', ...(endpoint.apiKey ? { authorization: `Bearer ${endpoint.apiKey}` } : {}) },
          body,
          signal: AbortSignal.timeout(Number(this.env.STUDIO_WIDGET_TIMEOUT_MS) || 30_000),
        })
        if (!res.ok) {
          reason = `The widget model answered ${res.status}.`
          if (res.status >= 400 && res.status < 500 && res.status !== 429) break
          continue
        }
        const reply = await res.json() as { choices?: Array<{ message?: { content?: string | null } }> }
        const made = readWidgetAnswer(String(reply?.choices?.[0]?.message?.content || ''), start)
        if (made) return made
        reason = 'The widget model did not answer with a widget.'
      } catch (error) {
        reason = `The widget model is unreachable: ${error instanceof Error ? error.message.slice(0, 120) : String(error)}`
      }
    }
    throw new WidgetsError(`${reason} Try other words, or pick a template.`, 502)
  }

  // --- What the phone draws ---------------------------------------------------

  async render(userId: number): Promise<PhoneWidget[]> {
    const widgets = this.deps.file.list(userId)
    const days = new Map<string, Promise<AllGlanceEvent[]>>()
    const day = (date: string) => {
      if (!days.has(date)) days.set(date, this.deps.allglance.day(date))
      return days.get(date)!
    }
    return Promise.all(widgets.map(async widget => {
      const base = { id: widget.id, title: widget.title, kind: widget.kind, color: widget.color, background: WIDGET_COLORS[widget.color], icon: widget.icon }
      try {
        if (widget.kind === 'custom' && widget.custom) {
          const { root, error } = await renderCustom(widget.custom, this.customContext(userId, widget, day))
          return { ...base, view: { kind: 'custom', root } as WidgetView, error }
        }
        return { ...base, view: await this.view(userId, widget, day), error: '' }
      } catch (error) {
        return { ...base, view: { kind: 'empty', text: 'Can\'t load right now' } as WidgetView, error: error instanceof Error ? error.message.slice(0, 160) : String(error) }
      }
    }))
  }

  async renderOne(userId: number, id: string): Promise<PhoneWidget> {
    const found = (await this.render(userId)).find(w => w.id === id)
    if (!found) throw new WidgetsError('That widget is gone. Pick another one on the phone.', 404)
    return found
  }

  private customContext(userId: number, widget: WidgetSpec, day: (date: string) => Promise<AllGlanceEvent[]>): CustomContext {
    return {
      now: this.now(),
      today: dayKey(this.now()),
      state: this.deps.file.state(widget.id),
      allglance: this.deps.allglance,
      house: this.house,
      approvals: () => this.deps.approvals(userId),
      upcoming: timed => this.upcoming(day, timed),
      day,
      timeZone: this.env.TZ || undefined,
    }
  }

  private counterState(widget: WidgetSpec) {
    const state = this.deps.file.state(widget.id)
    const today = dayKey(this.now())
    if (widget.daily && state.day !== today) return { ...state, count: 0, undo: [], day: today }
    return state
  }

  private async upcoming(day: (date: string) => Promise<AllGlanceEvent[]>, timed: boolean): Promise<AllGlanceEvent | null> {
    const now = this.now()
    for (let offset = 0; offset < 2; offset++) {
      const date = dayKey(now + offset * 86_400_000)
      const events = (await day(date)).filter(e => (timed ? e.at > now && !e.allDay : e.end > now))
      if (events.length) return events[0]
    }
    return null
  }

  private async view(userId: number, widget: WidgetSpec, day: (date: string) => Promise<AllGlanceEvent[]>): Promise<WidgetView> {
    switch (widget.kind) {
      case 'counter': {
        const state = this.counterState(widget)
        return { kind: 'counter', value: state.count, goal: widget.goal, unit: widget.unit || '1', canUndo: state.undo.length > 0 }
      }
      case 'list': {
        const items = widget.source === 'allglance' ? await this.deps.allglance.list(widget.project) : this.deps.file.state(widget.id).items
        // Open items first, then the ones already checked off.
        const ordered = [...items.filter(i => !i.done), ...items.filter(i => i.done)]
        return { kind: 'list', items: ordered.slice(0, 12), left: items.filter(i => !i.done).length }
      }
      case 'next': {
        const next = await this.upcoming(day, false)
        if (!next) return { kind: 'empty', text: 'Nothing else today or tomorrow' }
        return { kind: 'next', title: next.title, at: next.at, end: next.end, allDay: next.allDay, lines: noteLines(next.notes) }
      }
      case 'countdown': {
        if (widget.date) {
          const [date, clock] = widget.date.split(' ')
          const at = localTime(date, clock || '00:00')
          if (at <= this.now()) return { kind: 'empty', text: `${widget.label || widget.title}: it's here` }
          return { kind: 'countdown', title: widget.label || widget.title, at }
        }
        const next = await this.upcoming(day, true)
        if (!next) return { kind: 'empty', text: 'Nothing coming up' }
        return { kind: 'countdown', title: next.title, at: next.at }
      }
      case 'note':
        return { kind: 'note', text: widget.text }
      case 'approvals': {
        const items = this.deps.approvals(userId)
        return { kind: 'approvals', count: items.length, lines: items.slice(0, 3).map(i => cleanLine(i.title, 60)) }
      }
    }
    return { kind: 'empty', text: '' }
  }

  // --- Taps on the phone --------------------------------------------------------

  /** One of the listed actions on one of the user's widgets; nothing else. */
  async act(userId: number, id: string, rawAction: unknown, input: { item?: unknown; text?: unknown; node?: unknown } = {}): Promise<PhoneWidget> {
    const action = String(rawAction || '') as WidgetAction
    if (!(WIDGET_ACTIONS as readonly string[]).includes(action)) throw new WidgetsError('The phone asked for something a widget cannot do.')
    const widget = this.deps.file.get(userId, id)
    if (widget.kind === 'custom' && widget.custom) {
      if (action !== 'tap') throw new WidgetsError('A custom widget only takes taps.')
      const days = new Map<string, Promise<AllGlanceEvent[]>>()
      const day = (date: string) => { if (!days.has(date)) days.set(date, this.deps.allglance.day(date)); return days.get(date)! }
      const ctx = this.customContext(userId, widget, day)
      this.deps.file.setState(id, await tapCustom(widget.custom, ctx, { node: input.node, item: input.item, text: input.text }))
      return this.renderOne(userId, id)
    }
    if (action === 'tap') throw new WidgetsError('This widget has no pieces to tap.')
    if (widget.kind === 'counter') {
      const state = this.counterState(widget)
      if (action === 'add') {
        state.undo = [...state.undo, state.count].slice(-20)
        state.count = Math.min(99_999, state.count + 1)
      } else if (action === 'undo') {
        if (!state.undo.length) throw new WidgetsError('Nothing to undo.', 409)
        state.count = state.undo.pop()!
      } else throw new WidgetsError('A counter can only add or undo.')
      if (!state.day) state.day = dayKey(this.now())
      this.deps.file.setState(id, state)
    } else if (widget.kind === 'list') {
      await this.listAction(widget, action, input)
    } else {
      throw new WidgetsError('This widget has nothing to tap.')
    }
    return this.renderOne(userId, id)
  }

  private async listAction(widget: WidgetSpec, action: WidgetAction, input: { item?: unknown; text?: unknown }) {
    const itemId = String(input.item ?? '').slice(0, 40)
    if (widget.source === 'allglance') {
      if (action === 'add') {
        const title = cleanLine(input.text, WIDGET_LIMITS.item)
        if (!title) throw new WidgetsError('Type what to add first.')
        await this.deps.allglance.add(widget.project, title)
      } else if (action === 'toggle') {
        const item = (await this.deps.allglance.list(widget.project)).find(i => i.id === itemId)
        if (!item) throw new WidgetsError('That item is not in the list any more.', 404)
        await this.deps.allglance.setDone(item.id, !item.done)
      } else throw new WidgetsError('Clear done items in Vikunja.')
      return
    }
    const state = this.deps.file.state(widget.id)
    if (action === 'add') {
      const title = cleanLine(input.text, WIDGET_LIMITS.item)
      if (!title) throw new WidgetsError('Type what to add first.')
      if (state.items.length >= MAX_LIST_ITEMS) throw new WidgetsError(`The list holds ${MAX_LIST_ITEMS} items. Clear done ones first.`, 409)
      state.items.push({ id: randomUUID().slice(0, 8), title, done: false })
    } else if (action === 'toggle') {
      const item = state.items.find(i => i.id === itemId)
      if (!item) throw new WidgetsError('That item is not in the list any more.', 404)
      item.done = !item.done
    } else if (action === 'clear-done') {
      state.items = state.items.filter(i => !i.done)
    } else throw new WidgetsError('A list can add, check off or clear done items.')
    this.deps.file.setState(widget.id, state)
  }
}
