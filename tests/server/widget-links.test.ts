import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanAction, cleanApp, cleanUrl, sanitizeCustom } from '../../packages/shared/widget-layout'
import { widgetMakerPrompt } from '../../packages/shared/widgets'
import { House, HOUSE_APPS, linksFromEnv } from '../../packages/server/src/modules/studio/services/widgets/house'
import { WidgetsFile } from '../../packages/server/src/modules/studio/services/widgets/store'
import { WidgetsService } from '../../packages/server/src/modules/studio/services/widgets/service'
import { localTime, type WidgetAllGlance } from '../../packages/server/src/modules/studio/services/widgets/allglance'

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

const LINKS = JSON.stringify([
  { name: 'faith', url: 'https://faith.house.example' },
  { name: 'plex', url: 'https://plex.house.example/web', about: 'Plex, movies and shows' },
  { name: 'bad', url: 'javascript:alert(1)' },
  { name: 'Evil Name', url: 'https://x.example' },
  { name: 'nothing' },
])

async function service(env: NodeJS.ProcessEnv) {
  const dir = await mkdtemp(join(tmpdir(), 'widget-links-'))
  dirs.push(dir)
  const now = localTime('2026-12-22', '09:30')
  const glance: WidgetAllGlance = { configured: async () => true, day: async () => [], list: async () => [], add: async () => {}, setDone: async () => {} }
  const house = new House(env, (async () => new Response('{}')) as unknown as typeof fetch, () => now)
  return new WidgetsService({ file: new WidgetsFile(join(dir, 'widgets.json'), () => now), allglance: glance, approvals: () => [], house, env, now: () => now })
}

describe('widget links to apps and websites', () => {
  it('keeps only a listed link name and a plain page path', () => {
    const names = { counters: new Set<string>(), lists: new Set<string>() }
    expect(cleanAction({ do: 'link', link: 'plex', path: '/web/index.html' }, names)).toEqual({ do: 'link', link: 'plex', path: '/web/index.html' })
    expect(cleanAction({ do: 'link', link: 'faith', path: '//evil.example' }, names)).toEqual({ do: 'link', link: 'faith' })
    expect(cleanAction({ do: 'link', url: 'https://evil.example' }, names)).toBeUndefined()
    expect(cleanAction({ do: 'link', link: 'Not A Name' }, names)).toBeUndefined()
    expect(cleanUrl('https://user:pw@site.example/')).toBe('')
    expect(cleanUrl('intent://x#Intent;end')).toBe('')
    expect(cleanApp('family.faith.app')).toBe('family.faith.app')
    expect(cleanApp('../x')).toBe('')
  })

  it('reads the link list: house apps by default, websites added by name, bad entries skipped', () => {
    expect(linksFromEnv({}).map(l => l.name)).toEqual(HOUSE_APPS.map(l => l.name))
    const links = linksFromEnv({ STUDIO_WIDGET_LINKS: LINKS })
    expect(links.find(l => l.name === 'faith')).toMatchObject({ url: 'https://faith.house.example/', app: 'family.faith.app' })
    expect(links.find(l => l.name === 'plex')).toMatchObject({ url: 'https://plex.house.example/web', app: '' })
    expect(links.map(l => l.name)).not.toContain('bad')
    expect(links.map(l => l.name)).not.toContain('nothing')
    expect(linksFromEnv({ STUDIO_WIDGET_LINKS: JSON.stringify([{ name: 'dash', app: '' }]) }).map(l => l.name)).not.toContain('dash')
    expect(linksFromEnv({ STUDIO_WIDGET_LINKS: 'not json' }).length).toBe(HOUSE_APPS.length)
  })

  it('sends the phone the website and app of a listed link, and nothing for one taken off the list', async () => {
    const env: NodeJS.ProcessEnv = { STUDIO_WIDGET_LINKS: LINKS }
    const svc = await service(env)
    const w = svc.create(1, { kind: 'custom', title: 'Go', custom: { layout: { type: 'row', children: [
      { type: 'button', text: 'FAITH', action: { do: 'link', link: 'faith', path: '/board' } },
      { type: 'button', text: 'Plex', action: { do: 'link', link: 'plex' } },
      { type: 'button', text: 'Gone', action: { do: 'link', link: 'gone' } },
    ] } } })
    const shown = await svc.renderOne(1, w.id)
    const kids = (shown.view as any).root.children
    expect(kids[0]).toMatchObject({ tap: true, link: 'https://faith.house.example/board', app: 'family.faith.app' })
    expect(kids[1]).toMatchObject({ tap: true, link: 'https://plex.house.example/web' })
    expect(kids[1].app).toBeUndefined()
    expect(kids[2]).toMatchObject({ tap: false })
    expect(kids[2].link).toBeUndefined()
    expect(shown.error).toContain('gone is not on the link list')
    // A tap on a link changes nothing in Studio: the phone opens it.
    await expect(svc.act(1, w.id, 'tap', { node: '0.0' })).resolves.toBeTruthy()
  })

  it('tells the model the links by name, never their addresses', () => {
    const prompt = widgetMakerPrompt('a button to open plex', undefined, { links: linksFromEnv({ STUDIO_WIDGET_LINKS: LINKS }).map(l => ({ name: l.name, about: l.about })) })
    expect(prompt).toContain('plex (Plex, movies and shows)')
    expect(prompt).toContain('faith (')
    expect(prompt).not.toContain('house.example')
    expect(widgetMakerPrompt('x', undefined, {})).toContain('do not use the link action')
    expect(sanitizeCustom({ layout: { type: 'button', text: 'Go', action: { do: 'link', link: 'plex' } } })!.layout.action).toEqual({ do: 'link', link: 'plex' })
  })
})
