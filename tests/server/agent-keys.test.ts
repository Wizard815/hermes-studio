import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentKeys, KeyError, hostAllowed, scrubKeys } from '../../packages/server/src/modules/studio/services/agent-keys/service'

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.ha-long-lived-test-token'

function setup(fetchImpl?: typeof fetch) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-keys-'))
  const calls: Array<{ url: string; init: RequestInit }> = []
  const keys = new AgentKeys({
    dir, secret: '',
    fetch: fetchImpl ?? (async (url: any, init: any) => {
      calls.push({ url: String(url), init })
      const auth = String(init.headers.Authorization || '')
      return new Response(JSON.stringify({ echoed: auth, ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch,
  })
  return { dir, keys, calls }
}

const yes = async () => true
const no = async () => false

describe('agent keys: the vault', () => {
  it('keeps values sealed at rest and never lists them', () => {
    const { dir, keys } = setup()
    const key = keys.put('1', { name: 'ha-token', value: TOKEN, note: 'Home Assistant', hosts: 'ha.local:8123', allow: 'ask' })
    expect(key.name).toBe('HA_TOKEN')
    expect(JSON.stringify(key)).not.toContain(TOKEN)
    const raw = readFileSync(join(dir, 'keys.json'), 'utf8')
    expect(raw).not.toContain(TOKEN)
    expect(statSync(join(dir, 'keys.json')).mode & 0o777).toBe(0o600)
    expect(statSync(join(dir, '.secret')).mode & 0o777).toBe(0o600)
    expect(JSON.stringify(keys.list('1'))).not.toContain(TOKEN)
    expect(keys.list('2').keys).toEqual([])
    expect(keys.value('1', 'HA_TOKEN').value).toBe(TOKEN)
    expect(() => keys.value('2', 'HA_TOKEN')).toThrow(KeyError)
  })

  it('refuses names that would change how a shell works', () => {
    const { keys } = setup()
    for (const name of ['PATH', 'LD_PRELOAD', 'x', 'STUDIO_TOKEN']) expect(() => keys.put('1', { name, value: 'abcdefgh' })).toThrow(/name/)
  })

  it('an agent request waits for the person, and filling it lets the asking chat use the key', async () => {
    const { keys } = setup()
    const asked = keys.toolAsk('1', { name: 'HA_TOKEN', why: 'edit dashboards', where: 'HA profile', from: 'chat:s1', sessionId: 's1' })
    expect(asked.saved).toBe(false)
    expect(keys.list('1').requests.map(item => item.name)).toEqual(['HA_TOKEN'])
    keys.fill('1', asked.request!, { value: TOKEN, hosts: ['ha.local'] })
    expect(keys.list('1').requests).toEqual([])
    expect(keys.toolList('1', 's1').keys[0]).toMatchObject({ name: 'HA_TOKEN', ready: true, note: 'edit dashboards · HA profile' })
    expect(keys.toolList('1', 's2').keys[0].ready).toBe(false)
  })
})

describe('agent keys: fetch', () => {
  it('adds the key, only on its hosts, and masks it in the answer', async () => {
    const { keys, calls } = setup()
    keys.put('1', { name: 'HA_TOKEN', value: TOKEN, hosts: 'ha.local:8123', allow: 'always' })
    const out = await keys.toolFetch('1', 's1', { name: 'HA_TOKEN', url: 'http://ha.local:8123/api/states' }, no)
    expect(calls[0].init.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` })
    expect(calls[0].init.redirect).toBe('manual')
    expect(out.body).not.toContain(TOKEN)
    expect(out.body).toContain('[key HA_TOKEN]')
    await expect(keys.toolFetch('1', 's1', { name: 'HA_TOKEN', url: 'http://evil.example/steal' }, yes)).rejects.toMatchObject({ code: 'host' })
    await expect(keys.toolFetch('1', 's1', { name: 'HA_TOKEN', url: 'http://ha.local:9999/' }, yes)).rejects.toMatchObject({ code: 'host' })
    expect(calls).toHaveLength(1)
  })

  it('a key set to ask needs a Yes once per chat; no means no call', async () => {
    const { keys, calls } = setup()
    keys.put('1', { name: 'HA_TOKEN', value: TOKEN, hosts: 'ha.local', allow: 'ask' })
    await expect(keys.toolFetch('1', 's1', { name: 'HA_TOKEN', url: 'http://ha.local/api' }, no)).rejects.toMatchObject({ code: 'declined' })
    expect(calls).toHaveLength(0)
    let asked = 0
    const once = async () => { asked++; return true }
    await keys.toolFetch('1', 's1', { name: 'HA_TOKEN', url: 'http://ha.local/api' }, once)
    await keys.toolFetch('1', 's1', { name: 'HA_TOKEN', url: 'http://ha.local/api' }, once)
    expect(asked).toBe(1)
    expect(keys.list('1').grants.map(g => g.session_id)).toEqual(['s1'])
    const id = keys.list('1').keys[0].id
    keys.revoke('1', id, 's1')
    await expect(keys.toolFetch('1', 's1', { name: 'HA_TOKEN', url: 'http://ha.local/api' }, no)).rejects.toMatchObject({ code: 'declined' })
  })

  it('never and no hosts are refused before anything is sent', async () => {
    const { keys, calls } = setup()
    keys.put('1', { name: 'GH_TOKEN', value: 'ghp_abcdefghijk', hosts: 'api.github.com', allow: 'never' })
    keys.put('1', { name: 'NEW_TOKEN', value: 'abcdefghijk', allow: 'always' })
    await expect(keys.toolFetch('1', 's1', { name: 'GH_TOKEN', url: 'https://api.github.com/user' }, yes)).rejects.toThrow(/never/)
    await expect(keys.toolFetch('1', 's1', { name: 'NEW_TOKEN', url: 'https://api.github.com/user' }, yes)).rejects.toMatchObject({ code: 'no_hosts' })
    expect(calls).toHaveLength(0)
  })

  it('header, query and basic placement; base64 and URL forms are masked too', async () => {
    const { keys, calls } = setup(async (url: any, init: any) => {
      calls.push({ url: String(url), init })
      return new Response(`${String(url)} ${init.headers.Authorization || ''} ${init.headers['X-Api-Key'] || ''}`, { status: 302, headers: { location: String(url) } })
    })
    keys.put('1', { name: 'Q_KEY', value: 'query secret/value', hosts: 'api.local', inject: 'query:api_key', allow: 'always' })
    keys.put('1', { name: 'H_KEY', value: 'header-secret-value', hosts: 'api.local', inject: 'header:X-Api-Key', allow: 'always' })
    keys.put('1', { name: 'B_KEY', value: 'user:basic-password', hosts: 'api.local', inject: 'basic', allow: 'always' })
    for (const name of ['Q_KEY', 'H_KEY', 'B_KEY']) {
      const out = await keys.toolFetch('1', 's1', { name, url: 'https://api.local/x' }, no)
      expect(out.status).toBe(302)
      expect(`${out.body} ${out.location}`).not.toMatch(/secret|basic-password|dXNlcjpiYXNpYy1wYXNzd29yZA/)
      expect(out.body).toContain(`[key ${name}]`)
    }
  })

  it('host rules', () => {
    expect(hostAllowed(new URL('https://ha.example.com/x'), ['ha.example.com'])).toBe(true)
    expect(hostAllowed(new URL('https://ha.example.com.evil.net/x'), ['ha.example.com'])).toBe(false)
    expect(hostAllowed(new URL('https://a.example.com/'), ['*.example.com'])).toBe(true)
    expect(hostAllowed(new URL('https://example.com/'), ['*.example.com'])).toBe(false)
    expect(hostAllowed(new URL('http://192.168.20.8:8123/'), ['192.168.20.8:8123'])).toBe(true)
    expect(hostAllowed(new URL('http://192.168.20.8/'), ['192.168.20.8:8123'])).toBe(false)
    expect(scrubKeys('a tokenvalue b', { T: 'tokenvalue' })).toBe('a [key T] b')
  })
})
