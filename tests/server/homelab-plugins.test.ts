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
import * as portable from '../../plugins/builtin/system-monitor/portable.mjs'
import * as systemServer from '../../plugins/builtin/system-monitor/server.mjs'
import * as systemClient from '../../plugins/builtin/system-monitor/client.mjs'
import * as radio from '../../plugins/builtin/radio-tower/server.mjs'
import * as centerHelp from '../../plugins/builtin/center/help.mjs'
import * as center from '../../plugins/builtin/center/server.mjs'
import * as houseBoard from '../../plugins/builtin/house/board.mjs'
import * as house from '../../plugins/builtin/house/server.mjs'
import { gzipSync } from 'node:zlib'

const HOMELAB = ['center', 'house', 'mcp-directory', 'radio-tower', 'system-monitor']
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
  const rpc = new Map<string, any>(), tools = new Map<string, any>(), actions = new Map<string, any>(), timers: any[] = [], listeners: any[] = [], commands = new Map<string, any>()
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
    events: { on: (type: string, fn: any) => { listeners.push([type, fn]); return () => undefined } },
  }
  ;(ctx.extensions as any).commands = { register: (command: any) => commands.set(command.name, command) }
  return { ctx, rpc, tools, actions, timers, listeners, commands }
}

describe('TestHomelabPlugins_builtin', () => {
  it('ships the homelab plugins as built-ins with valid manifests whose versions match package.json', async () => {
    expect(builtinPluginIds().filter(id => HOMELAB.includes(id))).toEqual(HOMELAB)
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
    expect(plugins.filter((plugin: any) => HOMELAB.includes(plugin.manifest.id)).map((plugin: any) => [plugin.manifest.id, plugin.enabled])).toEqual(HOMELAB.map(id => [id, true]))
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

const MAC = {
  ps: '    1     0 root     Ss    0.0  12000 /sbin/launchd\n  812     1 wizard   R    33.2 2048000 /Applications/Plex Media Server.app/Contents/MacOS/Plex Media Server --x\n   77     1 wizard   S     2.5 300000 node studio\n',
  df: 'Filesystem     1024-blocks      Used Available Capacity  Mounted on\n/dev/disk3s1s1   485000000  10000000 300000000     4%    /\n/dev/disk3s5     485000000 170000000 300000000    37%    /System/Volumes/Data\n/dev/disk3s6     485000000   1000000 300000000     1%    /System/Volumes/VM\ndevfs                  200       200         0   100%    /dev\n/dev/disk5s1      1000000    500000    500000    50%    /Volumes/USB Stick\n',
  netstat: 'Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll\nlo0        16384 <Link#1>                        100     0      5000      100     0      5000     0\nen0        1500  <Link#11>   aa:bb:cc:dd:ee:ff   900     0    100000      500     0      40000     0\nen0        1500  192.168.1     192.168.1.5       900     -    100000      500     -      40000     -\n',
  vm: 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               1000.\nPages active:                              5000.\nPages inactive:                            2000.\nPages speculative:                          500.\nPages purgeable:                            500.\n',
  swap: 'total = 2048.00M  used = 512.00M  free = 1536.00M  (encrypted)',
}

describe('TestSystemPage_portable', () => {
  it('reads macOS ps, df, netstat, vm_stat and swap', () => {
    const ps = portable.parsePs(MAC.ps)
    expect(ps[1]).toMatchObject({ pid: 812, parentPid: 1, user: 'wizard', state: 'R', cpuPercent: 33.2, memRssBytes: 2048000 * 1024, name: 'Plex' })
    expect(ps[1].command).toContain('Plex Media Server --x')
    expect(portable.parseDf(MAC.df).map((disk: any) => disk.mount)).toEqual(['/', '/System/Volumes/Data', '/Volumes/USB Stick'])
    expect(portable.parseNetstat(MAC.netstat)).toEqual([{ iface: 'en0', rx: 100000, tx: 40000 }])
    expect(portable.parseVmStat(MAC.vm)).toBe(4000 * 16384)
    expect(portable.parseSwapUsage(MAC.swap)).toEqual({ swapTotalBytes: 2048 * 1024 ** 2, swapUsedBytes: 512 * 1024 ** 2 })
  })

  it('reads the Windows PowerShell answer, one object or many', () => {
    const one = portable.parseWindows({
      processes: { ProcessId: 4242, ParentProcessId: 4, Name: 'plex.exe', CommandLine: null, WorkingSetSize: 1024, KernelModeTime: 10_000_000, UserModeTime: 20_000_000 },
      disks: [{ DeviceID: 'C:', Size: 1000, FreeSpace: 250, FileSystem: 'NTFS' }, { DeviceID: 'D:', Size: 0, FreeSpace: 0 }],
      network: { Name: 'Ethernet', ReceivedBytes: 10, SentBytes: 20 },
      swap: [{ AllocatedBaseSize: 2048, CurrentUsage: 100 }],
    })
    expect(one.processes).toEqual([{ pid: 4242, parentPid: 4, name: 'plex', command: 'plex.exe', memRssBytes: 1024, cpuSeconds: 3 }])
    expect(one.disks).toEqual([{ mount: 'C:', fs: 'C:', type: 'NTFS', sizeBytes: 1000, usedBytes: 750, percent: 75 }])
    expect(one.network).toEqual([{ iface: 'Ethernet', rx: 10, tx: 20 }])
    expect(one.swap).toEqual({ swapTotalBytes: 2048 * 1024 ** 2, swapUsedBytes: 100 * 1024 ** 2 })
    expect(portable.WINDOWS_SCRIPT).not.toMatch(/Invoke-Expression|iex /)
  })

  function fakeOs(busy: number) {
    const core = (user: number, idle: number) => ({ model: 'Test CPU', speed: 1, times: { user, nice: 0, sys: 0, irq: 0, idle } })
    return { cpus: () => [core(100 + busy, 900), core(100, 900)], totalmem: () => 8 * 1024 ** 3, freemem: () => 1024 ** 3, loadavg: () => [1, 0.5, 0.25], uptime: () => 3600 }
  }

  it('samples macOS with argument arrays only and works out rates between samples', async () => {
    let busy = 0, now = 1_000_000
    const calls: Array<[string, string[]]> = []
    const outputs: Record<string, string> = { ps: MAC.ps, df: MAC.df, netstat: MAC.netstat, vm_stat: MAC.vm, sysctl: MAC.swap }
    const run = async (file: string, args: string[]) => { calls.push([file, args]); return outputs[file] }
    const os = fakeOs(0)
    const sample = portable.createPortableSampler({ platform: 'darwin', run, now: () => now, pid: 77, os: { ...os, cpus: () => fakeOs(busy).cpus() } })
    const first = await sample()
    expect(first.host).toMatchObject({ platform: 'darwin', distro: 'macOS', cpuModel: 'Test CPU', uptimeSeconds: 3600 })
    expect(first.memory).toMatchObject({ totalBytes: 8 * 1024 ** 3, availableBytes: 4000 * 16384 })
    expect(first.cpu).toMatchObject({ percent: 0, loadAverage: [1, 0.5, 0.25] })
    expect(first.processes.list[0]).toMatchObject({ pid: 812, name: 'Plex' })
    expect(first.network[0].rxBytesPerSec).toBeNull()
    expect(calls.every(([file, args]) => !/[;&|]/.test(file) && Array.isArray(args))).toBe(true)
    busy = 100; now += 2000
    outputs.netstat = MAC.netstat.replace('100000      500', '102000      500')
    const second = await sample()
    expect(second.cpu.cores).toEqual([100, 0])
    expect(second.network[0].rxBytesPerSec).toBe(1000)
  })

  it('samples Windows through one PowerShell call and gives each process its CPU since the last sample', async () => {
    let now = 1_000_000, kernel = 0
    const run = vi.fn(async () => JSON.stringify({ processes: [{ ProcessId: 4242, ParentProcessId: 4, Name: 'plex.exe', WorkingSetSize: 1024 ** 3, KernelModeTime: kernel, UserModeTime: 0 }], disks: [], network: [], swap: [] }))
    const sample = portable.createPortableSampler({ platform: 'win32', run, now: () => now, pid: 1, os: fakeOs(0) })
    expect((await sample()).processes.list[0].cpuPercent).toBe(0)
    kernel = 10_000_000; now += 2000
    const second = await sample()
    expect(second.processes.list[0]).toMatchObject({ pid: 4242, name: 'plex', cpuPercent: 50, memPercent: 12.5 })
    expect(second.cpu.loadAverage).toEqual([])
    expect(run).toHaveBeenCalledWith('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', portable.WINDOWS_SCRIPT], 20_000)
  })

  it('the monitor uses the portable sampler on Windows and macOS', async () => {
    const fake = vi.fn(async () => ({ host: { platform: 'win32' } }))
    expect(await monitor.createMonitor({ platform: 'win32', portable: fake })()).toEqual({ host: { platform: 'win32' } })
    await expect(monitor.createMonitor({ platform: 'aix' })()).rejects.toThrow(/Linux, Windows and macOS/)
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

  function harness(kinds = radio.DEFAULT_KINDS) {
    const store = new Map<string, any>()
    const posts: any[] = []
    const fetch = vi.fn(async (_url: string, init: any) => { posts.push(JSON.parse(init.body)); return { status: 201, text: async () => '' } })
    const state = { get: async (key: string) => store.get(key), set: async (key: string, value: any) => { store.set(key, value) } }
    const config = { ...radio.radioConfig(env, {}), kinds }
    const seen = new Set<string>()
    const post = (alert: any, eventId = `e${alert.id}`, now = Date.now) => radio.postAlert({ alert, eventId, seen, state, config, fetch, now, log: { warn() {} } })
    return { store, posts, fetch, state, config, post }
  }

  it('posts picked kinds once, even when Studio delivers the event to every super admin', async () => {
    const run = harness()
    await expect(run.post({ id: 0, kind: 'approval_asked', text: 'not picked' })).resolves.toEqual({ posted: 0 })
    await expect(run.post({ id: 0, kind: 'loop', text: 'first' }, 'ev1')).resolves.toEqual({ posted: 1 })
    await expect(run.post({ id: 0, kind: 'loop', text: 'first' }, 'ev1')).resolves.toMatchObject({ posted: 0, repeat: true })
    expect(run.posts).toEqual([{ room: 'office', kind: 'news', text: 'Studio: first', ref: 'studio:loop' }])
    expect(run.fetch.mock.calls[0][0]).toBe('http://radio:8170/v1/posts')
    expect(run.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer k')
  })

  it('stops at 20 posts an hour and keeps going when Radio Tower says no', async () => {
    const run = harness()
    for (let i = 0; i < 25; i++) await run.post({ id: i, kind: 'loop', text: `n${i}` })
    expect(run.posts).toHaveLength(20)
    run.fetch.mockResolvedValueOnce({ status: 500, text: async () => 'down' })
    const later = () => Date.now() + 3_700_000
    await expect(run.post({ id: 30, kind: 'loop', text: 'a' }, 'e30', later)).resolves.toMatchObject({ posted: 0, failed: true })
    await expect(run.post({ id: 31, kind: 'loop', text: 'b' }, 'e31', later)).resolves.toEqual({ posted: 1 })
  })

  it('listens for watcher.alert only when Radio Tower is set up', async () => {
    const on = fakeContext()
    const fetch = vi.fn(async () => ({ status: 201, text: async () => '' }))
    radio.apply(on.ctx, { env, fetch })
    expect(on.listeners.map(([type]: any) => type)).toEqual(['watcher.alert'])
    expect(on.timers).toEqual([])
    const store = new Map<string, any>()
    const run = { config: {}, state: { plugin: { get: async (k: string) => store.get(k), set: async (k: string, v: any) => { store.set(k, v) } } } }
    await on.listeners[0][1]({ id: 'x1', type: 'watcher.alert', data: { alert: { kind: 'cleanroom_leak', severity: 'block', text: 'leak' } } }, run)
    expect(fetch).toHaveBeenCalledTimes(1)
    const off = fakeContext()
    radio.apply(off.ctx, { env: {} })
    expect(off.listeners).toEqual([])
  })
})

/** A .tar.gz like GitHub's: a top folder, a pax global header, and files. */
function tarGz(files: Record<string, string>) {
  const blocks: Buffer[] = []
  const header = (name: string, size: number, type: string) => {
    const h = Buffer.alloc(512)
    h.write(name, 0, 100); h.write(size.toString(8).padStart(11, '0'), 124); h.write(type, 156)
    h.write('ustar', 257)
    return h
  }
  const add = (name: string, body: string, type = '0') => {
    const data = Buffer.from(body)
    blocks.push(header(name, data.length, type), data, Buffer.alloc((512 - data.length % 512) % 512))
  }
  add('pax_global_header', '52 comment=abc\n', 'g')
  for (const [name, body] of Object.entries(files)) add(`C.E.N.T.E.R-main/${name}`, body)
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

describe('TestCenter_plugin', () => {
  const files = {
    'README.md': '# C.E.N.T.E.R\n\nFront page.',
    'docs/ports.md': '# Ports\n\n| App | Port |\n| Radio Tower | 8170 |',
    'systems/radio-tower.md': '# Radio Tower\n\nThe house where assistants talk.\n\n## Keys\n\nHermes uses its own desk key.',
    '.github/secret.md': '# hidden',
    'tools/run.sh': 'echo no',
  }

  it('reads Markdown only from the archive, never dot folders or other files', () => {
    const pages = centerHelp.readTarGz(tarGz(files))
    expect([...pages.keys()].sort()).toEqual(['README.md', 'docs/ports.md', 'systems/radio-tower.md'])
    expect(centerHelp.keepPath('../x.md')).toBe('')
    expect(centerHelp.keepPath('a/.hidden/x.md')).toBe('')
  })

  it('finds pages by title first and answers /center:ask with links', async () => {
    const pages = centerHelp.readTarGz(tarGz(files))
    const hits = centerHelp.searchPages(pages, 'radio key')
    expect(hits[0]).toMatchObject({ path: 'systems/radio-tower.md', title: 'Radio Tower', group: 'Systems', url: 'https://github.com/Wizard815/C.E.N.T.E.R/blob/main/systems/radio-tower.md' })
    expect(hits[0].snippet).toBe('Hermes uses its own desk key.')
    const on = fakeContext()
    center.apply(on.ctx, { pages: async () => pages })
    expect([...on.tools.keys()]).toEqual(['search', 'page'])
    expect([...on.tools.values()].every((tool: any) => tool.readOnly)).toBe(true)
    await expect(on.commands.get('ask').execute('radio key')).resolves.toContain('[Radio Tower](https://github.com/Wizard815/C.E.N.T.E.R/blob/main/systems/radio-tower.md)')
    await expect(on.commands.get('ask').execute('')).resolves.toMatch(/^Usage/)
    const page = await on.tools.get('page').execute({ path: 'docs/ports.md' })
    expect(page).toMatchObject({ ok: true, data: { title: 'Ports' } })
    await expect(on.tools.get('page').execute({ path: '../etc/passwd' })).resolves.toMatchObject({ ok: false })
    expect(await on.commands.get('list').execute()).toContain('**Start here**')
  })

  it('downloads once, keeps the pages for hours, and keeps old pages when a refresh fails', async () => {
    let now = 0
    const fetch = vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => tarGz(files) }))
    const pages = centerHelp.createHelp({ fetch: fetch as any, now: () => now, ttlMs: 1000 })
    expect((await pages()).size).toBe(3)
    await pages()
    expect(fetch).toHaveBeenCalledTimes(1)
    now = 5000
    fetch.mockResolvedValueOnce({ ok: false, status: 503, arrayBuffer: async () => Buffer.alloc(0) } as any)
    expect((await pages()).size).toBe(3)
    expect(fetch.mock.calls[0][0]).toBe(centerHelp.DEFAULT_ARCHIVE)
  })
})

describe('TestHouse_plugin', () => {
  const env = {
    ARGOS_URL: 'http://argos:8080/v1', ARGOS_API_KEY: 'ak',
    STUDIO_TITAN_URL: 'http://titan:8090', STUDIO_TITAN_KEY: 'tk',
    STUDIO_AUTO_URL: 'http://auto:8095',
  }
  function fakeFetch() {
    return vi.fn(async (url: string, init: any) => {
      const json = (status: number, body: any) => ({ status, text: async () => JSON.stringify(body) })
      if (url === 'http://argos:8080/api/schedule/status?minutes=10') return json(200, { ok: true, connected: true, serving: true, models: [{ id: 'gemma', state: 'ready', busy: 1, apps: ['faith'], kept: true }, { id: 'old', state: 'stopped' }], queue: [], loading: [], recent: [] })
      if (url === 'http://argos:8080/api/gpu/latest') return json(200, { ok: true, latest: [{ gpu: 0, name: 'MI50', util: 42, mem_used_mb: 20480, mem_total_mb: 32768, temp_c: 61 }], names: { 0: 'left MI50' }, machines: [{ name: 'codebox', gpus: [{ gpu: 0, name: 'T400', util: 0 }] }] })
      if (url === 'http://titan:8090/v1/runs' && init.method === 'POST') { expect(JSON.parse(init.body)).toMatchObject({ op: 'board', args: {} }); return json(202, { run_id: 'r1', status: 'running' }) }
      if (url === 'http://titan:8090/v1/runs/r1') return json(200, { run_id: 'r1', status: 'completed', output: 'plex is down since 09:12' })
      return json(404, { error: { code: 'nope', message: 'not here' } })
    })
  }

  it('reads Argos and each app\'s read op only, and says which env vars are missing', async () => {
    const fetch = fakeFetch()
    const board = houseBoard.createBoard({ env, fetch: fetch as any, sleep: async () => {} })
    const value: any = await board()
    expect(value.argos.gpus.map((g: any) => `${g.machine}|${g.name}`)).toEqual(['|left MI50', 'codebox|T400'])
    expect(value.argos.models.find((m: any) => m.id === 'gemma')).toMatchObject({ busy: 1, apps: ['faith'], kept: true })
    expect(value.apps.map((a: any) => [a.id, a.text || a.error])).toEqual([
      ['titan', 'plex is down since 09:12'],
      ['auto', 'Set STUDIO_AUTO_URL and STUDIO_AUTO_KEY (a run gateway key with the read scope).'],
      ['overseer', 'Set STUDIO_OVERSEER_URL and STUDIO_OVERSEER_KEY (a run gateway key with the read scope).'],
    ])
    for (const [, init] of fetch.mock.calls as any[]) expect(['GET', 'POST']).toContain(init.method)
    expect(fetch.mock.calls.filter(([, init]: any) => init.method === 'POST').map(([, init]: any) => JSON.parse(init.body).op)).toEqual(['board'])
    const text = houseBoard.boardText(value)
    expect(text).toContain('left MI50: 42% busy, 20.0 GB of 32.0 GB, 61°C')
    expect(text).toContain('Loaded: gemma (1 busy: faith)')
    await board()
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('keeps Argos and app keys out of the answer and says when Argos is not set', async () => {
    const value: any = await houseBoard.createBoard({ env: { ...env, ARGOS_URL: '' }, fetch: fakeFetch() as any, sleep: async () => {} })()
    expect(value.argos).toMatchObject({ on: false })
    expect(JSON.stringify(value)).not.toMatch(/"tk"|"ak"/)
  })

  it('serves only super admins', async () => {
    const on = fakeContext()
    let admin = false
    house.apply(on.ctx, { board: async () => ({ at: 0, argos: { on: false, error: 'off' }, apps: [] }), requireSuperAdmin: async () => { if (!admin) throw new Error('Only a Studio super admin can see the house board.') } })
    await expect(on.rpc.get('board')({}, {})).rejects.toThrow(/super admin/)
    await expect(on.tools.get('status').execute({}, {})).resolves.toMatchObject({ ok: false })
    admin = true
    await expect(on.tools.get('status').execute({}, {})).resolves.toMatchObject({ ok: true })
    expect(on.tools.get('status').readOnly).toBe(true)
    await expect(on.commands.get('status').execute('', {})).resolves.toContain('**Argos**')
  })
})
