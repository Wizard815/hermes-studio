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
export const LAYOUT_ACTIONS = ['counter.add', 'counter.undo', 'counter.reset', 'list.add', 'list.clear', 'open', 'link', 'chat', 'ha', 'refresh'] as const
export type LayoutActionKind = typeof LAYOUT_ACTIONS[number]

export interface LayoutAction {
  do: LayoutActionKind
  /** counter.* : a counter name from `counters`. */
  counter?: string
  /** list.* : a list name from `lists`. */
  list?: string
  /** open: a Studio page, a path starting with `/`. */
  path?: string
  /** link: a name from the link list (STUDIO_WIDGET_LINKS and the house apps); `path` may add a page on its website. */
  link?: string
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
  /** list: a list name from `lists`, `today` (calendar), `tasks`, `approvals`, or a feed's list (`feed.argos.engine.models`). */
  source?: string
  /** list from a feed: each row's text, with `{{item.field}}` for that row's fields. */
  item?: string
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
/** A list read from a feed: `feed.NAME.path.to.array`. */
export const FEED_LIST = /^feed\.[a-z][a-z0-9_]{0,23}(?:\.[A-Za-z0-9_-]+){0,7}$/

/** Home Assistant domains a model may name without the `ha.` root ({{sensor.outside.state}}). */
const HA_DOMAINS = ['sensor', 'binary_sensor', 'light', 'switch', 'scene', 'script', 'cover', 'lock', 'climate', 'person', 'input_boolean', 'media_player', 'fan', 'weather', 'device_tracker', 'sun']

/** Mend common slips in bindings: an HA entity without `ha.` gets it. */
export function mendBindings(text: string): string {
  return text.replace(/\{\{\s*([a-z_]+)\.([a-z0-9_]+)((?:\.[A-Za-z0-9_-]+)*)(\s*(?:\|[^}]*)?)\}\}/g, (whole, domain: string, object: string, rest: string, tail: string) =>
    HA_DOMAINS.includes(domain) ? `{{ha.${domain}.${object}${rest || '.state'}${tail}}}` : whole)
}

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

/** A website for a link: http(s), no user or password in it, plain characters, one line. */
export function cleanUrl(value: unknown): string {
  const raw = String(value ?? '').trim()
  if (raw.length > 300 || !/^https?:\/\/[^\s"'<>\\]+$/i.test(raw)) return ''
  try {
    const url = new URL(raw)
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || !url.hostname) return ''
    return url.toString()
  } catch { return '' }
}

/** An Android package name: two or more dotted parts of letters, digits and `_`. */
export function cleanApp(value: unknown): string {
  const app = String(value ?? '').trim()
  return app.length <= 100 && /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(app) ? app : ''
}

/** A link list name: lower case letters, digits, `-` and `_`. */
export const LINK_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/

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
  if (kind === 'link') {
    const link = String(input.link ?? '').trim().toLowerCase()
    if (!LINK_NAME.test(link)) return undefined
    const path = cleanPath(input.path)
    return path ? { do: kind, link, path } : { do: kind, link }
  }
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
        out.text = mendBindings(oneLine(n.text, LAYOUT_LIMITS.text))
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
        if (!names.lists.has(source) && !BUILT_IN_LISTS.includes(source) && !FEED_LIST.test(source)) { count--; return null }
        out.source = source
        if (FEED_LIST.test(source)) out.item = oneLine(n.item, LAYOUT_LIMITS.text) || '{{item}}'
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
  // The widget is already the card (its colour, its corners): a box around
  // everything only loses room, so the outermost piece never gets one.
  delete layout.bg
  return { layout, counters, lists }
}

// --- Bindings -------------------------------------------------------------------

/** The names a binding may start with. Everything else is left out. */
export const BINDING_ROOTS = ['counter', 'goal', 'next', 'today', 'tasks', 'approvals', 'list', 'ha', 'feed', 'history', 'item', 'now'] as const

const BINDING = /\{\{\s*([a-z][a-z0-9_]*(?:\.[A-Za-z0-9_-]+){0,8})\s*(?:\|\s*([a-z]+))?\s*\}\}/g
export const BINDING_FILTERS = ['round', 'pct', 'upper', 'lower', 'time', 'date', 'in', 'gb', 'yesno'] as const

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
    if (n.source && FEED_LIST.test(n.source)) seen.add(n.source)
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
    case 'yesno': {
      const v = String(value ?? '').toLowerCase()
      return ['true', 'on', 'open', 'home', '1', 'yes'].includes(v) ? 'Yes' : ['false', 'off', 'closed', 'not_home', '0', 'no'].includes(v) ? 'No' : String(value ?? '')
    }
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
  // A list of plain values (a model's apps) reads as "faith, titan".
  if (Array.isArray(value) && value.every(v => ['string', 'number'].includes(typeof v))) return value.slice(0, 8).join(', ')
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
  }).replace(/\{\{[^}]*\}\}/g, '')
    // A value that came out empty leaves no dangling "·" behind.
    .replace(/(?:\s*[·•|,]\s*)+$/, '').replace(/^(?:\s*[·•|,]\s*)+/, '')
    .slice(0, LAYOUT_LIMITS.text)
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
  /** link: the website the phone opens (its host was on the link list). */
  link?: string
  /** link: the app the phone opens first, when it is installed (it was on the app list). */
  app?: string
  children?: RenderedNode[]
}

