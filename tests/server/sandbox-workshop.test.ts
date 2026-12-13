import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanAgentSettings } from '../../packages/server/src/modules/studio/services/sandbox/agents'
import { SandboxRouter } from '../../packages/server/src/modules/studio/services/sandbox/router'
import { SandboxService } from '../../packages/server/src/modules/studio/services/sandbox/service'
import { WorkshopSandboxes, workshopConfigFromEnv, type WorkshopFetch } from '../../packages/server/src/modules/studio/services/sandbox/workshop'

/** A Workshop stand-in: its /api for one caller's workspaces, recording every call. */
function fakeWorkshop(options: { workspaces?: number; network?: boolean } = {}) {
  const calls: Array<{ method: string; path: string; auth: string; body: any }> = []
  const runs = new Map<string, any>()
  const files = new Map<string, Buffer>()
  let n = 0
  const reply = (status: number, data: unknown) => ({ status, text: async () => JSON.stringify(data), arrayBuffer: async () => new ArrayBuffer(0) })
  const fetch: WorkshopFetch = async (url, init) => {
    const u = new URL(url)
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ method: init.method, path: u.pathname + u.search, auth: init.headers.Authorization, body })
    if (init.headers.Authorization !== 'Bearer studio-key') return reply(401, { error: 'wrong key' })
    const path = u.pathname
    if (init.method === 'GET' && path === '/api/limits') return reply(200, { caller: 'hermes', limits: { workspaces: options.workspaces ?? 2 } })
    if (init.method === 'GET' && path === '/api/runs') return reply(200, { runs: [...runs.values()] })
    if (init.method === 'POST' && path === '/api/runs') {
      // Workshop's own rule: network on only if the caller's limits say network=on.
      if (body.network === true && !options.network) return reply(400, { error: 'hermes runs without network: set network: false' })
      const id = `1213-0000${n++}-abcdef`
      const run = { id, kind: body.keep ? 'workspace' : 'job', state: 'ready', spec: body, created: 1000 }
      runs.set(id, run)
      return reply(200, run)
    }
    const m = path.match(/^\/api\/runs\/([\w-]+)\/(exec|files|cancel)$/)
    if (!m || !runs.has(m[1])) return reply(404, { error: 'no such run' })
    const [, id, what] = m
    if (what === 'exec') return reply(200, { exit_code: 0, output: `ran: ${body.command}` })
    if (what === 'cancel') { runs.get(id).state = 'ended'; return reply(200, runs.get(id)) }
    const key = `${id}:${u.searchParams.get('path')}`
    if (init.method === 'PUT') { files.set(key, Buffer.from(init.body as Buffer)); return { status: 204, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) } }
    const data = files.get(key)
    if (!data) return reply(404, { error: 'no such file' })
    return { status: 200, text: async () => '', arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer }
  }
  return { fetch, calls, runs, files }
}

const config = () => ({ url: 'http://workshop:8175', key: 'studio-key' })
let homes: string[] = []
function home() { const dir = mkdtempSync(join(tmpdir(), 'sandbox-workshop-')); homes.push(dir); return dir }
afterEach(() => { for (const dir of homes) rmSync(dir, { recursive: true, force: true }); homes = [] })

function router(workshop: WorkshopSandboxes, localFull = false) {
  const vm = { available: () => false, reason: () => 'no sbx' } as any
  const docker = { available: () => !localFull, list: async () => [] } as any
  const local = new SandboxService({ home: (() => { const d = home(); return () => d })(), docker, instance: 'inst', forge: null, vm })
  if (localFull) (local as any).capacity = async () => ({ kinds: ['container'], running: 8, max: 8, free: 0, vm: '' })
  const peers = { approvedPeers: async () => [], remoteSandbox: async () => { throw new Error('no peers') } }
  const dir = home()
  return new SandboxRouter({ home: () => dir, local, peers: () => peers, workshop: () => workshop })
}

