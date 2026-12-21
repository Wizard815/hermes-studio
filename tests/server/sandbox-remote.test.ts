import { generateKeyPairSync } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deviceIdFromPublicKey } from '../../packages/server/src/modules/studio/public/system-info'
import { PeerService, PeerStore, type PeerFetch, type PeerIdentity } from '../../packages/server/src/modules/studio/services/projects/peers'
import { AgentSandboxService, AGENT_SANDBOX_BACKEND } from '../../packages/server/src/modules/studio/services/sandbox/agents'
import { SandboxRouter } from '../../packages/server/src/modules/studio/services/sandbox/router'
import { SandboxService } from '../../packages/server/src/modules/studio/services/sandbox/service'
import { SbxVm, parseSbxList, sbxCommand, type SandboxVm } from '../../packages/server/src/modules/studio/services/sandbox/vm'

/** A sbx stand-in: each "VM" keeps a folder of files; exec runs a few commands Studio sends. */
class FakeVm implements SandboxVm {
  up = true
  vms = new Map<string, { files: Map<string, Buffer>; status: string }>()
  execs: Array<{ name: string; command: string; workdir?: string; stdin?: boolean }> = []
  available() { return this.up }
  reason() { return this.up ? '' : 'VM sandboxes need Docker Sandboxes (sbx)' }
  async create(name: string) { this.vms.set(name, { files: new Map(), status: 'running' }) }
  async exec(name: string, command: string, opts: { workdir?: string; timeoutSeconds: number; stdin?: Buffer }) {
    this.execs.push({ name, command, workdir: opts.workdir, stdin: !!opts.stdin })
    const vm = this.vms.get(name)
    if (!vm) return { exitCode: 1, output: 'no such sandbox' }
    vm.status = 'running' // like sbx exec, a stopped VM starts first
    if (opts.stdin) { vm.files.set(`tar:${command}`, opts.stdin); return { exitCode: 0, output: '' } }
    // Studio saving /work: hand back a small "tar".
    if (command.includes('tar -C / -cf - work')) return { exitCode: 0, output: Buffer.from(`work of ${name}`).toString('base64') }
    return { exitCode: 0, output: `ran in ${name}: ${command}\n` }
  }
  async list(prefix: string) { return new Map([...this.vms].filter(([n]) => n.startsWith(prefix)).map(([n, v]) => [n, v.status])) }
  async stop(name: string) { const vm = this.vms.get(name); if (vm) vm.status = 'stopped' }
  async remove(name: string) { this.vms.delete(name) }
}

const noDocker = { available: () => false, list: async () => [] } as any

let homes: string[] = []
function home() { const dir = mkdtempSync(join(tmpdir(), 'sandbox-remote-')); homes.push(dir); return dir }
/** A fixed home folder for one service. */
function fixedHome() { const dir = home(); return () => dir }
afterEach(() => { for (const dir of homes) rmSync(dir, { recursive: true, force: true }); homes = [] })

function identity(): PeerIdentity {
  const pair = generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
  return { device_id: deviceIdFromPublicKey(pair.publicKey), device_public_key: pair.publicKey, device_private_key: pair.privateKey }
}

/** Two Studios: codebox (small) and unraid (lends sandboxes), talking over signed requests in memory. */
async function twoStudios() {
  const nodes: Record<string, PeerService> = {}
  const fetch: PeerFetch = async (url, init) => {
    const parsed = new URL(url)
    const target = nodes[parsed.origin]
    if (!target) throw new Error('connect ECONNREFUSED')
    const reply = await target.handle({ method: init.method, path: parsed.pathname, headers: init.headers, rawBody: init.body ?? '' })
    return { status: reply.status, json: async () => reply.body }
  }
  const projects = () => ({ list: async () => [], messageFromStudio: async () => ({}), addTask: async () => ({}) }) as any
  const make = (origin: string, label: string) => {
    const vm = new FakeVm()
    const sandboxes = new SandboxService({ home: fixedHome(), docker: noDocker, instance: label, forge: null, vm,
      clone: async (_url, _ref, dest) => { mkdirSync(dest, { recursive: true }); writeFileSync(join(dest, 'README.md'), 'hello') } })
    const id = identity()
    const peers = new PeerService({ store: new PeerStore(null), projects, identity: async () => id, fetch, label: () => label, sandboxes: () => sandboxes })
    nodes[origin] = peers
    const dir = home()
    const router = new SandboxRouter({ home: () => dir, local: sandboxes, peers: () => peers })
    return { origin, label, vm, sandboxes, peers, router }
  }
  const codebox = make('http://codebox:8648', 'codebox')
  const unraid = make('http://unraid:8648', 'unraid')
  const { code } = await unraid.peers.createCode()
  const paired = await codebox.peers.pair({ url: unraid.origin, code, selfUrl: codebox.origin, label: 'unraid' })
  const [asSeenByUnraid] = await unraid.peers.list()
  await unraid.peers.update(asSeenByUnraid.id, { approved: true })
  return { codebox, unraid, unraidId: paired.id, codeboxId: asSeenByUnraid.id }
}

