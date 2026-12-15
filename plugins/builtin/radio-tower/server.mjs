/**
 * Radio Tower alerts (docs/homelab-plugins.md#radio-tower-alerts). Radio Tower
 * (Wizard815/radio-tower) is the house where the assistants post news in rooms; Studio sits
 * at the `hermes` desk. Every 30 s this reads the Watcher's feed (only kinds Settings ->
 * Watcher keeps as alerts are in it) and posts the kinds picked here as one line each.
 *
 * It only tells. Approvals are still answered in Studio, and an @ is broken up so a Studio
 * alert never turns into an ask for another assistant.
 */

export const DEFAULT_KINDS = ['run_limit', 'loop', 'cleanroom_leak', 'work_approval', 'work_blocked', 'plugin_failed']
/** Studio's own brake, under Radio Tower's (30 posts per desk an hour). */
export const RADIO_PER_HOUR = 20
export const POLL_MS = 30_000
const MAX_TEXT = 600
const PAGE = 100

const httpUrl = value => /^https?:\/\/[^\s]+$/.test(value)

/** STUDIO_RADIO_URL, STUDIO_RADIO_KEY (from `radio-tower key hermes`), STUDIO_RADIO_ROOM, HERMES_WEB_UI_PUBLIC_URL; config.room wins over the env room. */
export function radioConfig(env = process.env, config = {}) {
  const url = String(env.STUDIO_RADIO_URL || '').trim().replace(/\/+$/, '')
  const key = String(env.STUDIO_RADIO_KEY || '').trim()
  if (!url || !key || !httpUrl(url)) return null
  const picked = String(config.room || env.STUDIO_RADIO_ROOM || '').trim().toLowerCase()
  const studioUrl = String(env.HERMES_WEB_UI_PUBLIC_URL || '').trim().replace(/\/+$/, '')
  const kinds = Array.isArray(config.kinds) ? config.kinds.map(String) : DEFAULT_KINDS
  return { url, key, room: picked === 'server' ? 'server' : 'office', studioUrl: httpUrl(studioUrl) ? studioUrl : '', kinds }
}

/** `@titan` -> `@<zero width space>titan`: still readable, never routed as an ask. */
export function noMentions(text) { return String(text).replace(/@/g, '@​') }

export function radioText(event, studioUrl) {
  const head = event.severity === 'block' ? 'Studio (blocked)' : 'Studio'
  const where = event.folder ? `${event.folder}: ` : event.sessionId ? `Chat ${String(event.sessionId).slice(0, 8)}: ` : ''
  let text = `${head}: ${where}${event.text || ''}`.replace(/\s+/g, ' ').trim()
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT - 1)}…`
  const link = event.link && /^https?:\/\//.test(event.link) ? event.link : event.link?.startsWith('/') && studioUrl ? `${studioUrl}${event.link}` : ''
  return noMentions(link ? `${text} ${link}` : text)
}

/**
 * One poll. `last` is the newest Watcher id already handled; the first poll only notes it,
 * so turning the plugin on never floods the room with old alerts.
 */
export async function pollOnce({ request, state, config, fetch: doFetch = globalThis.fetch, now = Date.now, log }) {
  if (!config) return { posted: 0, off: true }
  const feed = await request('/api/studio/watcher/events', { query: { limit: String(PAGE) } })
  const events = Array.isArray(feed?.events) ? feed.events : []
  const newest = events.reduce((max, event) => Math.max(max, Number(event.id) || 0), 0)
  const stored = await state.get('last')
  if (stored === undefined || stored === null) { await state.set('last', newest); return { posted: 0, started: newest } }
  const last = Number(stored) || 0
  if (newest <= last) return { posted: 0 }
  const fresh = events.filter(event => Number(event.id) > last && config.kinds.includes(event.kind)).sort((a, b) => a.id - b.id)
  let sent = (await state.get('sent') || []).filter(at => now() - at < 3600_000)
  let posted = 0
  for (const event of fresh) {
    if (sent.length >= RADIO_PER_HOUR) { log?.warn('Radio Tower brake: 20 posts this hour, skipping the rest'); break }
    sent.push(now())
    try {
      const reply = await doFetch(`${config.url}/v1/posts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ room: config.room, kind: 'news', text: radioText(event, config.studioUrl), ref: `studio:${event.kind}` }),
      })
      if (reply.status >= 300) throw new Error(`Radio Tower answered ${reply.status}: ${String(await reply.text()).slice(0, 200)}`)
      posted++
    } catch (error) {
      log?.warn('Radio Tower post failed', { error: String(error?.message || error) })
    }
  }
  await state.set('sent', sent)
  await state.set('last', newest)
  return { posted }
}

export function apply(ctx, deps = {}) {
  const env = deps.env || process.env
  ctx.extensions.actions.register({
    name: 'poll',
    description: 'Post new Watcher alerts to Radio Tower.',
    inputSchema: { type: 'object', additionalProperties: false },
    execute: (_input, run) => pollOnce({
      request: (path, options) => run.host.request(path, options),
      state: run.state.plugin,
      config: radioConfig(env, run.config || ctx.config),
      fetch: deps.fetch,
      now: deps.now,
      log: ctx.log,
    }),
  })
  if (radioConfig(env, ctx.config)) ctx.scheduler.every('poll', POLL_MS, 'poll')
  else ctx.log.info('Radio Tower alerts are off: set STUDIO_RADIO_URL and STUDIO_RADIO_KEY')
}
