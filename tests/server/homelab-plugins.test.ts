import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginManager } from '../../packages/server/src/modules/studio/services/plugins/manager'
import { reconcileBuiltinPlugins } from '../../packages/server/src/modules/studio/services/plugins/builtin'
import { builtinPluginDirectory, builtinPluginIds } from '../../packages/server/src/modules/studio/services/plugins/builtin-directory'
import { readManifest } from '../../packages/server/src/modules/studio/services/plugins/installer'
// Plain .mjs modules: the plugins ship without a build step.
import * as directory from '../../plugins/builtin/mcp-directory/directory.mjs'
import * as directoryServer from '../../plugins/builtin/mcp-directory/server.mjs'
import * as directoryClient from '../../plugins/builtin/mcp-directory/client.mjs'
import * as monitor from '../../plugins/builtin/system-monitor/monitor.mjs'
import * as systemServer from '../../plugins/builtin/system-monitor/server.mjs'
import * as systemClient from '../../plugins/builtin/system-monitor/client.mjs'
import * as radio from '../../plugins/builtin/radio-tower/server.mjs'

const HOMELAB = ['mcp-directory', 'radio-tower', 'system-monitor']
const who = { userId: 1, profile: 'work' }
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
async function temp(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** A plugin context that records what apply registers. */
function fakeContext(extra: Record<string, any> = {}) {
  const rpc = new Map<string, any>(), tools = new Map<string, any>(), actions = new Map<string, any>(), timers: any[] = []
  const ctx = {
    paths: { dataDir: extra.dataDir || '/nonexistent' },
    config: extra.config || {},
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    extensions: {
      rpc: { register: (name: string, fn: any) => rpc.set(name, fn) },
      tools: { register: (tool: any) => tools.set(tool.name, tool) },
      actions: { register: (action: any) => actions.set(action.name, action) },
    },
    scheduler: { every: (...args: any[]) => { timers.push(args); return () => undefined } },
  }
  return { ctx, rpc, tools, actions, timers }
}

describe('TestHomelabPlugins_builtin', () => {
  it('ships the homelab plugins as built-ins with valid manifests whose versions match package.json', async () => {
    expect(builtinPluginIds()).toEqual(HOMELAB)
    for (const id of HOMELAB) {
      const dir = builtinPluginDirectory(id)
      const manifest = await readManifest(dir, { validateEntries: true })
      expect(manifest.id).toBe(id)
      expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version).toBe(manifest.version)
    }
  })

  it('installs and turns them on at startup, and they load', async () => {
    const home = await temp('studio-homelab-')
    const manager = new PluginManager(home, { authorize() {}, api: async () => null, emit() {}, log() {} })
    cleanup.push(() => manager.close())
    await reconcileBuiltinPlugins(manager, who)
    const plugins = manager.snapshot().plugins
    expect(plugins.map((plugin: any) => [plugin.manifest.id, plugin.enabled])).toEqual(HOMELAB.map(id => [id, true]))
    for (const id of HOMELAB) expect(manager.runtime(who, id)).toBeTruthy()
  })
})

const SAMPLE = readFileSync(resolve(__dirname, '../fixtures/awesome-mcp-sample.md'), 'utf8')