describe('VM sandboxes (sbx)', () => {
  it('makes a microVM, runs commands, copies files in through stdin and removes it', async () => {
    const vm = new FakeVm()
    const s = new SandboxService({ home: fixedHome(), docker: noDocker, instance: 'inst', forge: null, vm })
    const made = await s.create({ kind: 'vm', purpose: 'compose test' })
    expect(made).toMatchObject({ kind: 'vm', owner: '', state: 'running', network: 'internet' })
    const name = `studio-vm-inst-${made.id}`
    expect(vm.vms.has(name)).toBe(true)
    expect(await s.exec({ sandbox: made.id, command: 'docker compose up -d' })).toMatchObject({ exitCode: 0, output: `ran in ${name}: docker compose up -d\n` })
    expect(vm.execs.at(-1)).toMatchObject({ workdir: '/work' })
    await s.writeFile({ sandbox: made.id, path: '/work/app/main.py', content: 'print(1)\n' })
    expect(vm.execs.at(-1)).toMatchObject({ stdin: true })
    expect((await s.list())[0]).toMatchObject({ id: made.id, kind: 'vm', state: 'running' })
    await s.remove({ sandbox: made.id })
    expect(vm.vms.size).toBe(0)
  })

  it('says what is missing when sbx is not there, and refuses options a VM does not take', async () => {
    const vm = new FakeVm()
    vm.up = false
    const s = new SandboxService({ home: fixedHome(), docker: noDocker, instance: 'inst', forge: null, vm })
    await expect(s.create({ kind: 'vm' })).rejects.toThrow(/Docker Sandboxes/)
    vm.up = true
    await expect(s.create({ kind: 'vm', network: 'none' })).rejects.toThrow(/container sandbox for network: none/)
    await expect(s.create({ kind: 'vm', distro: 'fedora' })).rejects.toThrow(/leave out distro and image/)
    await expect(s.create({ kind: 'vm', allow: ['example.com'] })).rejects.toThrow(/sbx policy allow/)
    expect(await s.capacity()).toMatchObject({ kinds: ['vm'], free: 8 })
  })

  it('removes VMs whose time is up and forgets ones sbx no longer has', async () => {
    let clock = 1_000_000
    const vm = new FakeVm()
    const s = new SandboxService({ home: fixedHome(), docker: noDocker, instance: 'inst', forge: null, vm, now: () => clock })
    const a = await s.create({ kind: 'vm', minutes: 5 })
    const b = await s.create({ kind: 'vm', minutes: 60 })
    vm.vms.delete(`studio-vm-inst-${b.id}`)
    clock += 10 * 60_000
    expect(await s.sweep()).toEqual([a.id])
    expect(await s.list()).toEqual([])
  })

  it('reads sbx ls and the STUDIO_SBX command', () => {
    const listed = parseSbxList('SANDBOX            AGENT   STATUS    PORTS   WORKSPACE   CREATED\nstudio-vm-x-1  shell  running  -  -  2026-12-06 19:22:13 +0000 UTC\nother  claude  stopped  -  ~/p  yesterday\n')
    expect([...listed]).toEqual([['studio-vm-x-1', 'running'], ['other', 'stopped']])
    expect(sbxCommand({})).toEqual(['sbx'])
    expect(sbxCommand({ STUDIO_SBX: 'ssh -T studio@vm-host sbx' })).toEqual(['ssh', '-T', 'studio@vm-host', 'sbx'])
    expect(sbxCommand({ STUDIO_SBX: 'off' })).toEqual([])
    expect(new SbxVm([]).available()).toBe(false)
  })

  it('drives a real sbx-shaped command: create, exec with stdin, ls and rm', async () => {
    const dir = home()
    const bin = join(dir, 'sbx')
    // Records each call and answers like sbx; exec runs the command locally inside a folder per VM.
    writeFileSync(bin, `#!/usr/bin/env bash
echo "$@" >> "${dir}/calls"
case "$1" in
  version) echo 0.1 ;;
  create) mkdir -p "${dir}/vm-$3" ;;
  exec) shift; [ "$1" = "-i" ] && shift; name=$1; shift; cd "${dir}/vm-$name" || exit 1
    # A real VM has its own /work; here it lives in the VM's folder, so the test runs without root.
    [ "$3" = "mkdir -p /work" ] && { mkdir -p work; exit; }
    "$@" ;;
  ls) printf 'SANDBOX  AGENT  STATUS\\n'; for d in "${dir}"/vm-*; do [ -d "$d" ] && printf '%s  shell  running\\n' "\${d##*/vm-}"; done ;;
  rm) rm -rf "${dir}/vm-$3" ;;
esac
`)
    chmodSync(bin, 0o755)
    const vm = new SbxVm([bin])
    expect(vm.available()).toBe(true)
    await vm.create('studio-vm-t-1', { memoryGb: 1, cpus: 1 })
    expect((await vm.exec('studio-vm-t-1', 'cat > got.txt; wc -c < got.txt', { timeoutSeconds: 10, stdin: Buffer.from('hello') })).output.trim()).toBe('5')
    expect([...(await vm.list('studio-vm-t-'))]).toEqual([['studio-vm-t-1', 'running']])
    await vm.remove('studio-vm-t-1')
    expect(existsSync(join(dir, 'vm-studio-vm-t-1'))).toBe(false)
    expect(readFileSync(join(dir, 'calls'), 'utf8')).toContain('create --name studio-vm-t-1 shell')
  })

  it('quotes each argument when sbx is on another machine over ssh', async () => {
    const dir = home()
    const ssh = join(dir, 'ssh')
    // Like ssh: the far side gets one line and runs it with a shell (here: locally, as sbx = echo each word).
    writeFileSync(ssh, `#!/usr/bin/env bash
shift 2
line="$*"
sbx() { for a in "$@"; do printf '<%s>' "$a"; done; }
eval "$line"
`)
    chmodSync(ssh, 0o755)
    const vm = new SbxVm([ssh, '-T', 'studio@vm-host', 'sbx'], false)
    const out = await vm.exec('studio-vm-x-1', "echo 'a b' && echo $HOME", { workdir: '/work', timeoutSeconds: 10 })
    expect(out.output).toBe("<exec><studio-vm-x-1><sh><-c><mkdir -p '/work' && cd '/work' && echo 'a b' && echo $HOME>")
  })
})

