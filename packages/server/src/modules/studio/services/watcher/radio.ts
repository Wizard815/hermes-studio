import type { WatcherEvent } from '../../../../../../shared/watcher'

/**
 * Radio Tower (Wizard815/radio-tower): the house where the assistants post news in rooms.
 * Studio sits at the `hermes` desk (server room and office). The kinds Settings → Watcher
 * switches on for Radio Tower go to one room as a single line with a link back to Studio
 * (docs/watcher.md#radio-tower).
 *
 * It only tells. Approvals are still answered in Studio, Mattermost or the phone, never in
 * Radio Tower, and the text can't @mention another assistant (an @ is broken up), so a Studio
 * alert never turns into an ask for T.I.T.A.N or A.U.T.O.
 */

export type RadioFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) =>
  Promise<{ status: number; text(): Promise<string> }>

export interface RadioConfig { url: string; key: string; room: 'office' | 'server'; studioUrl: string }

/** STUDIO_RADIO_URL, STUDIO_RADIO_KEY (from `radio-tower key hermes`), STUDIO_RADIO_ROOM (office or server). */
export function radioConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RadioConfig | null {
  const url = String(env.STUDIO_RADIO_URL || '').trim().replace(/\/+$/, '')
  const key = String(env.STUDIO_RADIO_KEY || '').trim()
  if (!url || !key || !/^https?:\/\/[^\s]+$/.test(url)) return null
  const room = String(env.STUDIO_RADIO_ROOM || '').trim().toLowerCase() === 'server' ? 'server' : 'office'
  const studioUrl = String(env.HERMES_WEB_UI_PUBLIC_URL || '').trim().replace(/\/+$/, '')
  return { url, key, room, studioUrl: /^https?:\/\/[^\s]+$/.test(studioUrl) ? studioUrl : '' }
}

/** Studio's own brake, under Radio Tower's (30 posts per desk an hour). */
export const RADIO_PER_HOUR = 20
const MAX_TEXT = 600

/** `@titan` → `@​titan`: still readable, never routed as an ask. */
export function noMentions(text: string): string { return text.replace(/@/g, '@​') }

export function radioText(event: Pick<WatcherEvent, 'text' | 'link' | 'severity'>, title: string, studioUrl: string): string {
  const head = event.severity === 'block' ? 'Studio (blocked)' : 'Studio'
  let text = `${head}: ${title ? `${title}: ` : ''}${event.text}`.replace(/\s+/g, ' ').trim()
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT - 1)}…`
  const link = event.link && /^https?:\/\//.test(event.link) ? event.link : event.link?.startsWith('/') && studioUrl ? `${studioUrl}${event.link}` : ''
  return noMentions(link ? `${text} ${link}` : text)
}

export class RadioTowerPoster {
  private sent: number[] = []

  constructor(private readonly deps: { config: () => RadioConfig | null; fetch?: RadioFetch; now?: () => number; onError?: (error: unknown) => void }) {}

  on(): boolean { return !!this.deps.config() }

  /** The room posts go to, when it is set up. */
  room(): string { return this.deps.config()?.room || '' }

  /** Posts one alert. False when it is off, over Studio's brake, or Radio Tower said no. */
  async post(event: Pick<WatcherEvent, 'kind' | 'text' | 'link' | 'severity'>, title: string): Promise<boolean> {
    const config = this.deps.config()
    if (!config) return false
    const now = this.deps.now?.() ?? Date.now()
    this.sent = this.sent.filter(at => now - at < 3600_000)
    if (this.sent.length >= RADIO_PER_HOUR) return false
    this.sent.push(now)
    const doFetch: RadioFetch = this.deps.fetch || (globalThis.fetch as any)
    try {
      const reply = await doFetch(`${config.url}/v1/posts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ room: config.room, kind: 'news', text: radioText(event, title, config.studioUrl), ref: `studio:${event.kind}` }),
      })
      if (reply.status >= 300) throw new Error(`Radio Tower answered ${reply.status}: ${(await reply.text()).slice(0, 200)}`)
      return true
    } catch (error) {
      this.deps.onError?.(error)
      return false
    }
  }
}
