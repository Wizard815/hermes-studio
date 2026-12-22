import { randomUUID } from 'node:crypto'
import {
  bindingsOf, FEED_LIST, fillNumber, fillText, readPath,
  type CustomLayout, type LayoutNode, type RenderedItem, type RenderedNode,
} from '../../../../../../shared/widget-layout'
import { cleanLine, WIDGET_LIMITS, type WidgetListItem } from '../../../../../../shared/widgets'
import type { AllGlanceEvent, WidgetAllGlance } from './allglance'
import type { House } from './house'
import { MAX_LIST_ITEMS, WidgetsError, type CounterState, type WidgetState } from './store'

/**
 * Custom layouts (docs/widgets.md): fetch only the data a layout binds,
 * fill every binding, and give the phone plain values. Taps come back as a
 * piece's place in the tree; Studio looks the action up in the saved layout,
 * so the phone never says what to do, only where it was tapped.
 */

export interface CustomContext {
  now: number
  today: string
  state: WidgetState
  allglance: WidgetAllGlance
  house: House
  approvals: () => Array<{ title: string }>
  upcoming: (timed: boolean) => Promise<AllGlanceEvent | null>
  day: (date: string) => Promise<AllGlanceEvent[]>
  timeZone?: string
}

/** A counter as it stands today (daily counters start at 0 each day). */
export function counterNow(state: WidgetState, name: string, daily: boolean, today: string): CounterState {
  const found = state.counters[name] || { count: 0, day: '', undo: [] }
  return daily && found.day !== today ? { count: 0, day: today, undo: [] } : { ...found, undo: [...found.undo] }
}

async function listItems(custom: CustomLayout, name: string, ctx: CustomContext): Promise<{ items: RenderedItem[]; checkable: boolean }> {
  if (name === 'today') {
    const events = await ctx.day(ctx.today)
    return { items: events.filter(e => e.end > ctx.now).map(e => ({ id: e.id || e.title, title: e.title, done: false, sub: e.allDay ? 'All day' : fillText('{{now.at|time}}', { now: { at: e.at } }, { now: ctx.now, timeZone: ctx.timeZone }) })), checkable: false }
  }
  if (name === 'tasks') {
    const items = (await ctx.allglance.list('')).filter(i => !i.done)
    return { items: items.map(i => ({ ...i })), checkable: false }
  }
  if (name === 'approvals') return { items: ctx.approvals().map((a, i) => ({ id: `a${i}`, title: cleanLine(a.title, 60), done: false })), checkable: false }
  const list = custom.lists[name]
  if (!list) return { items: [], checkable: false }
  const items: WidgetListItem[] = list.source === 'vikunja' ? await ctx.allglance.list(list.project) : (ctx.state.lists[name] || [])
  return { items: [...items.filter(i => !i.done), ...items.filter(i => i.done)].map(i => ({ ...i })), checkable: true }
}

/** Put a value at `a.b.c` inside plain objects (history readings by their feed path). */
function setPath(into: Record<string, any>, parts: string[], value: unknown) {
  let at = into
  for (const part of parts.slice(0, -1)) {
    if (['__proto__', 'constructor', 'prototype'].includes(part)) return
    at = Object.prototype.hasOwnProperty.call(at, part) && typeof at[part] === 'object' ? at[part] : (at[part] = {})
  }
  const last = parts[parts.length - 1]
  if (!['__proto__', 'constructor', 'prototype'].includes(last)) at[last] = value
}