/** The JSON the model is shown for "Describe your own" (custom layouts). */
export const LAYOUT_GUIDE = [
  'For anything the simple kinds cannot show, use kind "custom" with a "custom" object:',
  '{"layout": <node>, "counters": {"name": {"goal": 8, "daily": true}}, "lists": {"name": {"source": "studio" | "vikunja", "project": "Groceries"}}}',
  `Node types: ${NODE_TYPES.join(', ')}.`,
  '- column/row/stack: {"type":"column","children":[...],"gap":0-24,"pad":0-24,"align":"start|center|end","bg":<color>}. column = top to bottom (a number with its label under it), row = side by side, stack = pieces drawn ON TOP of each other (only for a label over a bar).',
  `- text/chip: {"type":"chip","text":"...","bg":<color>,"size":"${TEXT_SIZES.join('|')}","bold":true,"color":<color>,"lines":1-6}`,
  '- icon: {"type":"icon","icon":"calendar|drop|bag|clock|check|star|note|bolt|home|heart|pill|dumbbell"}',
  '- progress: {"type":"progress","value":"counter.water","max":"goal.water"}   spark (a line of recent readings): {"type":"spark","values":"history.argos.pcs.0.gpus.0.util"}',
  '- list: {"type":"list","source":"<a list name> | today | tasks | approvals","limit":1-8}',
  '- list from a feed: {"type":"list","source":"feed.argos.engine.models","item":"{{item.id}} · {{item.busy}} busy","limit":1-8}',
  '- button: {"type":"button","text":"+ Cup","action":<action>}   timer: {"type":"timer","to":"next.at","text":"In"}   spacer, divider',
  'The widget is already a card in its colour and a custom layout gets no title bar: never wrap everything in a box (no bg on the outermost piece), make the first line a short header, and spend the room on data. Give a row or column a bg only to set a small group apart.',
  `Colors: ${Object.keys(NODE_COLORS).join(', ')}.`,
  'Actions: {"do":"counter.add|counter.undo|counter.reset","counter":"name"}, {"do":"list.add|list.clear","list":"name"}, {"do":"open","path":"/hermes/chat"}, {"do":"link","link":"<a name from links>","path":"/optional/page"}, {"do":"chat","text":"..."}, {"do":"ha","service":"scene.turn_on","entity":"scene.movie"}, {"do":"refresh"}.',
  'Text may use bindings: {{counter.NAME}} {{goal.NAME}} {{next.title}} {{next.at|time}} {{next.at|in}} {{next.notes}} {{today.count}} {{tasks.open}} {{approvals.count}} {{list.NAME.left}} {{ha.DOMAIN.OBJECT.state}} {{ha.DOMAIN.OBJECT.attributes.ATTR}} {{feed.NAME.path.to.value}} {{feed.NAME.some.list.length}} {{now.at|time}} {{now.at|date}}. history.NAME.path is the last readings of a number in a feed (for spark).',
  `Filters: |${BINDING_FILTERS.join(' |')}. Keep it under ${LAYOUT_LIMITS.nodes} nodes.`,
  'A binding is one plain path and at most one filter: no math, no brackets. |gb turns MB into GB, |pct adds %, |in says how long until a time, |yesno turns true/on into Yes. Home Assistant values always start with ha. ({{ha.sensor.outside.state}}).',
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
    const fromFeed = FEED_LIST.test(String(node.source))
    out.items = Array.from({ length: Math.min(node.limit || 4, 3) }, (_, i) => ({ id: `s${i}`, title: fromFeed ? `${node.item || '{{item}}'}` : `${node.source} ${i + 1}`, done: !fromFeed && i === 2 }))
    out.checkable = !fromFeed && !BUILT_IN_LISTS.includes(String(node.source))
  }
  if (node.action) out.tap = true
  if (node.children) out.children = node.children.map((kid, i) => sketchNode(kid, `${id}.${i}`, now))
  return out
}

// --- Editing by hand (the settings page) -------------------------------------------
// Pieces are found by their place in the tree ("0.2.1"), like taps. Every
// function returns a new layout; the input is never changed.

export const CONTAINER_TYPES: readonly NodeType[] = ['column', 'row', 'stack']

