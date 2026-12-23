/**
 * House data for custom widget layouts (docs/widgets.md, "House feeds" and
 * "Home Assistant"). Only what Wizard lists in env vars: a layout can name a
 * feed or an entity, never an address. Reads are short, capped and cached for
 * a minute; Home Assistant actions are only the services on the list.
 */

import { cleanApp, cleanUrl, LINK_NAME } from '../../../../../../shared/widget-layout'
import { presetFor, shapeOf, SOURCE_PRESETS, type SourceInfo } from '../../../../../../shared/widget-sources'

export interface HouseFeed { name: string; url: string; token: string; about: string; preset?: string }

/** How many readings a usage history keeps (one per feed read, at most one a minute). */
export const HISTORY_POINTS = 40

const NAME = /^[a-z][a-z0-9_]{0,23}$/
const ENTITY = /^[a-z_]{1,32}\.[a-z0-9_]{1,64}$/
const MAX_BYTES = 512 * 1024
const CACHE_MS = 60_000

export class HouseError extends Error {
  constructor(message: string, readonly status = 502) { super(message) }
}

/**
 * `STUDIO_WIDGET_FEEDS`: a JSON list of `{"name","url","token_env","about","preset"}`.
 * Bad entries are skipped; a token is read from the env var it names. `about`
 * tells the widget model what the feed is; Argos's /api/overview and
 * /api/schedule/status are known without it.
 */
export function feedsFromEnv(env: NodeJS.ProcessEnv = process.env): HouseFeed[] {
  let raw: unknown
  try { raw = JSON.parse(String(env.STUDIO_WIDGET_FEEDS || '[]')) } catch { return [] }
  if (!Array.isArray(raw)) return []
  const out: HouseFeed[] = []
  for (const item of raw.slice(0, 12)) {
    const name = String(item?.name ?? '')
    const url = String(item?.url ?? '').trim()
    if (!NAME.test(name) || !/^https?:\/\/[^\s]+$/i.test(url) || out.some(f => f.name === name)) continue
    const tokenEnv = String(item?.token_env ?? '')
    const preset = presetFor(url, typeof item?.preset === 'string' ? item.preset : undefined)
    const about = String(item?.about ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300)
    out.push({ name, url, token: /^[A-Z][A-Z0-9_]{0,63}$/.test(tokenEnv) ? String(env[tokenEnv] || '') : '', about, preset })
  }
  return out
}

export interface HouseLink { name: string; url: string; app: string; about: string }

/** The house's own apps, so "open FAITH" works with no setup. STUDIO_WIDGET_LINKS adds their websites (same name) and more. */
export const HOUSE_APPS: HouseLink[] = [
  { name: 'faith', url: '', app: 'family.faith.app', about: "FAITH, the family's assistant" },
  { name: 'dash', url: '', app: 'dash.app', about: 'D.A.S.H, the truck and home handheld' },
  { name: 'orb', url: '', app: 'com.ponderingorb.app', about: 'Pondering Orb, the dashboard' },
  { name: 'home-assistant', url: '', app: 'io.homeassistant.companion.android', about: 'Home Assistant' },
]

/**
 * `STUDIO_WIDGET_LINKS`: a JSON list of `{"name","url","app","about"}`, the
 * only websites and apps a widget button may open. A tap opens the app when it
 * is on the phone, else the website. An entry named like a house app adds to
 * it; `"app": ""` there leaves the app out. Bad entries are skipped.
 */
export function linksFromEnv(env: NodeJS.ProcessEnv = process.env): HouseLink[] {
  const out = HOUSE_APPS.map(link => ({ ...link }))
  let raw: unknown
  try { raw = JSON.parse(String(env.STUDIO_WIDGET_LINKS || '[]')) } catch { raw = [] }
  for (const item of Array.isArray(raw) ? raw.slice(0, 24) : []) {
    const name = String(item?.name ?? '').trim().toLowerCase()
    if (!LINK_NAME.test(name)) continue
    const url = cleanUrl(item?.url)
    const app = typeof item?.app === 'string' ? cleanApp(item.app) : undefined
    const about = String(item?.about ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120)
    const known = out.find(l => l.name === name)
    if (known) {
      if (url) known.url = url
      if (app !== undefined) known.app = app
      if (about) known.about = about
    } else if (url || app) out.push({ name, url, app: app || '', about: about || name })
  }
  return out.filter(l => l.url || l.app)
}

export interface HaConfig { url: string; token: string; actions: string[] }