describe('TestMcpDirectory_plugin', () => {
  const entries = directory.parseMcpDirectory(SAMPLE)

  it('reads only Server Implementations, with category, marks and description', () => {
    expect(entries.map((entry: any) => entry.name)).toEqual(['tevonsb/homeassistant-mcp', 'zerostack-rf/zerostack-mcp', '77777R7/Octocrawl', 'x/setup-only', 'x/piped'])
    expect(entries[0]).toMatchObject({ category: 'Home Automation', languages: ['TypeScript'], scopes: ['local'], official: false, description: 'Access Home Assistant data and control devices such as lights.' })
    expect(entries[1]).toMatchObject({ official: true, languages: ['Python'], scopes: ['local', 'embedded'], os: ['macOS', 'Windows', 'Linux'] })
  })

  it('turns a plain npx line into a stdio config, and leaves setup steps and shell pipes as hints', () => {
    expect(entries[2]).toMatchObject({ install: 'npx -y @octocrawl/mcp', config: { command: 'npx', args: ['-y', '@octocrawl/mcp'] } })
    expect(entries[3].config).toBeUndefined()
    expect(entries[4].config).toBeUndefined()
    expect(directory.configFromInstall('docker run x')).toBeUndefined()
  })

  it('searches by words, category, scope, official and ready-to-add', () => {
    expect(directory.searchMcpDirectory(entries, { q: 'home assistant' }).entries.map((entry: any) => entry.name)).toEqual(['tevonsb/homeassistant-mcp'])
    expect(directory.searchMcpDirectory(entries, { category: 'Browser Automation', scope: 'local' }).total).toBe(2)
    expect(directory.searchMcpDirectory(entries, { ready: true }).entries.map((entry: any) => entry.name)).toEqual(['77777R7/Octocrawl'])
    expect(directory.mcpDirectoryCategories(entries)).toEqual([{ name: 'Home Automation', count: 2 }, { name: 'Browser Automation', count: 3 }])
  })

  it('pins every recommended server', () => {
    expect(directory.MCP_RECOMMENDED.map((entry: any) => entry.name)).toEqual(['tokensave', 'markitdown', 'repomix'])
    for (const entry of directory.MCP_RECOMMENDED.filter((entry: any) => entry.config.command !== 'tokensave')) {
      expect(entry.config.args.join(' '), entry.name).toMatch(/[@=]\d+\.\d+/)
    }
  })

  it('downloads once a day into its data folder and falls back to the cached copy when GitHub is down', async () => {
    const dataDir = await temp('mcp-dir-')
    let now = Date.now()
    const fetcher = vi.fn(async () => SAMPLE)
    expect((await directoryServer.createDirectory({ dataDir, fetcher, now: () => now })()).entries).toHaveLength(5)
    await directoryServer.createDirectory({ dataDir, fetcher, now: () => now })()
    expect(fetcher).toHaveBeenCalledTimes(1)
    now += 25 * 3600 * 1000
    const down = vi.fn(async () => { throw new Error('offline') })
    const stale = await directoryServer.createDirectory({ dataDir, fetcher: down, now: () => now, log: { warn() {} } })()
    expect(down).toHaveBeenCalledTimes(1)
    expect(stale.entries).toHaveLength(5)
  })

  it('says what failed when there is no cache yet', async () => {
    const load = directoryServer.createDirectory({ dataDir: await temp('mcp-dir-'), fetcher: async () => { throw new Error('offline') } })
    await expect(load()).rejects.toThrow(/Could not download the MCP list from GitHub: offline/)
  })

  it('adds only plain npx/uvx/tokensave configs, through Studio\'s own route as the caller', async () => {
    expect(() => directoryServer.cleanAddInput({ name: 'Bad Name', config: { command: 'npx', args: [] } })).toThrow(/lowercase/)
    expect(() => directoryServer.cleanAddInput({ name: 'x', config: { command: 'bash', args: ['-c', 'id'] } })).toThrow(/no ready config/)
    expect(() => directoryServer.cleanAddInput({ name: 'x', config: { command: 'npx', args: ['a; rm -rf /'] } })).toThrow(/no ready config/)
    const { ctx, rpc, tools } = fakeContext()
    directoryServer.apply(ctx)
    const request = vi.fn(async () => ({ ok: true }))
    await expect(rpc.get('add')({ name: 'octo', config: { command: 'npx', args: ['-y', '@octocrawl/mcp'] }, extra: 'dropped' }, { host: { request } })).resolves.toEqual({ ok: true, name: 'octo' })
    expect(request).toHaveBeenCalledWith('/api/hermes/mcp/servers', { method: 'POST', body: { name: 'octo', config: { command: 'npx', args: ['-y', '@octocrawl/mcp'] } } })
    await expect(rpc.get('add')({ name: 'octo', config: { command: 'npx', args: [] } }, { host: { request: async () => ({ error: 'Super admin only' }) } })).rejects.toThrow('Super admin only')
    expect(tools.get('search').readOnly).toBe(true)
  })

  it('keeps the page\'s copies of the name and prompt helpers in step with directory.mjs', () => {
    for (const name of ['tevonsb/homeassistant-mcp', '@octocrawl/mcp', 'Some Org/Weather MCP Server', '']) {
      expect(directoryClient.directoryServerName(name)).toBe(directory.directoryServerName(name))
    }
    expect(directory.directoryServerName('tevonsb/homeassistant-mcp')).toBe('homeassistant')
    const entry = { name: 'x/y', url: 'https://github.com/x/y', description: 'Does things.', install: 'npx -y y' }
    expect(directoryClient.directorySetupPrompt(entry)).toBe(directory.directorySetupPrompt(entry))
    expect(String(directoryClient.SERVER_NAME_RE)).toBe(String(directory.SERVER_NAME_RE))
  })
})