/** A new piece of a type, filled in enough to show something. */
export function starterNode(type: NodeType): LayoutNode {
  switch (type) {
    case 'column': case 'row': case 'stack': return { type, gap: 6, children: [] }
    case 'text': return { type, text: 'Text' }
    case 'chip': return { type, text: 'Chip' }
    case 'icon': return { type, icon: 'star' }
    case 'progress': return { type, value: '50', max: '100' }
    case 'spark': return { type, values: '' }
    case 'list': return { type, source: 'tasks', limit: 4 }
    case 'button': return { type, text: 'Refresh', action: { do: 'refresh' } }
    case 'timer': return { type, to: 'next.at', text: 'In' }
    default: return { type }
  }
}

function placeParts(id: string): number[] | null {
  if (!/^0(\.\d{1,2}){0,6}$/.test(id)) return null
  return id.split('.').slice(1).map(Number)
}

export function pieceAt(layout: LayoutNode, id: string): LayoutNode | null {
  const parts = placeParts(id)
  if (!parts) return null
  let at: LayoutNode | undefined = layout
  for (const part of parts) at = at?.children?.[part]
  return at || null
}

function edited(custom: CustomLayout, change: (root: LayoutNode) => void): CustomLayout {
  const copy: CustomLayout = JSON.parse(JSON.stringify(custom))
  change(copy.layout)
  return copy
}

/** Set fields on one piece; `undefined` removes a field. */
export function setPiece(custom: CustomLayout, id: string, fields: Partial<LayoutNode>): CustomLayout {
  return edited(custom, root => {
    const node = pieceAt(root, id)
    if (!node) return
    for (const [key, value] of Object.entries(fields)) {
      if (key === 'children' || key === 'type') continue
      if (value === undefined || value === '') delete (node as any)[key]
      else (node as any)[key] = value
    }
  })
}

/**
 * Add a piece: inside `id` when it holds pieces, else just after it.
 * Returns the new layout and the new piece's place (null when it did not fit).
 */
export function addPiece(custom: CustomLayout, id: string, type: NodeType): { custom: CustomLayout; id: string | null } {
  let added: string | null = null
  const next = edited(custom, root => {
    const target = pieceAt(root, id)
    if (!target) return
    const depth = id.split('.').length
    if (CONTAINER_TYPES.includes(target.type) && depth < LAYOUT_LIMITS.depth) {
      target.children = target.children || []
      if (target.children.length >= LAYOUT_LIMITS.children) return
      target.children.push(starterNode(type))
      added = `${id}.${target.children.length - 1}`
      return
    }
    const parentId = id.split('.').slice(0, -1).join('.')
    const parent = parentId ? pieceAt(root, parentId) : null
    if (!parent?.children || parent.children.length >= LAYOUT_LIMITS.children) return
    const index = Number(id.split('.').at(-1)) + 1
    parent.children.splice(index, 0, starterNode(type))
    added = `${parentId}.${index}`
  })
  return { custom: added ? next : custom, id: added }
}

/** Move a piece one place up (-1) or down (+1) among its siblings. Returns its new place. */
export function movePiece(custom: CustomLayout, id: string, by: -1 | 1): { custom: CustomLayout; id: string } {
  const parentId = id.split('.').slice(0, -1).join('.')
  const index = Number(id.split('.').at(-1))
  const parent = parentId ? pieceAt(custom.layout, parentId) : null
  const to = index + by
  if (!parent?.children || to < 0 || to >= parent.children.length) return { custom, id }
  const next = edited(custom, root => {
    const kids = pieceAt(root, parentId)!.children!
    const [node] = kids.splice(index, 1)
    kids.splice(to, 0, node)
  })
  return { custom: next, id: `${parentId}.${to}` }
}

/** Remove a piece. The outermost piece stays. */
export function removePiece(custom: CustomLayout, id: string): CustomLayout {
  const parentId = id.split('.').slice(0, -1).join('.')
  if (!parentId) return custom
  return edited(custom, root => {
    pieceAt(root, parentId)?.children?.splice(Number(id.split('.').at(-1)), 1)
  })
}

/** Values a text can show, for the "Insert a value" menu. */
export function bindingChoices(custom: CustomLayout, feeds: string[] = [], ha = false): string[] {
  const out: string[] = []
  for (const name of Object.keys(custom.counters)) out.push(`{{counter.${name}}}`, `{{goal.${name}}}`)
  for (const name of Object.keys(custom.lists)) out.push(`{{list.${name}.left}}`)
  out.push('{{next.title}}', '{{next.at|time}}', '{{next.at|in}}', '{{next.notes}}', '{{today.count}}', '{{tasks.open}}', '{{approvals.count}}', '{{now.at|time}}', '{{now.at|date}}')
  for (const feed of feeds) out.push(`{{feed.${feed}.}}`)
  if (ha) out.push('{{ha.sensor.NAME.state}}')
  return out
}
