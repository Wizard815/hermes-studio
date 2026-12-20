/**
 * The widget layout language (docs/widgets.md, "Custom layouts"): how a house
 * model writes a widget of any shape without writing code.
 *
 * A layout is a small tree of pieces from a fixed list (rows, columns, text,
 * progress bars, lists, buttons, charts, timers…). Text may hold bindings
 * like `{{next.title}}` that Studio fills in from listed data sources, and a
 * tap may do one action from a listed set. `sanitizeLayout` checks the whole
 * tree; Studio resolves it into plain values (`RenderedNode`) and the phone
 * draws that with real Android views. Nothing in a layout is ever run.
 */

export const LAYOUT_LIMITS = { nodes: 60, depth: 6, text: 200, label: 40, children: 12, spark: 40, listMax: 8, name: 24 } as const

export const NODE_TYPES = ['column', 'row', 'stack', 'text', 'icon', 'chip', 'progress', 'spark', 'list', 'button', 'timer', 'spacer', 'divider'] as const
export type NodeType = typeof NODE_TYPES[number]

export const TEXT_SIZES = ['xs', 's', 'm', 'l', 'xl', 'xxl'] as const
export type TextSize = typeof TEXT_SIZES[number]
/** sp on the phone, px on the page preview. */
export const TEXT_SIZE_SP: Record<TextSize, number> = { xs: 11, s: 13, m: 15, l: 19, xl: 26, xxl: 38 }

/** Colour names, not values: the phone and the page each map them. `auto` = the widget's text colour. */
export const NODE_COLORS = {
  auto: '#ffffff', muted: '#c9d1d9', white: '#ffffff', black: '#111111', green: '#4ade80', red: '#f87171',
  amber: '#fbbf24', blue: '#60a5fa', purple: '#c084fc', teal: '#2dd4bf', pink: '#f472b6', glass: '#33ffffff',
} as const
export type NodeColor = keyof typeof NODE_COLORS

export const ALIGNS = ['start', 'center', 'end'] as const
export type Align = typeof ALIGNS[number]

/** What a tap may do. Every one is checked again by Studio when it is tapped. */
export const LAYOUT_ACTIONS = ['counter.add', 'counter.undo', 'counter.reset', 'list.add', 'list.clear', 'open', 'chat', 'ha', 'refresh'] as const
export type LayoutActionKind = typeof LAYOUT_ACTIONS[number]

export interface LayoutAction {
  do: LayoutActionKind
  /** counter.* : a counter name from `counters`. */
  counter?: string
  /** list.* : a list name from `lists`. */
  list?: string
  /** open: a Studio page, a path starting with `/`. */
  path?: string
  /** chat: the text a new Studio chat starts with (you press Send). */
  text?: string
  /** ha: `scene.turn_on` and friends, only those in STUDIO_WIDGET_HA_ACTIONS. */
  service?: string
  entity?: string
}

export interface LayoutNode {
  type: NodeType
  children?: LayoutNode[]
  /** text, chip, button label, timer prefix; may hold `{{bindings}}`. */
  text?: string
  size?: TextSize
  bold?: boolean
  color?: NodeColor
  /** column/row/stack: a fill behind it. */
  bg?: NodeColor
  align?: Align
  /** column/row: space between children, dp 0-24. */
  gap?: number
  /** column/row/stack: padding, dp 0-24. */
  pad?: number
  lines?: number
  icon?: string
  /** progress: a binding or number, out of `max`. */
  value?: string
  max?: string
  /** spark: a binding that gives a list of numbers. */
  values?: string
  /** list: a list name from `lists`, or `today` (calendar), `tasks`, `approvals`. */
  source?: string
  /** list: rows to show. */
  limit?: number
  /** timer: a binding that gives a time (ms). */
  to?: string
  action?: LayoutAction
}

export const LIST_SOURCES = ['studio', 'vikunja'] as const
export interface LayoutList { source: typeof LIST_SOURCES[number]; project: string }
export interface LayoutCounter { goal: number; daily: boolean }

