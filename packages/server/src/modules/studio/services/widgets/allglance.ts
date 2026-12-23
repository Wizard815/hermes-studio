import { cleanLine, WIDGET_LIMITS, type WidgetListItem } from '../../../../../../shared/widgets'

/**
 * What widgets read from ALLGlance (docs/widgets.md), over its REST front
 * door with the connection from Connections → Agent work: the calendar
 * (dayGLANCE blocks) and Vikunja lists. Reads as that token, so a household
 * token only shows household items.
 */

export interface AllGlanceEvent { id: string; title: string; at: number; end: number; allDay: boolean; notes: string }

export interface WidgetAllGlance {
  configured(): Promise<boolean>
  /** Events of a day, `YYYY-MM-DD`. */
  day(date: string): Promise<AllGlanceEvent[]>
  /** Open and done Vikunja tasks in a project (name or id; empty = all). */
  list(project: string): Promise<WidgetListItem[]>
  add(project: string, title: string): Promise<void>
  setDone(id: string, done: boolean): Promise<void>
}

export class WidgetAllGlanceError extends Error {
  constructor(message: string, readonly status = 502) { super(message) }
}

/** `YYYY-MM-DD` + `HH:MM` as a time in this server's time zone (`TZ`). */
export function localTime(date: string, clock: string): number {
  const [y, m, d] = date.split('-').map(Number)
  const [h, mi] = (clock || '00:00').split(':').map(Number)
  return new Date(y, (m || 1) - 1, d || 1, h || 0, mi || 0).getTime()
}

/** A dayGLANCE block as an event; null when it has no usable date. */
export function eventOf(block: any, date: string): AllGlanceEvent | null {
  const day = typeof block?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(block.date) ? block.date : date
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || block?.completed) return null
  const clock = typeof block?.start_time === 'string' && /^\d{1,2}:\d{2}/.test(block.start_time) ? block.start_time.slice(0, 5) : ''
  const allDay = !!block?.all_day || !clock
  const at = localTime(day, allDay ? '00:00' : clock)
  const minutes = Number(block?.duration_minutes)
  const end = allDay ? localTime(day, '23:59') : at + (Number.isFinite(minutes) && minutes > 0 ? minutes : 30) * 60_000
  return {
    id: String(block?.id ?? ''),
    title: cleanLine(block?.title, 80) || '(untitled)',
    at, end, allDay,
    notes: String(block?.notes ?? '').slice(0, 600),
  }
}

/** Tasks from `GET /api/allglance/tasks` (`{ vikunja: [...], dayglance: [...] }`) in one project. */
export function listOf(body: any, project: string): WidgetListItem[] {
  const tasks: any[] = Array.isArray(body?.vikunja) ? body.vikunja : Array.isArray(body?.tasks) ? body.tasks.filter((t: any) => t?.source === 'vikunja') : []
  const want = project.trim().toLowerCase()
  const inProject = (t: any) => {
    if (!want) return true
    if (/^\d+$/.test(want)) return String(t?.project_id ?? '') === want
    const title = String(t?.extra?.project_title ?? t?.project_title ?? '').trim().toLowerCase()
    return title === want
  }
  return tasks.filter(inProject).slice(0, 200).map(t => ({
    id: String(t?.id ?? ''),
    title: cleanLine(t?.title, WIDGET_LIMITS.item) || '(untitled)',
    done: !!t?.completed,
  })).filter(t => t.id)
}

export class AllGlanceRest implements WidgetAllGlance {
  constructor(private readonly connection: () => Promise<{ url: string; token: string }>, private readonly fetcher: typeof fetch = fetch) {}

  async configured(): Promise<boolean> {
    try { return !!(await this.connection()).url } catch { return false }
  }

  private async call(method: string, path: string, body?: unknown): Promise<any> {
    const { url, token } = await this.connection()
    if (!url) throw new WidgetAllGlanceError('ALLGlance is not connected. Add its address in Connections → Agent work.', 409)
    let res: Response
    try {
      res = await this.fetcher(`${url}/api/allglance${path}`, {
        method,
        redirect: 'error',
        headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(10_000),
      })
    } catch (error) {
      throw new WidgetAllGlanceError(`ALLGlance is unreachable: ${error instanceof Error ? error.message : String(error)}`)
    }
    const text = await res.text()
    if (!res.ok) {
      let reason = ''
      try { reason = String(JSON.parse(text)?.error || '') } catch { /* not JSON */ }
      throw new WidgetAllGlanceError(`ALLGlance answered ${res.status}${reason ? `: ${reason.slice(0, 160)}` : ''}`)
    }
    try { return text ? JSON.parse(text) : null } catch { throw new WidgetAllGlanceError('ALLGlance sent an answer Studio could not read') }
  }

  async day(date: string): Promise<AllGlanceEvent[]> {
    const body = await this.call('GET', `/days/${encodeURIComponent(date)}`)
    const blocks: any[] = Array.isArray(body?.blocks) ? body.blocks : []
    return blocks.map(b => eventOf(b, date)).filter((e): e is AllGlanceEvent => !!e).sort((a, b) => a.at - b.at)
  }

  async list(project: string): Promise<WidgetListItem[]> {
    return listOf(await this.call('GET', '/tasks'), project)
  }

  async add(project: string, title: string): Promise<void> {
    await this.call('POST', '/tasks', { title, source: 'vikunja', ...(project ? { project: /^\d+$/.test(project) ? Number(project) : project } : {}) })
  }

  async setDone(id: string, done: boolean): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new WidgetAllGlanceError('That item is not in the list any more.', 404)
    await this.call('PATCH', `/tasks/vikunja/${encodeURIComponent(id)}`, { done })
  }
}
