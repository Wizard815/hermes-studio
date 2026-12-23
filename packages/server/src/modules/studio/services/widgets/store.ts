import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  cleanLine, sanitizeWidgetDraft, WIDGET_LIMITS,
  type WidgetDraft, type WidgetListItem, type WidgetSpec,
} from '../../../../../../shared/widgets'

/**
 * `HERMES_WEB_UI_HOME/widgets.json` (docs/widgets.md): each user's widgets,
 * counters and the lists kept in Studio.
 */

export class WidgetsError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

export interface WidgetState {
  count: number
  /** `YYYY-MM-DD` the count belongs to (daily counters). */
  day: string
  /** Last counts before each tap, newest last, for Undo. */
  undo: number[]
  items: WidgetListItem[]
  /** custom layouts: their named counters and Studio lists. */
  counters: Record<string, CounterState>
  lists: Record<string, WidgetListItem[]>
}

export interface CounterState { count: number; day: string; undo: number[] }

interface FileShape {
  users: Record<string, WidgetSpec[]>
  state: Record<string, WidgetState>
}

export const MAX_WIDGETS_PER_USER = 30
export const MAX_LIST_ITEMS = 100
const MAX_UNDO = 20

const emptyState = (): WidgetState => ({ count: 0, day: '', undo: [], items: [], counters: {}, lists: {} })
const NAME = /^[a-z][a-z0-9_]{0,23}$/

function cleanSpec(raw: any): WidgetSpec | null {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !/^w_[A-Za-z0-9_-]{6,40}$/.test(raw.id)) return null
  return { ...sanitizeWidgetDraft(raw), id: raw.id, createdAt: Number(raw.createdAt) || 0, updatedAt: Number(raw.updatedAt) || 0 }
}

function cleanCounter(raw: any): CounterState {
  return {
    count: Math.max(0, Math.min(99_999, Math.round(Number(raw?.count) || 0))),
    day: typeof raw?.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.day) ? raw.day : '',
    undo: Array.isArray(raw?.undo) ? raw.undo.map(Number).filter(Number.isFinite).slice(-MAX_UNDO) : [],
  }
}

function cleanItems(raw: any): WidgetListItem[] {
  return Array.isArray(raw)
    ? raw.filter((i: any) => i && typeof i.id === 'string').slice(0, MAX_LIST_ITEMS)
      .map((i: any) => ({ id: String(i.id).slice(0, 40), title: cleanLine(i.title, WIDGET_LIMITS.item), done: !!i.done }))
      .filter((i: WidgetListItem) => i.title)
    : []
}

function cleanState(raw: any): WidgetState {
  const state = emptyState()
  if (!raw || typeof raw !== 'object') return state
  Object.assign(state, cleanCounter(raw))
  state.items = cleanItems(raw.items)
  for (const [name, value] of Object.entries(raw.counters || {}).slice(0, 8)) if (NAME.test(name)) state.counters[name] = cleanCounter(value)
  for (const [name, value] of Object.entries(raw.lists || {}).slice(0, 4)) if (NAME.test(name)) state.lists[name] = cleanItems(value)
  return state
}

export class WidgetsFile {
  private value: FileShape | null = null

  constructor(private readonly file: string, private readonly now: () => number = Date.now) {}

  private load(): FileShape {
    if (this.value) return this.value
    const next: FileShape = { users: {}, state: {} }
    try {
      if (existsSync(this.file)) {
        const raw = JSON.parse(readFileSync(this.file, 'utf8'))
        for (const [user, list] of Object.entries(raw?.users || {})) {
          if (!/^\d+$/.test(user) || !Array.isArray(list)) continue
          next.users[user] = list.map(cleanSpec).filter((w): w is WidgetSpec => !!w).slice(0, MAX_WIDGETS_PER_USER)
        }
        const known = new Set(Object.values(next.users).flat().map(w => w.id))
        for (const [id, state] of Object.entries(raw?.state || {})) if (known.has(id)) next.state[id] = cleanState(state)
      }
    } catch { /* a broken file starts empty; the next save replaces it */ }
    this.value = next
    return next
  }

  private save(): void {
    const value = this.load()
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = `${this.file}.${process.pid}.${randomUUID()}.tmp`
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, this.file)
  }

  list(userId: number): WidgetSpec[] {
    return (this.load().users[String(userId)] || []).map(w => ({ ...w }))
  }

  get(userId: number, id: string): WidgetSpec {
    const found = this.list(userId).find(w => w.id === id)
    if (!found) throw new WidgetsError('That widget is gone. Pick another one on the phone.', 404)
    return found
  }

  create(userId: number, draft: WidgetDraft): WidgetSpec {
    const value = this.load()
    const list = value.users[String(userId)] || []
    if (list.length >= MAX_WIDGETS_PER_USER) throw new WidgetsError(`You have ${MAX_WIDGETS_PER_USER} widgets. Delete one first.`, 409)
    const at = this.now()
    const widget: WidgetSpec = { ...sanitizeWidgetDraft(draft), id: `w_${randomUUID().replace(/-/g, '').slice(0, 16)}`, createdAt: at, updatedAt: at }
    value.users[String(userId)] = [...list, widget]
    this.save()
    return { ...widget }
  }

  update(userId: number, id: string, draft: WidgetDraft): WidgetSpec {
    const value = this.load()
    const list = value.users[String(userId)] || []
    const index = list.findIndex(w => w.id === id)
    if (index < 0) throw new WidgetsError('That widget is gone.', 404)
    const before = list[index]
    const widget: WidgetSpec = { ...sanitizeWidgetDraft(draft, before), id, createdAt: before.createdAt, updatedAt: this.now() }
    list[index] = widget
    // A different kind starts from nothing.
    if (before.kind !== widget.kind) delete value.state[id]
    this.save()
    return { ...widget }
  }

  remove(userId: number, id: string): void {
    const value = this.load()
    const list = value.users[String(userId)] || []
    if (!list.some(w => w.id === id)) throw new WidgetsError('That widget is gone.', 404)
    value.users[String(userId)] = list.filter(w => w.id !== id)
    delete value.state[id]
    this.save()
  }

  state(id: string): WidgetState {
    const found = this.load().state[id]
    return found ? cleanState(JSON.parse(JSON.stringify(found))) : emptyState()
  }

  setState(id: string, state: WidgetState): void {
    this.load().state[id] = cleanState(state)
    this.save()
  }
}