/** The data a layout's bindings read, and nothing more. */
export async function layoutData(custom: CustomLayout, ctx: CustomContext): Promise<{ data: Record<string, any>; errors: string[] }> {
  const paths = bindingsOf(custom)
  const roots = new Set(paths.map(p => p.split('.')[0]))
  const errors: string[] = []
  const data: Record<string, any> = { now: { at: ctx.now } }
  const safely = async (what: () => Promise<void>) => {
    try { await what() } catch (error) { errors.push(error instanceof Error ? error.message.slice(0, 120) : String(error)) }
  }
  data.counter = {}
  data.goal = {}
  for (const [name, counter] of Object.entries(custom.counters)) {
    data.counter[name] = counterNow(ctx.state, name, counter.daily, ctx.today).count
    data.goal[name] = counter.goal
  }
  if (roots.has('next')) await safely(async () => {
    const next = await ctx.upcoming(false)
    data.next = next ? { title: next.title, at: next.at, end: next.end, allDay: next.allDay, notes: next.notes.split(/\r?\n/).map(l => l.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean).slice(0, 3).join(' · ') } : { title: 'Nothing else today', at: 0 }
  })
  if (roots.has('today')) await safely(async () => {
    const events = (await ctx.day(ctx.today)).filter(e => e.end > ctx.now)
    data.today = { count: events.length, first: events[0]?.title || '' }
  })
  if (roots.has('tasks')) await safely(async () => {
    const tasks = await ctx.allglance.list('')
    data.tasks = { open: tasks.filter(t => !t.done).length, done: tasks.filter(t => t.done).length }
  })
  if (roots.has('approvals')) {
    const items = ctx.approvals()
    data.approvals = { count: items.length, first: items[0]?.title || '' }
  }
  if (roots.has('list')) {
    data.list = {}
    for (const name of Object.keys(custom.lists)) {
      if (!paths.some(p => p.startsWith(`list.${name}`))) continue
      await safely(async () => {
        const { items } = await listItems(custom, name, ctx)
        data.list[name] = { left: items.filter(i => !i.done).length, total: items.length }
      })
    }
  }
  if (roots.has('feed')) {
    data.feed = {}
    for (const name of new Set(paths.filter(p => p.startsWith('feed.')).map(p => p.split('.')[1]).filter(Boolean))) {
      await safely(async () => { data.feed[name] = await ctx.house.feed(name) })
    }
  }
  if (roots.has('history')) {
    data.history = {}
    for (const path of paths.filter(p => p.startsWith('history.'))) {
      const [, name, ...rest] = path.split('.')
      if (!name || !rest.length) continue
      await safely(async () => setPath(data.history, [name, ...rest], await ctx.house.history(name, rest.join('.'))))
    }
  }
  if (roots.has('ha')) {
    data.ha = {}
    for (const path of paths.filter(p => p.startsWith('ha.'))) {
      const [, domain, object] = path.split('.')
      if (!domain || !object || data.ha[domain]?.[object]) continue
      await safely(async () => {
        data.ha[domain] = data.ha[domain] || {}
        data.ha[domain][object] = await ctx.house.state(`${domain}.${object}`)
      })
    }
  }
  return { data, errors: [...new Set(errors)].slice(0, 3) }
}

/** Fill a whole layout. */
export async function renderCustom(custom: CustomLayout, ctx: CustomContext): Promise<{ root: RenderedNode; error: string }> {
  const { data, errors } = await layoutData(custom, ctx)
  const fctx = { now: ctx.now, timeZone: ctx.timeZone }
  const render = async (node: LayoutNode, id: string): Promise<RenderedNode> => {
    const out: RenderedNode = { id, type: node.type }
    for (const key of ['size', 'bold', 'color', 'bg', 'align', 'gap', 'pad', 'lines', 'icon'] as const) {
      if (node[key] !== undefined) (out as any)[key] = node[key]
    }
    if (node.text !== undefined) out.text = fillText(node.text, data, fctx)
    if (node.type === 'progress') {
      const max = fillNumber(node.max, data) || 100
      out.progress = Math.max(0, Math.min(1000, Math.round((fillNumber(node.value, data) / max) * 1000)))
    }
    if (node.type === 'spark') {
      const path = String(node.values || '').replace(/^\{\{\s*|\s*\}\}$/g, '')
      const raw = readPath(data, path)
      out.points = Array.isArray(raw) ? raw.map(Number).filter(Number.isFinite).slice(-40) : []
    }
    if (node.type === 'timer') out.at = fillNumber(node.to, data)
    if (node.type === 'list' && node.source && FEED_LIST.test(node.source)) {
      // A feed's own list: each row's text is filled from that row.
      const raw = readPath(data, node.source)
      const rows = Array.isArray(raw) ? raw.slice(0, node.limit || 4) : []
      out.items = rows.map((row, i) => ({ id: `f${i}`, title: fillText(node.item || '{{item}}', { ...data, item: row }, fctx), done: false }))
      out.checkable = false
    } else if (node.type === 'list' && node.source) {
      try {
        const { items, checkable } = await listItems(custom, node.source, ctx)
        out.items = items.slice(0, node.limit || 4)
        out.checkable = checkable
      } catch (error) {
        out.items = []
        errors.push(error instanceof Error ? error.message.slice(0, 120) : String(error))
      }
    }
    if (node.action) {
      const action = node.action
      out.tap = true
      if (action.do === 'ha') out.confirm = `Run ${action.service} on ${action.entity}?`
      if (action.do === 'list.add') out.input = `Add to ${action.list}`
      if (action.do === 'list.clear') out.confirm = `Clear done items from ${action.list}?`
      if (action.do === 'counter.reset') out.confirm = `Set ${action.counter} back to 0?`
      // Opening a page or a new chat happens on the phone; Studio checked the path and text when it was saved.
      if (action.do === 'open') out.open = action.path
      if (action.do === 'chat') out.chat = action.text
      // A link goes only to a listed website or app, looked up now (the list may have changed since it was saved).
      if (action.do === 'link') {
        const to = ctx.house.link(String(action.link), action.path)
        if (to?.url) out.link = to.url
        if (to?.app) out.app = to.app
        if (!to) { out.tap = false; errors.push(`${action.link} is not on the link list (STUDIO_WIDGET_LINKS).`) }
      }
    }
    // A pill whose value came out empty is left out rather than drawn blank.
    if (node.children) out.children = (await Promise.all(node.children.map((kid, i) => render(kid, `${id}.${i}`)))).filter(kid => !(kid.type === 'chip' && !kid.text?.trim()))
    return out
  }
  const root = await render(custom.layout, '0')
  return { root, error: [...new Set(errors)].slice(0, 2).join(' · ') }
}