/** A small /proc and /etc for the monitor. */
async function fakeProc(cpuBusy = 0) {
  const root = await temp('fake-proc-')
  const files: Record<string, string> = {
    '/proc/stat': `cpu  ${100 + cpuBusy} 0 0 900 0 0 0 0\ncpu0 ${50 + cpuBusy} 0 0 450 0 0 0 0\ncpu1 50 0 0 450 0 0 0 0\n`,
    '/proc/meminfo': 'MemTotal:       8000000 kB\nMemFree:        1000000 kB\nMemAvailable:   6000000 kB\nSwapTotal:      1000 kB\nSwapFree:       1000 kB\n',
    '/proc/loadavg': '0.50 0.25 0.10 1/100 4242\n',
    '/proc/uptime': '3600.12 100.0\n',
    '/proc/net/dev': 'Inter-|\n face |\n    lo: 10 0 0 0 0 0 0 0 10 0\n  eth0: 1000 0 0 0 0 0 0 0 2000 0\n',
    '/proc/mounts': 'proc /proc proc rw 0 0\n',
    '/etc/passwd': 'root:x:0:0:root:/root:/bin/sh\nwizard:x:1000:1000::/home/wizard:/bin/sh\n',
    '/proc/42/stat': '42 (my (odd) app) S 1 0 0 0 0 0 0 0 0 0 30 20 0 0 0 0 0 0 0 0 256',
    '/proc/42/status': 'Name:\tapp\nUid:\t1000\t1000\t1000\t1000\n',
    '/proc/42/cmdline': 'node\0server.js\0',
  }
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return root
}