describe('Workshop as a place for sandboxes', () => {
  it('reads its URL and key from the environment, and is off without both', () => {
    expect(workshopConfigFromEnv({ STUDIO_WORKSHOP_URL: 'http://workshop:8175/', STUDIO_WORKSHOP_KEY: 'k' })).toEqual({ url: 'http://workshop:8175', key: 'k' })
    expect(workshopConfigFromEnv({ STUDIO_WORKSHOP_URL: 'http://workshop:8175' })).toBeNull()
    expect(workshopConfigFromEnv({ STUDIO_WORKSHOP_KEY: 'k' })).toBeNull()
  })

  it('makes a network-off workspace for where: "workshop" and sends later actions there', async () => {
    const fake = fakeWorkshop()
    const r = router(new WorkshopSandboxes({ config, fetch: fake.fetch, now: () => 5 }))
    const made = await r.tool('create', { where: 'workshop', distro: 'debian', network: 'none', purpose: 'try a build', session: 'chat-1', memoryGb: 2 }) as any
    expect(made.sandbox.host).toBe('Workshop')
    const create = fake.calls.find(call => call.method === 'POST' && call.path === '/api/runs')!
    expect(create.body).toMatchObject({ keep: true, network: false, gpu: 'none', image: 'debian:trixie-slim', memory_mb: 2048, session: 'studio:chat-1', title: 'try a build' })
    const id = made.sandbox.id

    const ran = await r.tool('exec', { sandbox: id, command: 'uname -a', workdir: '/work/app' }) as any
    expect(ran).toMatchObject({ exitCode: 0, host: 'Workshop' })
    expect(fake.calls.at(-1)!.body.command).toBe(`cd '/work/app' && uname -a`)

    await r.tool('write_file', { sandbox: id, path: '/work/notes.txt', content: 'hi' })
    expect(fake.calls.at(-1)!.path).toBe(`/api/runs/${id}/files?path=notes.txt`)
    const read = await r.tool('read_file', { sandbox: id, path: '/work/notes.txt' }) as any
    expect(read.content).toBe('hi')
    await expect(r.tool('write_file', { sandbox: id, path: '/etc/passwd', content: 'x' })).rejects.toThrow(/only under \/work/)

    // The chat finds its Workshop sandbox again on its next turn.
    const attached = await r.tool('attach', { session: 'chat-1' }) as any
    expect(attached.sandbox.id).toBe(id)

    await r.tool('remove', { sandbox: id })
    expect(fake.calls.at(-1)!.path).toBe(`/api/runs/${id}/cancel`)
    // Studio's key goes only to Workshop, never into a command or a file.
    expect(fake.calls.every(call => call.auth === 'Bearer studio-key')).toBe(true)
    expect(JSON.stringify(fake.calls.map(call => call.body ?? ''))).not.toContain('studio-key')
  })

  it('keeps the network off unless asked, and refuses VMs and extra sites: Workshop has no proxy', async () => {
    const fake = fakeWorkshop()
    const r = router(new WorkshopSandboxes({ config, fetch: fake.fetch }))
    // No network said: off on Workshop (Studio's own default of internet doesn't carry over).
    const made = await r.tool('create', { where: 'workshop', distro: 'debian' }) as any
    expect(fake.calls.at(-1)!.body.network).toBe(false)
    expect(made.sandbox.network).toBe('none')
    await expect(r.tool('create', { where: 'workshop', kind: 'vm' })).rejects.toThrow(/no VMs/)
    await expect(r.tool('create', { where: 'workshop', distro: 'debian', network: 'internet', allow: ['example.com'] })).rejects.toThrow(/allow needs Studio's proxy/)
    await expect(r.tool('network_log', { sandbox: made.sandbox.id })).rejects.toThrow(/no network log/)
    expect(fake.calls.filter(call => call.method === 'POST' && call.path === '/api/runs')).toHaveLength(1)
  })

  it('turns the network on only when asked, and only if Workshop\'s limits for Studio allow it', async () => {
    const closed = fakeWorkshop()
    const r1 = router(new WorkshopSandboxes({ config, fetch: closed.fetch }))
    await expect(r1.tool('create', { where: 'workshop', distro: 'debian', network: 'internet' })).rejects.toThrow(/network=on to WORKSHOP_LIMITS_HERMES/)

    const open = fakeWorkshop({ network: true })
    const r2 = router(new WorkshopSandboxes({ config, fetch: open.fetch }))
    const made = await r2.tool('create', { where: 'workshop', distro: 'debian', network: 'internet' }) as any
    expect(open.calls.at(-1)!.body.network).toBe(true)
    expect(made.sandbox.network).toBe('internet')
    // A plain create on the same Workshop stays offline.
    await r2.tool('create', { where: 'workshop', distro: 'debian' })
    expect(open.calls.at(-1)!.body.network).toBe(false)
  })

  it('says how to set it up when it is not, and auto never picks it then', async () => {
    const r = router(new WorkshopSandboxes({ config: () => null }), true)
    await expect(r.tool('create', { where: 'workshop', distro: 'debian', network: 'none' })).rejects.toThrow(/STUDIO_WORKSHOP_URL/)
    await expect(r.tool('create', { where: 'auto', distro: 'debian', network: 'none' })).rejects.toThrow(/No room/)
  })

  it('auto spills a full Studio onto Workshop only for network-off containers within its limits', async () => {
    const fake = fakeWorkshop({ workspaces: 1 })
    const r = router(new WorkshopSandboxes({ config, fetch: fake.fetch }), true)
    await expect(r.tool('create', { where: 'auto', distro: 'debian', network: 'internet' })).rejects.toThrow(/No room/)
    const made = await r.tool('create', { where: 'auto', distro: 'debian', network: 'none' }) as any
    expect(made.sandbox.host).toBe('Workshop')
    // Workshop's limit for Studio is one workspace: the next one has no room.
    await expect(r.tool('create', { where: 'auto', distro: 'debian', network: 'none' })).rejects.toThrow(/No room/)
  })

  it('copies a repo Studio cloned as a tar file, then unpacks it inside', async () => {
    const fake = fakeWorkshop()
    const ws = new WorkshopSandboxes({ config, fetch: fake.fetch, now: () => 42 })
    const made = await ws.tool('create', { distro: 'alpine', network: 'none' })
    const reply = await ws.tool('put_archive', { sandbox: made.sandbox.id, path: '/work', tar: Buffer.from('tar bytes').toString('base64') })
    expect(reply.path).toBe('/work')
    expect(fake.files.get(`${made.sandbox.id}:.studio-in-42.tar`)?.toString()).toBe('tar bytes')
    expect(fake.calls.at(-1)!.body.command).toContain(`tar -xf /work/.studio-in-42.tar -C '/work'`)
  })

  it('passes Workshop\'s refusals on in plain words', async () => {
    const ws = new WorkshopSandboxes({ config: () => ({ url: 'http://workshop:8175', key: 'wrong' }), fetch: fakeWorkshop().fetch })
    await expect(ws.tool('list', {})).rejects.toThrow(/Workshop said no: wrong key/)
    const down = new WorkshopSandboxes({ config, fetch: async () => { throw new Error('connect ECONNREFUSED') } })
    await expect(down.tool('list', {})).rejects.toThrow(/isn't answering/)
  })

  it('turns a profile\'s network off when it moves to Workshop; it can be turned on again', () => {
    const here = cleanAgentSettings({})
    expect(here.network).toBe('internet')
    const moved = cleanAgentSettings({ where: 'workshop' }, here)
    expect(moved).toMatchObject({ where: 'workshop', network: 'none' })
    expect(cleanAgentSettings({ network: 'internet' }, moved)).toMatchObject({ where: 'workshop', network: 'internet' })
    // A saved block without a network key reads as off on Workshop.
    expect(cleanAgentSettings({ where: 'workshop' }).network).toBe('none')
  })
})