/** `STUDIO_WIDGET_HA_URL`, `STUDIO_WIDGET_HA_TOKEN`, `STUDIO_WIDGET_HA_ACTIONS` (default scene.turn_on,script.turn_on). */
export function haFromEnv(env: NodeJS.ProcessEnv = process.env): HaConfig | null {
  const url = String(env.STUDIO_WIDGET_HA_URL || '').trim().replace(/\/+$/, '')
  const token = String(env.STUDIO_WIDGET_HA_TOKEN || '').trim()
  if (!/^https?:\/\//i.test(url) || !token) return null
  const actions = String(env.STUDIO_WIDGET_HA_ACTIONS ?? 'scene.turn_on,script.turn_on').split(',')
    .map(s => s.trim().toLowerCase()).filter(s => /^[a-z_]{1,32}\.[a-z_]{1,40}$/.test(s))
  return { url, token, actions }
}

/** `a.0.b` from plain JSON; own fields only. */
function readPlain(data: unknown, path: string): unknown {
  let at: any = data
  for (const part of path.split('.')) {
    if (at === null || typeof at !== 'object' || ['__proto__', 'constructor', 'prototype'].includes(part)) return undefined
    if (!Object.prototype.hasOwnProperty.call(at, part)) return undefined
    at = at[part]
  }
  return at
}

async function readJson(fetcher: typeof fetch, url: string, init: RequestInit, what: string): Promise<unknown> {
  let res: Response
  try {
    res = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(6_000) })
  } catch (error) {
    throw new HouseError(`${what} is unreachable: ${error instanceof Error ? error.message.slice(0, 100) : String(error)}`)
  }
  const text = await res.text()
  if (!res.ok) throw new HouseError(`${what} answered ${res.status}`)
  if (text.length > MAX_BYTES) throw new HouseError(`${what} sent more than 512 KB`)
  try { return JSON.parse(text) } catch { throw new HouseError(`${what} did not send JSON`) }
}

export class House {
  private cache = new Map<string, { at: number; value: unknown }>()
  /** feed name -> path -> readings, for paths a layout asked the history of. */
  private histories = new Map<string, Map<string, number[]>>()

  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  feedNames(): string[] { return feedsFromEnv(this.env).map(f => f.name) }
  ha(): HaConfig | null { return haFromEnv(this.env) }
  links(): HouseLink[] { return linksFromEnv(this.env) }
  /** Where a link tap goes: the app and/or the website (with `path` added), or null when the name is not listed. */
  link(name: string, path?: string): { url: string; app: string } | null {
    const link = this.links().find(l => l.name === name)
    if (!link) return null
    let url = link.url
    if (url && path) { const u = new URL(url); u.pathname = (u.pathname.replace(/\/+$/, '') + path.split('?')[0]).replace(/\/{2,}/g, '/'); if (path.includes('?')) u.search = path.slice(path.indexOf('?')); url = u.toString() }
    return { url, app: link.app }
  }