describe('TestSystemPage_plugin', () => {
  it('reads CPU, memory, network and processes from /proc', async () => {
    const root = await fakeProc()
    const snapshot = await monitor.createMonitor({ root, pid: 4242 })()
    expect(snapshot.cpu.cores).toHaveLength(2)
    expect(snapshot.cpu.loadAverage).toEqual([0.5, 0.25, 0.1])
    expect(snapshot.memory).toMatchObject({ totalBytes: 8000000 * 1024, usedBytes: 2000000 * 1024 })
    expect(snapshot.host.uptimeSeconds).toBe(3600)
    expect(snapshot.network.map((item: any) => item.iface)).toEqual(['eth0'])
    expect(snapshot.processes.list[0]).toMatchObject({ pid: 42, parentPid: 1, name: 'my (odd) app', user: 'wizard', command: 'node server.js', memRssBytes: 256 * 4096 })
    expect(snapshot.serverPid).toBe(4242)
  })

  it('works out CPU use from the change since the last sample', async () => {
    const root = await fakeProc()
    let now = 1_000_000
    const snapshot = monitor.createMonitor({ root, now: () => now })
    expect((await snapshot()).cpu.percent).toBe(0)
    await writeFile(join(root, '/proc/stat'), 'cpu  200 0 0 1000 0 0 0 0\ncpu0 150 0 0 450 0 0 0 0\ncpu1 50 0 0 550 0 0 0 0\n')
    now += 2000
    const second = await snapshot()
    expect(second.cpu.percent).toBe(50)
    expect(second.cpu.cores).toEqual([100, 0])
  })

  it('ends ordinary processes but never init, low pids or Studio itself', () => {
    const kill = vi.fn()
    monitor.signalProcess(1234, 'SIGTERM', kill, 99)
    expect(kill).toHaveBeenCalledWith(1234, 'SIGTERM')
    expect(() => monitor.signalProcess(1, 'SIGKILL', kill, 99)).toThrow(/cannot be ended/)
    expect(() => monitor.signalProcess(99, 'SIGTERM', kill, 99)).toThrow(/Studio server itself/)
    expect(() => monitor.signalProcess(1234, 'SIGHUP', kill, 99)).toThrow(/Invalid signal/)
    const gone = () => { throw Object.assign(new Error('x'), { code: 'ESRCH' }) }
    expect(() => monitor.signalProcess(1234, 'SIGTERM', gone, 99)).toThrow(/already exited/)
  })

  it('answers only super admins, asking Studio and remembering the answer for a minute', async () => {
    let now = 0
    const check = systemServer.createAdminCheck(() => now)
    const admin = vi.fn(async () => ({ superAdmin: true }))
    await check({ identity: { userId: 1 }, host: { request: admin } })
    await check({ identity: { userId: 1 }, host: { request: admin } })
    expect(admin).toHaveBeenCalledTimes(1)
    expect(admin).toHaveBeenCalledWith('/api/studio/super-admin')
    const refused = vi.fn(async () => { throw Object.assign(new Error('Forbidden'), { status: 403 }) })
    await expect(check({ identity: { userId: 2 }, host: { request: refused } })).rejects.toThrow(/Only a Studio super admin/)
    now += 61_000
    await check({ identity: { userId: 1 }, host: { request: admin } })
    expect(admin).toHaveBeenCalledTimes(2)
  })

  it('runs nothing for someone who is not a super admin', async () => {
    const { ctx, rpc } = fakeContext()
    const snapshot = vi.fn(), kill = vi.fn(), docker = { status: vi.fn(), containers: vi.fn(), action: vi.fn(), logs: vi.fn() }
    systemServer.apply(ctx, { snapshot, kill, docker, requireSuperAdmin: async () => { throw new Error('Only a Studio super admin can use the System page.') } })
    for (const [name, input] of [['snapshot', {}], ['signal', { pid: 1234 }], ['docker', {}], ['docker-action', { id: 'x', action: 'stop' }], ['docker-logs', { id: 'x' }]] as const) {
      await expect(rpc.get(name)(input, { identity: { userId: 2 } }), name).rejects.toThrow(/super admin/)
    }
    expect(snapshot).not.toHaveBeenCalled()
    expect(kill).not.toHaveBeenCalled()
    expect(docker.action).not.toHaveBeenCalled()
  })

  it('formats sizes, rates and uptime and sorts the process table on the page', () => {
    expect(systemClient.formatBytes(1536)).toBe('1.5 KB')
    expect(systemClient.formatRate(null)).toBe('–')
    expect(systemClient.formatUptime(90061)).toMatch(/1d/)
    const list = [{ pid: 1, name: 'b', user: 'root', cpuPercent: 1, command: 'b' }, { pid: 2, name: 'a', user: 'wizard', cpuPercent: 5, command: 'a --x' }]
    expect(systemClient.sortProcesses(list, 'cpuPercent', true).map((item: any) => item.pid)).toEqual([2, 1])
    expect(systemClient.sortProcesses(list, 'cpuPercent', true, '--x').map((item: any) => item.pid)).toEqual([2])
  })
})

