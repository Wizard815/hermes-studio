/**
 * Radio Tower alerts (docs/homelab-plugins.md#radio-tower-alerts). Radio Tower
 * (Wizard815/radio-tower) is the house where the assistants post news in rooms; Studio sits
 * at the `hermes` desk. Studio hands every Watcher event to plugins as `watcher.alert` the
 * moment it happens (also kinds Settings -> Watcher doesn't keep for the bell); this posts
 * the kinds picked here as one line each.
 *
 * It only tells. Approvals are still answered in Studio, and an @ is broken up so a Studio
 * alert never turns into an ask for another assistant.
 */

export const DEFAULT_KINDS = ['run_limit', 'loop', 'cleanroom_leak', 'work_approval', 'work_blocked', 'plugin_failed']
/** Studio's own brake, under Radio Tower's (30 posts per desk an hour). */
export const RADIO_PER_HOUR = 20
const MAX_TEXT = 600
/** Studio delivers an event once per super admin; the id keeps it to one post. */
const SEEN_MAX = 500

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
 * One Watcher event. `seen` drops the copies Studio delivers to each super admin; the
 * hour brake (`sent`) lives in plugin state so a restart doesn't reset it.
 */
export async function postAlert({ alert, eventId, seen, state, config, fetch: doFetch = globalThis.fetch, now = Date.now, log }) {
  if (!config) return { posted: 0, off: true }
  if (!alert || typeof alert !== 'object' || !config.kinds.includes(String(alert.kind))) return { posted: 0 }
  const key = String(eventId || `${alert.kind}|${alert.time}|${alert.text}`)
  if (seen.has(key)) return { posted: 0, repeat: true }
  seen.add(key)
  if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value)
  const sent = (await state.get('sent') || []).filter(at => now() - at < 3600_000)
  if (sent.length >= RADIO_PER_HOUR) { log?.warn('Radio Tower brake: 20 posts this hour, skipping'); return { posted: 0, braked: true } }
  sent.push(now())
  await state.set('sent', sent)
  try {
    const reply = await doFetch(`${config.url}/v1/posts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: config.room, kind: 'news', text: radioText(alert, config.studioUrl), ref: `studio:${alert.kind}` }),
    })
    if (reply.status >= 300) throw new Error(`Radio Tower answered ${reply.status}: ${String(await reply.text()).slice(0, 200)}`)
    return { posted: 1 }
  } catch (error) {
    log?.warn('Radio Tower post failed', { error: String(error?.message || error) })
    return { posted: 0, failed: true }
  }
}

export function apply(ctx, deps = {}) {
  const env = deps.env || process.env
  if (!radioConfig(env, ctx.config)) { ctx.log.info('Radio Tower alerts are off: set STUDIO_RADIO_URL and STUDIO_RADIO_KEY'); return }
  const seen = new Set()
  ctx.events.on('watcher.alert', (event, run) => postAlert({
    alert: event?.data?.alert,
    eventId: event?.id,
    seen,
    state: run.state.plugin,
    config: radioConfig(env, run.config || ctx.config),
    fetch: deps.fetch,
    now: deps.now,
    log: ctx.log,
  }))
}