describe('sandboxes on a paired Studio', () => {
  let net: Awaited<ReturnType<typeof twoStudios>>
  beforeEach(async () => { net = await twoStudios() })

  it('lends nothing until the person turns it on', async () => {
    await expect(net.codebox.router.tool('create', { where: 'unraid', kind: 'vm' })).rejects.toThrow(/does not lend sandboxes to your Studio/)
    expect(net.unraid.vm.vms.size).toBe(0)
  })

  it('makes the sandbox on the paired Studio and sends every later action there', async () => {
    await net.unraid.peers.update(net.codeboxId, { lend: { sandboxes: true, max: 2, memoryGb: 4 } })
    const { sandbox } = await net.codebox.router.tool('create', { where: 'unraid', kind: 'vm', purpose: 'too big for codebox' }) as any
    expect(sandbox).toMatchObject({ kind: 'vm', host: 'unraid', owner: net.codeboxId })
    expect(net.unraid.vm.vms.size).toBe(1)
    expect(net.codebox.vm.vms.size).toBe(0)
    const ran = await net.codebox.router.tool('exec', { sandbox: sandbox.id, command: 'make test' }) as any
    expect(ran).toMatchObject({ exitCode: 0, host: 'unraid' })
    expect(ran.output).toContain('make test')
    // Cloned on codebox with its own login; only the files cross.
    expect(await net.codebox.router.tool('copy_repo', { sandbox: sandbox.id, repo: 'https://github.com/o/lab-app' })).toMatchObject({ path: '/work/lab-app', host: 'unraid' })
    expect(net.unraid.vm.execs.at(-1)).toMatchObject({ stdin: true })
    expect((await net.unraid.sandboxes.list())[0].repos).toEqual(['https://github.com/o/lab-app'])
    const listed = await net.codebox.router.tool('list', {}) as any
    expect(listed.sandboxes).toEqual([expect.objectContaining({ id: sandbox.id, host: 'unraid' })])
    expect((await net.unraid.peers.log()).map(entry => entry.text)).toContain(`create ${sandbox.id}`)
    await net.codebox.router.tool('remove', { sandbox: sandbox.id })
    expect(net.unraid.vm.vms.size).toBe(0)
  })

  it('keeps to what it lends, and to the paired Studio\'s own sandboxes', async () => {
    await net.unraid.peers.update(net.codeboxId, { lend: { sandboxes: true, max: 1, memoryGb: 2 } })
    const mine = await net.unraid.sandboxes.create({ kind: 'vm', purpose: 'unraid\'s own' })
    await net.codebox.router.tool('create', { where: 'unraid', kind: 'vm' })
    await expect(net.codebox.router.tool('create', { where: 'unraid', kind: 'vm' })).rejects.toThrow(/lends your Studio 1 sandbox at a time/)
    // Unraid's own sandbox is invisible and untouchable from codebox.
    await expect(net.codebox.peers.remoteSandbox(net.unraidId, 'exec', { sandbox: mine.id, command: 'id' })).rejects.toThrow(/No sandbox/)
    const theirs = await net.codebox.peers.remoteSandbox(net.unraidId, 'list', {})
    expect(theirs.sandboxes.map((item: any) => item.id)).not.toContain(mine.id)
    await expect(net.codebox.peers.remoteSandbox(net.unraidId, 'copy_repo', { sandbox: mine.id, repo: 'https://github.com/o/r' })).rejects.toThrow(/take capacity, list/)
    // Turning it off stops new requests.
    await net.unraid.peers.update(net.codeboxId, { lend: { sandboxes: false } })
    await expect(net.codebox.router.tool('list', {}).then((out: any) => out.sandboxes.find((item: any) => item.error))).resolves.toMatchObject({ error: expect.stringMatching(/does not lend/) })
  })

  it('auto stays here while there is room, then goes to a Studio that lends one', async () => {
    await net.unraid.peers.update(net.codeboxId, { lend: { sandboxes: true, max: 2, memoryGb: 4 } })
    const here = await net.codebox.router.tool('create', { where: 'auto', kind: 'vm' }) as any
    expect(here.sandbox.owner).toBe('')
    net.codebox.vm.up = false // codebox can't make VMs any more
    const there = await net.codebox.router.tool('create', { where: 'auto', kind: 'vm' }) as any
    expect(there.sandbox.host).toBe('unraid')
    await net.unraid.peers.update(net.codeboxId, { lend: { sandboxes: false } })
    await expect(net.codebox.router.tool('create', { where: 'auto', kind: 'vm' })).rejects.toThrow(/No room for a VM sandbox/)
  })

  it('uses the saved default place and kind when the agent does not say', async () => {
    await net.unraid.peers.update(net.codeboxId, { lend: { sandboxes: true, max: 2, memoryGb: 4 } })
    expect(net.codebox.router.setPlacement({ where: 'unraid', kind: 'vm' })).toEqual({ where: 'unraid', kind: 'vm' })
    const made = await net.codebox.router.tool('create', {}) as any
    expect(made.sandbox).toMatchObject({ host: 'unraid', kind: 'vm' })
    await expect(net.codebox.router.tool('create', { where: 'nas' })).rejects.toThrow(/No paired Studio nas/)
  })
})