/** Everything a custom widget is: the tree, and the counters and lists it owns. */
export interface CustomLayout {
  layout: LayoutNode
  counters: Record<string, LayoutCounter>
  lists: Record<string, LayoutList>
}

const NAME = /^[a-z][a-z0-9_]{0,23}$/
const ENTITY = /^[a-z_]{1,32}\.[a-z0-9_]{1,64}$/
const SERVICE = /^[a-z_]{1,32}\.[a-z_]{1,40}$/
const BUILT_IN_LISTS = ['today', 'tasks', 'approvals']

function oneLine(value: unknown, max: number): string {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}
function pick<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  const text = String(value ?? '').trim().toLowerCase()
  return (allowed as readonly string[]).includes(text) ? text as T : undefined
}
const clamp = (value: unknown, lo: number, hi: number): number | undefined => {
  const n = Math.round(Number(value))
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : undefined
}

/** A Studio page path: starts with one `/`, no scheme, no `..`, plain characters. */
export function cleanPath(value: unknown): string {
  const path = String(value ?? '').trim()
  return /^\/(?!\/)[A-Za-z0-9/_\-?=&.%]{0,200}$/.test(path) && !path.includes('..') ? path : ''
}

export function cleanAction(raw: unknown, names: { counters: Set<string>; lists: Set<string> }): LayoutAction | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const input = raw as Record<string, unknown>
  const kind = pick(input.do, LAYOUT_ACTIONS)
  if (!kind) return undefined
  if (kind.startsWith('counter.')) {
    const counter = String(input.counter ?? '')
    return names.counters.has(counter) ? { do: kind, counter } : undefined
  }
  if (kind.startsWith('list.')) {
    const list = String(input.list ?? '')
    return names.lists.has(list) ? { do: kind, list } : undefined
  }
  if (kind === 'open') { const path = cleanPath(input.path); return path ? { do: kind, path } : undefined }
  if (kind === 'chat') { const text = oneLine(input.text, LAYOUT_LIMITS.text); return text ? { do: kind, text } : undefined }
  if (kind === 'ha') {
    const service = String(input.service ?? '').trim().toLowerCase()
    const entity = String(input.entity ?? '').trim().toLowerCase()
    return SERVICE.test(service) && ENTITY.test(entity) ? { do: kind, service, entity } : undefined
  }
  return { do: 'refresh' }
}

/**
 * The code check every layout passes, whoever wrote it. Unknown pieces,
 * colours and actions are dropped; text is one short line; numbers are
 * clamped; the tree is cut at 60 pieces and 6 levels. A layout with nothing
 * left is null.
 */
