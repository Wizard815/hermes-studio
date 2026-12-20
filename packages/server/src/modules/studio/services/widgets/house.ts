/**
 * House data for custom widget layouts (docs/widgets.md, "House feeds" and
 * "Home Assistant"). Only what Wizard lists in env vars: a layout can name a
 * feed or an entity, never an address. Reads are short, capped and cached for
 * a minute; Home Assistant actions are only the services on the list.
 */

export interface HouseFeed { name: string; url: string; token: string }

const NAME = /^[a-z][a-z0-9_]{0,23}$/
const ENTITY = /^[a-z_]{1,32}\.[a-z0-9_]{1,64}$/
const MAX_BYTES = 512 * 1024
const CACHE_MS = 60_000

export class HouseError extends Error {
  constructor(message: string, readonly status = 502) { super(message) }
}

/**
 * `STUDIO_WIDGET_FEEDS`: a JSON list of `{"name","url","token_env"}`. Bad
 * entries are skipped; a token is read from the env var it names.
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
    out.push({ name, url, token: /^[A-Z][A-Z0-9_]{0,63}$/.test(tokenEnv) ? String(env[tokenEnv] || '') : '' })
  }
  return out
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

  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  feedNames(): string[] { return feedsFromEnv(this.env).map(f => f.name) }
  ha(): HaConfig | null { return haFromEnv(this.env) }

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
    return this.cached(`feed:${name}`, () => readJson(this.fetcher, feed.url, {
      headers: { Accept: 'application/json', ...(feed.token ? { Authorization: `Bearer ${feed.token}` } : {}) },
    }, `Feed ${name}`))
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