describe('agents work in a sandbox', () => {
  function setup() {
    const profiles = home()
    const plugin = home()
    writeFileSync(join(plugin, '__init__.py'), '# backend')
    writeFileSync(join(plugin, 'plugin.yaml'), 'name: studio_sandbox')
    const configs: Record<string, any> = { default: { terminal: { backend: 'docker' }, plugins: { enabled: ['x'], disabled: [AGENT_SANDBOX_BACKEND] } }, kid: {} }
    const service = new AgentSandboxService({
      profiles: () => Object.keys(configs),
      profileDir: name => join(profiles, name),
      readConfig: async name => configs[name],
      updateConfig: async (name, updater) => { const out = updater(configs[name]); configs[name] = out.data; return out.result },
      pluginSource: () => plugin,
      studioUrl: () => 'http://127.0.0.1:8648',
    })
    return { service, configs, profiles }
  }

  it('installs the backend, switches the profile to it and puts the old backend back', async () => {
    const { service, configs, profiles } = setup()
    const [on] = await service.save('default', { enabled: true, where: 'unraid', kind: 'vm' })
    expect(on).toMatchObject({ enabled: true, backend: AGENT_SANDBOX_BACKEND, previousBackend: 'docker', where: 'unraid', kind: 'vm', installed: true })
    expect(existsSync(join(profiles, 'default', 'plugins', AGENT_SANDBOX_BACKEND, '__init__.py'))).toBe(true)
    expect(configs.default.plugins).toEqual({ enabled: ['x', AGENT_SANDBOX_BACKEND], disabled: [] })
    expect(configs.default.terminal[AGENT_SANDBOX_BACKEND]).toMatchObject({ url: 'http://127.0.0.1:8648', profile: 'default' })
    const [off] = await service.save('default', { enabled: false })
    expect(off).toMatchObject({ enabled: false, backend: 'docker', previousBackend: '' })
    expect(configs.default.plugins.enabled).toEqual(['x'])
  })

  it('turns it on for every profile at once, and refuses unknown profiles', async () => {
    const { service } = setup()
    const all = await service.save('*', { enabled: true })
    expect(all.map(item => [item.profile, item.enabled, item.kind, item.distro])).toEqual([['default', true, 'container', 'ubuntu'], ['kid', true, 'container', 'ubuntu']])
    await expect(service.save('nobody', { enabled: true })).rejects.toThrow(/no Hermes profile called "nobody"/)
  })
})