describe('TestRadioTower_plugin', () => {
  const env = { STUDIO_RADIO_URL: 'http://radio:8170/', STUDIO_RADIO_KEY: 'k', HERMES_WEB_UI_PUBLIC_URL: 'https://studio.home' }

  it('is off without a URL and key, and the plugin\'s room wins over the env room', () => {
    expect(radio.radioConfig({}, {})).toBeNull()
    expect(radio.radioConfig({ STUDIO_RADIO_URL: 'ftp://x', STUDIO_RADIO_KEY: 'k' }, {})).toBeNull()
    expect(radio.radioConfig(env, {})).toMatchObject({ url: 'http://radio:8170', room: 'office', studioUrl: 'https://studio.home', kinds: radio.DEFAULT_KINDS })
    expect(radio.radioConfig({ ...env, STUDIO_RADIO_ROOM: 'server' }, {}).room).toBe('server')
    expect(radio.radioConfig({ ...env, STUDIO_RADIO_ROOM: 'server' }, { room: 'office' }).room).toBe('office')
  })

  it('writes one line with a link back and breaks up @mentions', () => {
    const text = radio.radioText({ kind: 'loop', severity: 'block', text: 'Looping, ask @titan', link: '/hermes/session/abc', folder: '/work/app' }, 'https://studio.home')
    expect(text).toBe('Studio (blocked): /work/app: Looping, ask @​titan https://studio.home/hermes/session/abc')
    expect(radio.noMentions('@a @b')).not.toMatch(/@[a-z]/)
  })

  function harness(events: any[], kinds = radio.DEFAULT_KINDS) {
    const store = new Map<string, any>()
    const posts: any[] = []
    const fetch = vi.fn(async (_url: string, init: any) => { posts.push(JSON.parse(init.body)); return { status: 201, text: async () => '' } })
    const request = vi.fn(async () => ({ events }))
    const state = { get: async (key: string) => store.get(key), set: async (key: string, value: any) => { store.set(key, value) } }
    const config = { ...radio.radioConfig(env, {}), kinds }
    return { store, posts, fetch, request, state, config, poll: (now = Date.now) => radio.pollOnce({ request, state, config, fetch, now, log: { warn() {} } }) }
  }

  it('starts at the newest alert without posting old ones, then posts only new alerts of the picked kinds, oldest first', async () => {
    const run = harness([{ id: 3, kind: 'loop', text: 'old' }])
    await expect(run.poll()).resolves.toMatchObject({ posted: 0, started: 3 })
    expect(run.posts).toEqual([])
    run.request.mockResolvedValue({ events: [
      { id: 6, kind: 'approval_asked', text: 'not picked' }, { id: 5, kind: 'run_limit', text: 'second' }, { id: 4, kind: 'loop', text: 'first' }, { id: 3, kind: 'loop', text: 'old' },
    ] })
    await expect(run.poll()).resolves.toEqual({ posted: 2 })
    expect(run.posts.map(post => post.text)).toEqual(['Studio: first', 'Studio: second'])
    expect(run.posts[0]).toMatchObject({ room: 'office', kind: 'news', ref: 'studio:loop' })
    expect(run.fetch.mock.calls[0][0]).toBe('http://radio:8170/v1/posts')
    expect(run.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer k')
    expect(run.request).toHaveBeenCalledWith('/api/studio/watcher/events', { query: { limit: '100' } })
    await expect(run.poll()).resolves.toEqual({ posted: 0 })
  })

  it('stops at 20 posts an hour and keeps going when Radio Tower says no', async () => {
    const run = harness([])
    await run.poll()
    run.request.mockResolvedValue({ events: Array.from({ length: 25 }, (_, i) => ({ id: 25 - i, kind: 'loop', text: `n${25 - i}` })) })
    await expect(run.poll()).resolves.toEqual({ posted: 20 })
    run.fetch.mockResolvedValueOnce({ status: 500, text: async () => 'down' })
    run.request.mockResolvedValue({ events: [{ id: 27, kind: 'loop', text: 'b' }, { id: 26, kind: 'loop', text: 'a' }] })
    await expect(run.poll(() => Date.now() + 3_700_000)).resolves.toEqual({ posted: 1 })
  })

  it('schedules the poll only when Radio Tower is set up', () => {
    const on = fakeContext()
    radio.apply(on.ctx, { env })
    expect(on.timers).toEqual([['poll', radio.POLL_MS, 'poll']])
    expect(on.actions.has('poll')).toBe(true)
    const off = fakeContext()
    radio.apply(off.ctx, { env: {} })
    expect(off.timers).toEqual([])
  })
})