export function sanitizeCustom(raw: unknown): CustomLayout | null {
  if (!raw || typeof raw !== 'object') return null
  const input = raw as Record<string, unknown>
  const counters: Record<string, LayoutCounter> = {}
  for (const [name, value] of Object.entries((input.counters && typeof input.counters === 'object' ? input.counters : {}) as Record<string, any>).slice(0, 8)) {
    if (!NAME.test(name)) continue
    counters[name] = { goal: clamp(value?.goal, 0, 9999) ?? 0, daily: value?.daily === true }
  }
  const lists: Record<string, LayoutList> = {}
  for (const [name, value] of Object.entries((input.lists && typeof input.lists === 'object' ? input.lists : {}) as Record<string, any>).slice(0, 4)) {
    if (!NAME.test(name) || BUILT_IN_LISTS.includes(name)) continue
    const source = pick(value?.source, LIST_SOURCES) ?? 'studio'
    lists[name] = { source, project: source === 'vikunja' ? oneLine(value?.project, 60) : '' }
  }
  const names = { counters: new Set(Object.keys(counters)), lists: new Set(Object.keys(lists)) }
  let count = 0
  const node = (rawNode: unknown, depth: number): LayoutNode | null => {
    if (!rawNode || typeof rawNode !== 'object' || count >= LAYOUT_LIMITS.nodes) return null
    const n = rawNode as Record<string, unknown>
    const type = pick(n.type, NODE_TYPES)
    if (!type) return null
    count++
    const out: LayoutNode = { type }
    const color = pick(n.color, Object.keys(NODE_COLORS) as NodeColor[])
    if (color) out.color = color
    const align = pick(n.align, ALIGNS)
    if (align) out.align = align
    switch (type) {
      case 'column': case 'row': case 'stack': {
        const bg = pick(n.bg, Object.keys(NODE_COLORS) as NodeColor[])
        if (bg) out.bg = bg
        const gap = clamp(n.gap, 0, 24); if (gap !== undefined) out.gap = gap
        const pad = clamp(n.pad, 0, 24); if (pad !== undefined) out.pad = pad
        const kids = Array.isArray(n.children) && depth < LAYOUT_LIMITS.depth ? n.children.slice(0, LAYOUT_LIMITS.children) : []
        out.children = kids.map(kid => node(kid, depth + 1)).filter((kid): kid is LayoutNode => !!kid)
        break
      }
      case 'text': case 'chip': {
        out.text = oneLine(n.text, LAYOUT_LIMITS.text)
        const size = pick(n.size, TEXT_SIZES); if (size) out.size = size
        if (n.bold === true) out.bold = true
        const lines = clamp(n.lines, 1, 6); if (lines !== undefined) out.lines = lines
        break
      }
      case 'icon':
        out.icon = oneLine(n.icon, 16)
        { const size = pick(n.size, TEXT_SIZES); if (size) out.size = size }
        break
      case 'progress':
        out.value = oneLine(n.value, 80)
        out.max = oneLine(n.max ?? '100', 80)
        break
      case 'spark':
        out.values = oneLine(n.values, 80)
        break
      case 'list': {
        const source = String(n.source ?? '')
        if (!names.lists.has(source) && !BUILT_IN_LISTS.includes(source)) { count--; return null }
        out.source = source
        out.limit = clamp(n.limit, 1, LAYOUT_LIMITS.listMax) ?? 4
        break
      }
      case 'button': {
        out.text = oneLine(n.text, LAYOUT_LIMITS.label) || '•'
        const action = cleanAction(n.action, names)
        if (!action) { count--; return null }
        out.action = action
        break
      }
      case 'timer':
        out.to = oneLine(n.to, 80)
        out.text = oneLine(n.text, LAYOUT_LIMITS.label)
        { const size = pick(n.size, TEXT_SIZES); if (size) out.size = size }
        break
    }
    if (type === 'chip' || type === 'button') {
      const bg = pick(n.bg, Object.keys(NODE_COLORS) as NodeColor[])
      if (bg) out.bg = bg
    }
    if (type !== 'button' && type !== 'list' && n.action) {
      const action = cleanAction(n.action, names)
      if (action) out.action = action
    }
    return out
  }
  const layout = node(input.layout, 0)
  if (!layout) return null
  return { layout, counters, lists }
}

// --- Bindings -------------------------------------------------------------------

/** The names a binding may start with. Everything else is left out. */
export const BINDING_ROOTS = ['counter', 'goal', 'next', 'today', 'tasks', 'approvals', 'list', 'ha', 'feed', 'now'] as const

const BINDING = /\{\{\s*([a-z][a-z0-9_]*(?:\.[A-Za-z0-9_-]+){0,8})\s*(?:\|\s*([a-z]+))?\s*\}\}/g
export const BINDING_FILTERS = ['round', 'pct', 'upper', 'lower', 'time', 'date', 'in', 'gb'] as const

/** Every `root.path` a layout reads, so Studio fetches only those. */
export function bindingsOf(custom: CustomLayout): string[] {
  const seen = new Set<string>()
  const walk = (n: LayoutNode) => {
    for (const text of [n.text, n.value, n.max, n.values, n.to]) {
      if (!text) continue
      for (const m of text.matchAll(BINDING)) seen.add(m[1])
      // A bare binding without braces (progress value "counter.water").
      if (!text.includes('{{') && /^[a-z][a-z0-9_]*(?:\.[A-Za-z0-9_-]+){0,8}$/.test(text.trim())) seen.add(text.trim())
    }
    n.children?.forEach(walk)
  }
  walk(custom.layout)
  return [...seen].filter(path => (BINDING_ROOTS as readonly string[]).includes(path.split('.')[0]))
}