describe('A chat keeps its sandbox', () => {
  function clocked() {
    const clock = { now: 1_000_000_000_000 }
    const vm = new FakeVm()
    const s = new SandboxService({ home: fixedHome(), docker: noDocker, instance: 'inst', forge: null, vm, now: () => clock.now })
    return { clock, vm, s }
  }
  const MIN = 60_000

  it('is kept for days after its last command, pauses when idle and starts again on the next command', async () => {
    const { clock, vm, s } = clocked()
    expect(await s.tool('attach', { session: 'default:chat-1' })).toEqual({ sandbox: null })
    const { sandbox } = await s.tool('create', { kind: 'vm', session: 'default:chat-1', minutes: 7 * 24 * 60 }) as any
    expect(sandbox).toMatchObject({ session: 'default:chat-1' })
    expect(sandbox.expiresAt - clock.now).toBe(7 * 24 * 60 * MIN)
    // Without a session a sandbox still lives a day at most.
    expect((await s.create({ kind: 'vm', minutes: 7 * 24 * 60 })).expiresAt - clock.now).toBe(24 * 60 * MIN)
    clock.now += 3 * 24 * 60 * MIN
    await s.exec({ sandbox: sandbox.id, command: 'pip install flask' })
    const after = (await s.list()).find(item => item.id === sandbox.id)!
    expect(after.expiresAt - clock.now).toBe(7 * 24 * 60 * MIN)
    clock.now += 31 * MIN
    await s.sweep()
    const name = `studio-vm-inst-${sandbox.id}`
    expect(vm.vms.get(name)?.status).toBe('stopped')
    expect((await s.tool('attach', { session: 'default:chat-1' }) as any).sandbox).toMatchObject({ id: sandbox.id, state: 'stopped' })
    await s.exec({ sandbox: sandbox.id, command: 'python app.py' })
    expect(vm.vms.get(name)?.status).toBe('running')
    const events = (s.historyOf({ sandbox: sandbox.id }).events).map(e => e.event + (e.command ? `:${e.command}` : '') + (e.reason ? `(${e.reason})` : ''))
    expect(events).toEqual(['exec:python app.py', 'paused(idle)', 'exec:pip install flask', 'created'])
  })

  it('saves /work when it is removed, and the chat\'s next sandbox gets it back with what happened before', async () => {
    const { clock, vm, s } = clocked()
    const { sandbox: first } = await s.tool('create', { kind: 'vm', session: 'default:chat-2', minutes: 24 * 60 }) as any
    await s.exec({ sandbox: first.id, command: 'apk add bash', label: '(setup: bash)' })
    await s.exec({ sandbox: first.id, command: "bash -c 'wrapped'", label: 'git clone https://example.com/app && make' })
    clock.now += 25 * 60 * MIN
    await s.sweep()
    expect(vm.vms.has(`studio-vm-inst-${first.id}`)).toBe(false)
    expect(await s.tool('attach', { session: 'default:chat-2' })).toEqual({ sandbox: null })
    const made = await s.tool('create', { kind: 'vm', session: 'default:chat-2' }) as any
    expect(made.previous).toMatchObject({ sandbox: first.id, reason: 'expired', commands: [{ command: 'git clone https://example.com/app && make', exitCode: 0 }] })
    expect(made.previous.restored.bytes).toBe(Buffer.from(`work of studio-vm-inst-${first.id}`).length)
    const restored = [...vm.vms.get(`studio-vm-inst-${made.sandbox.id}`)!.files.values()][0]
    expect(restored.toString()).toBe(`work of studio-vm-inst-${first.id}`)
    const kinds = s.historyOf({ session: 'default:chat-2' }).events.map(e => e.event)
    expect(kinds).toEqual(['restored', 'created', 'removed', 'saved', 'exec', 'exec', 'created'])
    // A label never hides what really ran.
    expect(s.historyOf({ sandbox: first.id }).events.find(e => e.label?.startsWith('git clone'))).toMatchObject({ command: "bash -c 'wrapped'" })
    // Another chat starts clean.
    expect((await s.tool('create', { kind: 'vm', session: 'default:chat-3' }) as any).previous).toBeUndefined()
  })

  it('says when a sandbox was paused, and forgets a VM removed outside Studio', async () => {
    const { vm, s } = clocked()
    const { sandbox } = await s.tool('create', { kind: 'vm', session: 'p:x' }) as any
    await s.pause({ sandbox: sandbox.id })
    expect(await s.tool('attach', { session: 'p:x' })).toMatchObject({ sandbox: { id: sandbox.id }, resumed: true })
    vm.vms.delete(`studio-vm-inst-${sandbox.id}`)
    expect(await s.tool('attach', { session: 'p:x' })).toEqual({ sandbox: null })
    expect(s.historyOf({ sandbox: sandbox.id }).events[0]).toMatchObject({ event: 'removed', reason: 'VM gone' })
  })

  it('keeps a paired Studio to its own history', async () => {
    const { s } = clocked()
    const lent = { owner: 'studio-a', limits: { max: 2, memoryGb: 8 } }
    const { sandbox } = await s.tool('create', { kind: 'vm', session: 'p:c' }, lent) as any
    await s.tool('exec', { sandbox: sandbox.id, command: 'echo secret-a' }, lent)
    expect(s.historyOf({}, { owner: 'studio-b', limits: lent.limits }).events).toEqual([])
    expect(s.historyOf({}, lent).events.length).toBe(2)
    // The same chat name from another Studio is another chat.
    expect(await s.tool('attach', { session: 'p:c' }, { owner: 'studio-b', limits: lent.limits })).toEqual({ sandbox: null })
  })

  it('finds a chat\'s sandbox on the paired Studio that holds it, and shows its history there', async () => {
    const { codebox, unraid, codeboxId } = await twoStudios()
    await unraid.peers.update(codeboxId, { lend: { sandboxes: true, max: 2, memoryGb: 8 } })
    const made = await codebox.router.tool('create', { where: 'unraid', kind: 'vm', session: 'default:chat-9' }) as any
    expect(made.sandbox.host).toBe('unraid')
    await codebox.router.tool('pause', { sandbox: made.sandbox.id, reason: 'chat idle' })
    const again = await codebox.router.tool('attach', { session: 'default:chat-9' }) as any
    expect(again.sandbox).toMatchObject({ id: made.sandbox.id, host: 'unraid' })
    const history = await codebox.router.tool('history', {}) as any
    expect(history.events.map((e: any) => `${e.host}:${e.event}`)).toEqual(['unraid:paused', 'unraid:created'])
  })
})