  private async cached(key: string, load: () => Promise<unknown>): Promise<unknown> {
    const hit = this.cache.get(key)
    if (hit && this.now() - hit.at < CACHE_MS) return hit.value
    const value = await load()
    this.cache.set(key, { at: this.now(), value })
    if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value as string)
    return value
  }

  async feed(name: string): Promise<unknown> {
    const feed = feedsFromEnv(this.env).find(f => f.name === name)
    if (!feed) throw new HouseError(`No house feed named ${name}. Add it to STUDIO_WIDGET_FEEDS.`, 404)
    return this.cached(`feed:${name}`, async () => {
      const value = await readJson(this.fetcher, feed.url, {
        headers: { Accept: 'application/json', ...(feed.token ? { Authorization: `Bearer ${feed.token}` } : {}) },
      }, `Feed ${name}`)
      this.record(name, value)
      return value
    })
  }

  /** Add this reading to every history kept for the feed. */
  private record(name: string, value: unknown) {
    for (const [path, points] of this.histories.get(name) || []) {
      const n = Number(readPlain(value, path))
      if (!Number.isFinite(n)) continue
      points.push(n)
      if (points.length > HISTORY_POINTS) points.splice(0, points.length - HISTORY_POINTS)
    }
  }

  /**
   * The last readings of one number in a feed (`argos`, `pcs.0.gpus.0.util`),
   * oldest first. Studio starts keeping a path the first time a layout asks,
   * and adds a reading each time it reads the feed (at most once a minute).
   */
  async history(name: string, path: string): Promise<number[]> {
    if (!/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+){0,8}$/.test(path)) return []
    let paths = this.histories.get(name)
    if (!paths) { paths = new Map(); this.histories.set(name, paths) }
    if (!paths.has(path)) {
      if (paths.size >= 20) return []
      const first = Number(readPlain(this.cache.get(`feed:${name}`)?.value, path))
      paths.set(path, Number.isFinite(first) ? [first] : [])
    }
    await this.feed(name)
    return [...paths.get(path)!]
  }

  /**
   * What the widget model is shown about each feed: what it is, its fields,
   * and the real field names read from it now (or a sample when it can't be
   * read). Names and numbers only; no addresses or tokens.
   */
  async catalog(): Promise<SourceInfo[]> {
    const out: SourceInfo[] = []
    for (const feed of feedsFromEnv(this.env)) {
      const preset = feed.preset ? SOURCE_PRESETS[feed.preset] : undefined
      let shape: string[]
      try { shape = shapeOf(await this.feed(feed.name)) } catch { shape = preset ? shapeOf(preset.sample) : [] }
      out.push({ name: feed.name, about: feed.about || preset?.about || '', fields: preset?.fields || [], shape })
    }
    return out
  }

  /** Home Assistant entities the model may name: `light.kitchen (Kitchen) = on`. At most 80, scenes and sensors first. */
  async entities(): Promise<string[]> {
    const ha = this.ha()
    if (!ha) return []
    try {
      const body = await this.cached('ha:*', () => readJson(this.fetcher, `${ha.url}/api/states`, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${ha.token}` },
      }, 'Home Assistant')) as any[]
      const order = ['scene', 'script', 'sensor', 'binary_sensor', 'cover', 'lock', 'light', 'switch', 'climate', 'person']
      return (Array.isArray(body) ? body : [])
        .filter(e => typeof e?.entity_id === 'string' && ENTITY.test(e.entity_id))
        .sort((a, b) => ((order.indexOf(a.entity_id.split('.')[0]) + 99) % 99) - ((order.indexOf(b.entity_id.split('.')[0]) + 99) % 99))
        .slice(0, 80)
        .map(e => {
          const name = String(e.attributes?.friendly_name ?? '').replace(/[\u0000-\u001f()]/g, ' ').trim().slice(0, 40)
          const unit = String(e.attributes?.unit_of_measurement ?? '').slice(0, 8)
          return `${e.entity_id}${name ? ` (${name})` : ''} = ${String(e.state ?? '').slice(0, 30)}${unit ? ` ${unit}` : ''}`
        })
    } catch {
      return []
    }
  }

  async state(entity: string): Promise<{ state: string; attributes: Record<string, unknown> }> {
    const ha = this.ha()
    if (!ha) throw new HouseError('Home Assistant is not set for widgets (STUDIO_WIDGET_HA_URL and STUDIO_WIDGET_HA_TOKEN).', 409)
    if (!ENTITY.test(entity)) throw new HouseError('Not a Home Assistant entity.', 400)
    const body = await this.cached(`ha:${entity}`, () => readJson(this.fetcher, `${ha.url}/api/states/${entity}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${ha.token}` },
    }, 'Home Assistant')) as any
    const attributes: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(body?.attributes || {}).slice(0, 40)) {
      if (['string', 'number', 'boolean'].includes(typeof value)) attributes[key] = typeof value === 'string' ? value.slice(0, 120) : value
    }
    return { state: String(body?.state ?? '').slice(0, 120), attributes }
  }

  /** One listed service on one entity of the same domain. */
  async call(service: string, entity: string): Promise<void> {
    const ha = this.ha()
    if (!ha) throw new HouseError('Home Assistant is not set for widgets.', 409)
    if (!ha.actions.includes(service)) throw new HouseError(`${service} is not on STUDIO_WIDGET_HA_ACTIONS.`, 403)
    if (!ENTITY.test(entity) || entity.split('.')[0] !== service.split('.')[0]) throw new HouseError(`${service} only works on ${service.split('.')[0]}.* entities.`, 400)
    const [domain, name] = service.split('.')
    await readJson(this.fetcher, `${ha.url}/api/services/${domain}/${name}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${ha.token}` },
      body: JSON.stringify({ entity_id: entity }),
    }, 'Home Assistant')
    for (const key of [...this.cache.keys()]) if (key.startsWith('ha:')) this.cache.delete(key)
  }
}