/** Read `a.b.0.c` from plain data. Only own fields, no prototype names. */
export function readPath(data: unknown, path: string): unknown {
  let at: unknown = data
  for (const part of path.split('.')) {
    if (at === null || at === undefined || part === '__proto__' || part === 'constructor' || part === 'prototype') return undefined
    if (Array.isArray(at)) { const i = Number(part); at = Number.isInteger(i) ? at[i] : part === 'length' ? at.length : undefined; continue }
    if (typeof at !== 'object' || !Object.prototype.hasOwnProperty.call(at, part)) return undefined
    at = (at as Record<string, unknown>)[part]
  }
  return at
}

export interface FilterContext { now: number; locale?: string; timeZone?: string }

export function applyFilter(value: unknown, filter: string | undefined, ctx: FilterContext): string {
  const n = Number(value)
  switch (filter) {
    case 'round': return Number.isFinite(n) ? String(Math.round(n)) : String(value ?? '')
    case 'pct': return Number.isFinite(n) ? `${Math.round(n)}%` : ''
    case 'gb': return Number.isFinite(n) ? `${(n / 1024).toFixed(1)} GB` : ''
    case 'upper': return String(value ?? '').toUpperCase()
    case 'lower': return String(value ?? '').toLowerCase()
    case 'time': return Number.isFinite(n) && n > 0 ? new Date(n).toLocaleTimeString(ctx.locale || 'en-US', { hour: 'numeric', minute: '2-digit', timeZone: ctx.timeZone }) : ''
    case 'date': return Number.isFinite(n) && n > 0 ? new Date(n).toLocaleDateString(ctx.locale || 'en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: ctx.timeZone }) : ''
    case 'in': {
      if (!Number.isFinite(n) || n <= 0) return ''
      const minutes = Math.round((n - ctx.now) / 60_000)
      if (minutes <= 0) return 'now'
      if (minutes < 60) return `in ${minutes} min`
      if (minutes < 48 * 60) return `in ${Math.floor(minutes / 60)} h ${minutes % 60} min`
      return `in ${Math.floor(minutes / 1440)} days`
    }
  }
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return ''
  return String(value)
}

/** Fill `{{bindings}}` in a line of text from resolved data. Unknown bindings become ''. */
export function fillText(text: string, data: Record<string, unknown>, ctx: FilterContext): string {
  return text.replace(BINDING, (_m, path: string, filter?: string) => {
    const root = path.split('.')[0]
    if (!(BINDING_ROOTS as readonly string[]).includes(root)) return ''
    const f = filter && (BINDING_FILTERS as readonly string[]).includes(filter) ? filter : undefined
    return applyFilter(readPath(data, path), f, ctx).slice(0, LAYOUT_LIMITS.text)
  }).slice(0, LAYOUT_LIMITS.text)
}

/** A number from a binding or a literal ("counter.water", "{{feed.argos.gpu}}", "8"). */
export function fillNumber(text: string | undefined, data: Record<string, unknown>): number {
  const raw = String(text ?? '').trim()
  if (!raw) return 0
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw)
  const path = raw.replace(/^\{\{\s*|\s*(\|[a-z]+)?\s*\}\}$/g, '')
  const n = Number(readPath(data, path))
  return Number.isFinite(n) ? n : 0
}

// --- What the phone draws ------------------------------------------------------------

export interface RenderedItem { id: string; title: string; done: boolean; sub?: string }

/** A piece with every binding filled in: plain values only. `id` is its place in the tree ("0.2.1"). */
export interface RenderedNode {
  id: string
  type: NodeType
  text?: string
  size?: TextSize
  bold?: boolean
  color?: NodeColor
  bg?: NodeColor
  align?: Align
  gap?: number
  pad?: number
  lines?: number
  icon?: string
  /** progress: 0-1000 */
  progress?: number
  /** spark: up to 40 numbers */
  points?: number[]
  /** list */
  items?: RenderedItem[]
  /** list: tapping an item ticks it. */
  checkable?: boolean
  /** timer: when, ms */
  at?: number
  /** It does something when tapped. */
  tap?: boolean
  /** The phone asks first (Home Assistant actions). */
  confirm?: string
  /** The phone asks for a line of text first (list.add). */
  input?: string
  /** open: the phone opens this Studio page itself. */
  open?: string
  /** chat: the phone starts a new Studio chat with this text (you press Send). */
  chat?: string
  children?: RenderedNode[]
}