/** The saved piece at a place in the tree ("0.2.1"); null when there is none. */
export function nodeAt(layout: LayoutNode, id: string): LayoutNode | null {
  if (!/^0(\.\d{1,2}){0,6}$/.test(id)) return null
  let at: LayoutNode | undefined = layout
  for (const part of id.split('.').slice(1)) at = at?.children?.[Number(part)]
  return at || null
}

/**
 * A tap on a custom widget: an item in one of its lists (tick it), or a piece
 * with an action. Everything is looked up in the saved layout.
 */
export async function tapCustom(custom: CustomLayout, ctx: CustomContext, input: { node?: unknown; item?: unknown; text?: unknown }): Promise<WidgetState> {
  const node = nodeAt(custom.layout, String(input.node ?? ''))
  if (!node) throw new WidgetsError('That part of the widget is gone. The widget will refresh.', 404)
  const state = ctx.state
  if (node.type === 'list' && input.item !== undefined) {
    const name = String(node.source || '')
    const list = custom.lists[name]
    if (!list) throw new WidgetsError('Items in this list cannot be ticked here.')
    const itemId = String(input.item).slice(0, 40)
    if (list.source === 'vikunja') {
      const item = (await ctx.allglance.list(list.project)).find(i => i.id === itemId)
      if (!item) throw new WidgetsError('That item is not in the list any more.', 404)
      await ctx.allglance.setDone(item.id, !item.done)
      return state
    }
    const item = (state.lists[name] || []).find(i => i.id === itemId)
    if (!item) throw new WidgetsError('That item is not in the list any more.', 404)
    item.done = !item.done
    return state
  }
  const action = node.action
  if (!action) throw new WidgetsError('That part of the widget does nothing.')
  switch (action.do) {
    case 'counter.add': case 'counter.undo': case 'counter.reset': {
      const name = String(action.counter)
      const def = custom.counters[name]
      if (!def) throw new WidgetsError('That counter is not in this widget.')
      const counter = counterNow(state, name, def.daily, ctx.today)
      if (action.do === 'counter.add') { counter.undo = [...counter.undo, counter.count].slice(-20); counter.count = Math.min(99_999, counter.count + 1) }
      else if (action.do === 'counter.undo') { if (!counter.undo.length) throw new WidgetsError('Nothing to undo.', 409); counter.count = counter.undo.pop()! }
      else { counter.undo = [...counter.undo, counter.count].slice(-20); counter.count = 0 }
      if (!counter.day) counter.day = ctx.today
      state.counters[name] = counter
      return state
    }
    case 'list.add': case 'list.clear': {
      const name = String(action.list)
      const list = custom.lists[name]
      if (!list) throw new WidgetsError('That list is not in this widget.')
      if (action.do === 'list.add') {
        const title = cleanLine(input.text, WIDGET_LIMITS.item)
        if (!title) throw new WidgetsError('Type what to add first.')
        if (list.source === 'vikunja') { await ctx.allglance.add(list.project, title); return state }
        const items = state.lists[name] || []
        if (items.length >= MAX_LIST_ITEMS) throw new WidgetsError(`The list holds ${MAX_LIST_ITEMS} items. Clear done ones first.`, 409)
        state.lists[name] = [...items, { id: randomUUID().slice(0, 8), title, done: false }]
        return state
      }
      if (list.source === 'vikunja') throw new WidgetsError('Clear done items in Vikunja.')
      state.lists[name] = (state.lists[name] || []).filter(i => !i.done)
      return state
    }
    case 'ha':
      await ctx.house.call(String(action.service), String(action.entity))
      return state
    case 'refresh':
      return state
    case 'open': case 'chat': case 'link':
      // The phone handles these itself.
      return state
  }
  throw new WidgetsError('A widget cannot do that.')
}