/** A Docker stand-in for container sandboxes: running/stopped state, exec that can be held open. */
class FakeDocker {
  containers = new Map<string, { labels: Record<string, string>; running: boolean; files: Buffer[] }>()
  hold: Promise<void> | null = null
  n = 0
  available() { return true }
  async hasImage() { return true }
  async imageId() { return 'sha256:x' }
  async create(spec: any) { const id = `c${++this.n}`; this.containers.set(id, { labels: spec.labels, running: true, files: [] }); return id }
  async inspect(id: string) { const c = this.containers.get(id); return c ? { Id: id, State: { Running: c.running }, Config: { Labels: c.labels } } : null }
  async start(id: string) { this.containers.get(id)!.running = true }
  async stop(id: string) { this.containers.get(id)!.running = false }
  async exec(id: string, command: string) {
    if (!this.containers.get(id)?.running) throw new Error('container is not running')
    if (this.hold && !command.startsWith('mkdir')) await this.hold
    return { exitCode: 0, output: `ok ${command}\n` }
  }
  async list() { return [...this.containers].map(([Id, c]) => ({ Id, Labels: c.labels, State: c.running ? 'running' : 'exited' })) }
  async remove(id: string) { return this.containers.delete(id) }
  async getArchive() { return Buffer.from('tar of work') }
  async putArchive(id: string, _path: string, tar: Buffer) { this.containers.get(id)!.files.push(tar) }
  async ipOn() { return '' }
}