/** The JSON the model is shown for "Describe your own" (custom layouts). */
export const LAYOUT_GUIDE = [
  'For anything the simple kinds cannot show, use kind "custom" with a "custom" object:',
  '{"layout": <node>, "counters": {"name": {"goal": 8, "daily": true}}, "lists": {"name": {"source": "studio" | "vikunja", "project": "Groceries"}}}',
  `Node types: ${NODE_TYPES.join(', ')}.`,
  '- column/row/stack: {"type":"column","children":[...],"gap":0-24,"pad":0-24,"align":"start|center|end","bg":<color>}',
  `- text/chip: {"type":"chip","text":"...","bg":<color>,"size":"${TEXT_SIZES.join('|')}","bold":true,"color":<color>,"lines":1-6}`,
  '- icon: {"type":"icon","icon":"calendar|drop|bag|clock|check|star|note|bolt|home|heart|pill|dumbbell"}',
  '- progress: {"type":"progress","value":"counter.water","max":"goal.water"}   spark: {"type":"spark","values":"feed.argos.history"}',
  '- list: {"type":"list","source":"<a list name> | today | tasks | approvals","limit":1-8}',
  '- button: {"type":"button","text":"+ Cup","action":<action>}   timer: {"type":"timer","to":"next.at","text":"In"}   spacer, divider',
  `Colors: ${Object.keys(NODE_COLORS).join(', ')}.`,
  'Actions: {"do":"counter.add|counter.undo|counter.reset","counter":"name"}, {"do":"list.add|list.clear","list":"name"}, {"do":"open","path":"/hermes/chat"}, {"do":"chat","text":"..."}, {"do":"ha","service":"scene.turn_on","entity":"scene.movie"}, {"do":"refresh"}.',
  'Text may use bindings: {{counter.NAME}} {{goal.NAME}} {{next.title}} {{next.at|time}} {{next.at|in}} {{next.notes}} {{today.count}} {{tasks.open}} {{approvals.count}} {{list.NAME.left}} {{ha.DOMAIN.OBJECT.state}} {{ha.DOMAIN.OBJECT.attributes.ATTR}} {{feed.NAME.path.to.value}} {{now.at|time}} {{now.at|date}}.',
  `Filters: |${BINDING_FILTERS.join(' |')}. Keep it under ${LAYOUT_LIMITS.nodes} nodes.`,
].join('\n')

/**
 * A layout drawn before it is saved (the settings page): text as written,
 * bars half full, made-up list items. No house data is read.
 */
export function sketchNode(node: LayoutNode, id = '0', now = Date.now()): RenderedNode {
  const out: RenderedNode = { id, type: node.type }
  for (const key of ['size', 'bold', 'color', 'bg', 'align', 'gap', 'pad', 'lines', 'icon'] as const) {
    if (node[key] !== undefined) (out as any)[key] = node[key]
  }
  if (node.text !== undefined) out.text = node.text
  if (node.type === 'progress') out.progress = 500
  if (node.type === 'spark') out.points = [3, 5, 4, 7, 6, 9, 8, 11]
  if (node.type === 'timer') out.at = now + 90 * 60_000
  if (node.type === 'list') {
    out.items = Array.from({ length: Math.min(node.limit || 4, 3) }, (_, i) => ({ id: `s${i}`, title: `${node.source} ${i + 1}`, done: i === 2 }))
    out.checkable = !BUILT_IN_LISTS.includes(String(node.source))
  }
  if (node.action) out.tap = true
  if (node.children) out.children = node.children.map((kid, i) => sketchNode(kid, `${id}.${i}`, now))
  return out
}
