import { mkdtempSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_WATCHER_SETTINGS, sanitizeWatcherSettings } from '../../packages/shared/watcher'
import { closeWatcher, configureWatcher } from '../../packages/server/src/modules/studio/services/watcher'
import { WatcherConfigFile } from '../../packages/server/src/modules/studio/services/watcher/config'
import { WatcherStore } from '../../packages/server/src/modules/studio/services/watcher/store'
import { RADIO_PER_HOUR, RadioTowerPoster, radioConfigFromEnv, radioText, type RadioFetch } from '../../packages/server/src/modules/studio/services/watcher/radio'

function fakeTower() {
  const posts: Array<{ url: string; auth: string; body: any }> = []
  const fetch: RadioFetch = async (url, init) => {
    posts.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) })
    return { status: 201, text: async () => '{}' }
  }
  return { posts, fetch }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const cfg = { url: 'http://radio-tower:8170', key: 'desk-key', room: 'office' as const, studioUrl: 'https://studio.example' }

afterEach(() => closeWatcher())

describe('Studio alerts to Radio Tower', () => {
  it('reads its settings from the environment, office by default', () => {
    expect(radioConfigFromEnv({ STUDIO_RADIO_URL: 'http://radio-tower:8170/', STUDIO_RADIO_KEY: 'k' })).toEqual({ url: 'http://radio-tower:8170', key: 'k', room: 'office', studioUrl: '' })
    expect(radioConfigFromEnv({ STUDIO_RADIO_URL: 'http://radio-tower:8170', STUDIO_RADIO_KEY: 'k', STUDIO_RADIO_ROOM: 'server' })?.room).toBe('server')
    expect(radioConfigFromEnv({ STUDIO_RADIO_URL: 'http://radio-tower:8170', STUDIO_RADIO_KEY: 'k', STUDIO_RADIO_ROOM: 'kitchen' })?.room).toBe('office')
    expect(radioConfigFromEnv({ STUDIO_RADIO_URL: 'http://radio-tower:8170' })).toBeNull()
  })

  it('never @mentions another assistant, and links back to Studio', () => {
    const text = radioText({ text: 'ask @titan and @auto to restart plex', link: '/hermes/session/abc', severity: 'block' }, 'Fix Plex', 'https://studio.example')
    expect(text).not.toMatch(/@(titan|auto)\b/)
    expect(text).toContain('Studio (blocked): Fix Plex: ask @​titan')
    expect(text.endsWith('https://studio.example/hermes/session/abc')).toBe(true)
  })

  it('posts the switched-on kinds as news in the office with the desk key', async () => {
    const tower = fakeTower()
    const radio = new RadioTowerPoster({ config: () => cfg, fetch: tower.fetch })
    const service = configureWatcher({
      store: new WatcherStore(new DatabaseSync(':memory:')),
      config: new WatcherConfigFile(() => join(mkdtempSync(join(tmpdir(), 'watcher-radio-')), 'watcher.json')),
      sessionInfo: id => ({ title: `Chat ${id}` }),
      radio,
    })
    service.record({ kind: 'run_limit', severity: 'block', text: 'Stopped at $2', sessionId: 's1' })
    service.record({ kind: 'approval_asked', severity: 'warn', text: 'rm -rf build', sessionId: 's1' })
    await tick()
    expect(tower.posts).toHaveLength(1)
    expect(tower.posts[0]).toMatchObject({ url: 'http://radio-tower:8170/v1/posts', auth: 'Bearer desk-key', body: { room: 'office', kind: 'news', ref: 'studio:run_limit' } })
    expect(tower.posts[0].body.text).toContain('Chat s1: Stopped at $2')

    // Switching a kind on in Settings sends it too.
    service.saveSettings({ kinds: { approval_asked: { radio: true } } })
    service.record({ kind: 'approval_asked', severity: 'warn', text: 'npm publish', sessionId: 's2' })
    await tick()
    expect(tower.posts).toHaveLength(2)
  })

  it('sends nothing when Radio Tower is not set up, even for kinds that are on', async () => {
    const tower = fakeTower()
    const service = configureWatcher({
      store: new WatcherStore(new DatabaseSync(':memory:')),
      config: new WatcherConfigFile(() => join(mkdtempSync(join(tmpdir(), 'watcher-radio-')), 'watcher.json')),
      radio: new RadioTowerPoster({ config: () => null, fetch: tower.fetch }),
    })
    // Bell and Mattermost off, Radio Tower on but not set up: nothing is kept or sent.
    service.saveSettings({ kinds: { connection: { alert: false, mattermost: false, radio: true } } })
    expect(service.record({ kind: 'connection', severity: 'warn', text: 'x' })).toBeNull()
    await tick()
    expect(tower.posts).toHaveLength(0)
  })

  it('keeps under its own hourly brake', async () => {
    const tower = fakeTower()
    let clock = 0
    const radio = new RadioTowerPoster({ config: () => cfg, fetch: tower.fetch, now: () => clock })
    for (let i = 0; i < RADIO_PER_HOUR + 5; i++) await radio.post({ kind: 'loop', text: `loop ${i}`, link: '', severity: 'block' }, '')
    expect(tower.posts).toHaveLength(RADIO_PER_HOUR)
    clock = 3600_001
    expect(await radio.post({ kind: 'loop', text: 'later', link: '', severity: 'block' }, '')).toBe(true)
  })

  it('old settings files get the Radio Tower defaults', () => {
    const old = sanitizeWatcherSettings({ kinds: { run_limit: { alert: true, mattermost: false } } }, { ...DEFAULT_WATCHER_SETTINGS, kinds: Object.fromEntries(Object.entries(DEFAULT_WATCHER_SETTINGS.kinds).map(([k, v]) => [k, { alert: v.alert, mattermost: v.mattermost }])) as any })
    expect(old.kinds.run_limit.radio).toBe(true)
    expect(old.kinds.approval_asked.radio).toBe(false)
  })
})