describe('Chat container sandboxes: limits and timing', () => {
  function setup() {
    const clock = { now: 2_000_000_000_000 }
    const docker = new FakeDocker()
    const s = new SandboxService({ home: fixedHome(), docker: docker as any, instance: 'inst', forge: null, now: () => clock.now })
    const make = async (session: string) => (await s.tool('create', { distro: 'alpine', network: 'none', session, minutes: 7 * 1440 }) as any).sandbox
    return { clock, docker, s, make }
  }

  it('never pauses a sandbox while a command runs in it', async () => {
    const { clock, docker, s, make } = setup()
    const box = await make('p:long-build')
    let release!: () => void
    docker.hold = new Promise(resolve => { release = resolve })
    const running = s.exec({ sandbox: box.id, command: 'make all' })
    await new Promise(resolve => setTimeout(resolve, 10))
    clock.now += 45 * 60_000
    await s.sweep()
    await expect(s.pause({ sandbox: box.id })).rejects.toThrow(/running a command/)
    expect([...docker.containers.values()][0].running).toBe(true)
    release()
    expect((await running).exitCode).toBe(0)
    clock.now += 31 * 60_000
    await s.sweep()
    expect([...docker.containers.values()][0].running).toBe(false)
  })

  it('starting a paused sandbox pauses the chat sandbox idle longest when all slots are taken', async () => {
    const { clock, docker, s, make } = setup()
    const boxes = []
    for (let i = 0; i < 8; i++) { boxes.push(await make(`p:chat-${i}`)); clock.now += 2 * 60_000 }
    await s.pause({ sandbox: boxes[7].id })
    const ninth = await make('p:chat-8')
    expect(ninth.id).toBeTruthy()
    clock.now += 2 * 60_000
    // chat-7 comes back: chat-0 (idle longest) is paused to make room.
    expect((await s.tool('attach', { session: 'p:chat-7' }) as any).sandbox.state).toBe('running')
    const state = async (id: string) => (await s.list()).find(b => b.id === id)!.state
    expect(await state(boxes[0].id)).toBe('exited')
    expect(s.historyOf({ sandbox: boxes[0].id }).events[0]).toMatchObject({ event: 'paused', reason: 'making room' })
    expect([...docker.containers.values()].filter(c => c.running).length).toBe(8)
  })

  it('a lent Studio resumes only within what it is lent', async () => {
    const { s } = setup()
    const lent = { owner: 'peer-a', limits: { max: 1, memoryGb: 4 } }
    const a = (await s.tool('create', { distro: 'alpine', network: 'none', session: 'p:a' }, lent) as any).sandbox
    await s.tool('pause', { sandbox: a.id }, lent)
    await s.tool('create', { distro: 'alpine', network: 'none', session: 'p:b' }, lent)
    // p:b was just used: nothing idle to pause for p:a.
    await expect(s.tool('attach', { session: 'p:a' }, lent)).rejects.toThrow(/lends your Studio 1 running sandbox/)
  })

  it('removes the paused chat sandbox unused longest past the kept limit, saving its /work', async () => {
    const { clock, s, make } = setup()
    const first = await make('p:old')
    await s.pause({ sandbox: first.id })
    for (let i = 0; i < 29; i++) {
      clock.now += 60_000
      const box = await make(`p:n${i}`)
      if (i < 25) await s.pause({ sandbox: box.id })
    }
    expect((await s.list()).length).toBe(30)
    await make('p:new')
    expect((await s.list()).some(b => b.id === first.id)).toBe(false)
    expect(s.historyOf({ sandbox: first.id }).events.map(e => e.event + (e.reason ? `(${e.reason})` : '')).slice(0, 2)).toEqual(['removed(over 30 kept)', 'saved'])
  })
})
