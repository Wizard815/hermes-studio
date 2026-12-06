import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { promisify } from 'node:util'
import { create as tarCreate, Parser as TarParser } from 'tar'
import { forgeConfig, forgeGitEnv, onForge, type ForgeConfig } from '../forge'
import { pullReference } from '../test-lab/templates'
import { LABEL_EXPIRES, LABEL_INSTANCE, LABEL_SANDBOX, SandboxDocker } from './docker'
import type { SandboxVm } from './vm'
import { SandboxHistory, type PreviousSandbox } from './history'
import { blockedOf, cleanRules, DEFAULT_RULES, hostList, EGRESS_ALIAS, EGRESS_CONF_DIR, EGRESS_IMAGE, EGRESS_LOG, parseAccessLog, proxyEnv, squidConfig, type EgressEntry, type EgressRules } from './egress'

/**
 * Throwaway containers on Studio's own machine (docs/sandbox.md): an agent makes one
 * from an image, runs commands in it, copies files and repos in and out, and removes
 * it, or Studio removes it when its time is up. Network: 'internet' (an internal network
 * whose only way out is the egress proxy, which checks and logs every call: egress.ts) or 'none'.
 */

const run = promisify(execFile)
const ID = /^[a-z0-9]{10}$/
const MAX_OUTPUT = 64 * 1024
const MAX_FILE = 1024 * 1024
const MAX_SANDBOXES = 8
const MAX_LOG_BYTES = 5 * 1024 * 1024
/** A chat's sandbox (`session`) idle this long is paused (stopped, files kept) until its next command. */
export const IDLE_PAUSE_MS = 30 * 60_000
/** A chat's sandbox may be kept up to this long after its last command. */
const MAX_KEEP_MINUTES = 30 * 24 * 60
/** /work is saved when a chat's sandbox is removed, if it is no bigger than this. */
const MAX_SAVE_BYTES = 256 * 1024 * 1024
/** A VM's /work goes out through sbx exec as base64: smaller, so it fits what Studio reads back. */
const MAX_VM_SAVE_BYTES = 2_900_000
const SESSION = /^[\w.:@\-]{1,200}$/
/** Sandboxes kept at once, paused ones included: past this, the chat sandbox unused longest is removed (its /work saved). */
export const MAX_KEPT = 30
const LABEL_ROLE = 'studio.sandbox.role'
const LABEL_OWNER = 'studio.sandbox.owner'
/** A repo a paired Studio sends in (put_archive), as base64: under Studio's 20 MB request limit. */
export const MAX_ARCHIVE_B64 = 19 * 1024 * 1024

/** Distros and toolchains by name (create's `distro`); any other image works by name too (`image`). */
export const DISTROS: Record<string, { image: string; label: string; install: string }> = {
  ubuntu: { image: 'ubuntu:24.04', label: 'Ubuntu 24.04 LTS', install: 'apt-get update && apt-get install -y' },
  debian: { image: 'debian:trixie-slim', label: 'Debian 13 (slim)', install: 'apt-get update && apt-get install -y' },
  fedora: { image: 'fedora:43', label: 'Fedora 43', install: 'dnf install -y' },
  rocky: { image: 'rockylinux/rockylinux:9', label: 'Rocky Linux 9 (RHEL-like)', install: 'dnf install -y' },
  alpine: { image: 'alpine:3.22', label: 'Alpine 3.22 (tiny, musl)', install: 'apk add' },
  arch: { image: 'archlinux:base', label: 'Arch Linux (rolling)', install: 'pacman -Sy --noconfirm' },
  opensuse: { image: 'opensuse/leap:15.6', label: 'openSUSE Leap 15.6', install: 'zypper -n install' },
  node: { image: 'node:24-bookworm', label: 'Node.js 24 on Debian 12', install: 'apt-get update && apt-get install -y' },
  python: { image: 'python:3.13-bookworm', label: 'Python 3.13 on Debian 12', install: 'apt-get update && apt-get install -y' },
  go: { image: 'golang:1.25-bookworm', label: 'Go 1.25 on Debian 12', install: 'apt-get update && apt-get install -y' },
}

export class SandboxError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

export interface SandboxInfo {
  id: string
  image: string
  imageId: string
  network: 'internet' | 'none'
  purpose: string
  createdAt: number
  expiresAt: number
  state: string
  repos: string[]
  /** Sites this sandbox may reach besides the allowlist (create's `allow`). */
  allow: string[]
  /** 'container' (Docker, the default) or 'vm' (a Docker Sandboxes microVM: vm.ts). */
  kind: SandboxKind
  /** The paired Studio this sandbox was lent to ('' when this Studio made it for itself). */
  owner: string
  /** The chat it belongs to ('' for one made by hand): kept between turns, paused when idle, /work saved when removed. */
  session: string
  /** Its last command (or when it was made). */
  lastUsedAt: number
}

export type SandboxKind = 'container' | 'vm'

/** Who is asking: this Studio's own agents, or a paired Studio it lends sandboxes to (peers.ts). */
export interface SandboxCaller {
  /** The paired Studio's id; '' or absent for this Studio itself. */
  owner?: string
  /** What this Studio lends that Studio: running sandboxes and memory per sandbox. */
  limits?: { max: number; memoryGb: number }
}

/** What this Studio can still make, for `where: "auto"` and paired Studios. */
export interface SandboxCapacity {
  kinds: SandboxKind[]
  running: number
  max: number
  free: number
  /** Why VMs can't be made here ('' when they can). */
  vm: string
}

export interface SandboxDeps {
  home: () => string
  docker: SandboxDocker
  /** Labels every sandbox of this Studio, so two Studios on one Docker never remove each other's. */
  instance: string
  now?: () => number
  forge?: ForgeConfig | null
  /** Docker Hub mirror ('' for none); default mirror.gcr.io. */
  mirror?: string
  githubToken?: () => Promise<string>
  /** Clones `url` (optionally at `ref`) into `dest` (tests). */
  clone?: (url: string, ref: string, dest: string) => Promise<void>
  /** VM sandboxes through Docker Sandboxes' sbx (vm.ts); absent: containers only. */
  vm?: SandboxVm
}

const str = (value: unknown, max = 4000) => (typeof value === 'string' ? value : value == null ? '' : String(value)).slice(0, max)

/** An absolute path inside the sandbox, without `..`. */
function sandboxPath(value: unknown): string {
  const path = str(value, 1000).trim()
  if (!path.startsWith('/')) throw new SandboxError('Give an absolute path inside the sandbox, e.g. /work/app.py')
  const clean = posix.normalize(path)
  if (clean.split('/').includes('..')) throw new SandboxError('Paths may not contain ..')
  return clean
}

function tail(text: string): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text) <= MAX_OUTPUT) return { text, truncated: false }
  return { text: text.slice(-MAX_OUTPUT), truncated: true }
}

type Indexed = SandboxInfo & { containerId: string; ip?: string; keepMinutes?: number }

export class SandboxService {
  constructor(private readonly deps: SandboxDeps) {}
  private egressReady: Promise<string> | null = null
  private historyStore: SandboxHistory | null = null
  /** Sandboxes with a command running now: never paused under it. */
  private readonly busy = new Map<string, number>()
  private isBusy(id: string) { return (this.busy.get(id) || 0) > 0 }
  /** What happened to each sandbox, kept after it is gone (history.ts). */
  get history(): SandboxHistory {
    return this.historyStore ??= new SandboxHistory(() => this.deps.home(), () => this.now())
  }
  private log(item: Pick<Indexed, 'id' | 'session' | 'owner' | 'kind'>, event: Parameters<SandboxHistory['add']>[0]['event'], extra: Record<string, unknown> = {}) {
    try { this.history.add({ sandbox: item.id, session: item.session || '', owner: item.owner || '', kind: item.kind || 'container', event, ...extra }) } catch { /* the log never stops the work */ }
  }

  private now() { return this.deps.now?.() ?? Date.now() }
  private indexFile() { return join(this.deps.home(), 'sandboxes.json') }

  private read(): Record<string, Indexed> {
    try { return JSON.parse(readFileSync(this.indexFile(), 'utf8')) } catch { return {} }
  }

  /** Read, change and write the index with no await in between, so concurrent calls never undo each other. */
  private change(fn: (index: Record<string, Indexed>) => void) {
    const index = this.read()
    fn(index)
    this.write(index)
    return index
  }

  private write(index: Record<string, Indexed>) {
    mkdirSync(this.deps.home(), { recursive: true })
    const tmp = `${this.indexFile()}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(index, null, 2))
    renameSync(tmp, this.indexFile())
  }

  private get(id: unknown, caller: SandboxCaller = {}) {
    const key = str(id, 40)
    const item = ID.test(key) ? this.read()[key] : undefined
    // A paired Studio sees only the sandboxes it made; this Studio sees all of them.
    if (!item || (caller.owner && item.owner !== caller.owner)) throw new SandboxError(`No sandbox ${key || '(none given)'}: list shows the ones that exist`, 404)
    return { ...item, kind: item.kind || 'container' as SandboxKind, owner: item.owner || '', session: item.session || '', lastUsedAt: item.lastUsedAt || item.createdAt }
  }

  private vm(): SandboxVm {
    const vm = this.deps.vm
    if (!vm?.available()) throw new SandboxError(vm?.reason() || 'VM sandboxes are not set up on this Studio (docs/sandbox.md#vm-sandboxes)', 503)
    return vm
  }

  private vmPrefix() { return `studio-vm-${this.deps.instance}-` }

  async capacity(): Promise<SandboxCapacity> {
    const running = (await this.list()).filter(item => item.state === 'running').length
    const vm = !this.deps.vm ? 'VM sandboxes are not set up on this Studio' : this.deps.vm.available() ? '' : this.deps.vm.reason()
    const kinds: SandboxKind[] = [...(this.deps.docker.available() ? ['container' as const] : []), ...(vm ? [] : ['vm' as const])]
    return { kinds, running, max: MAX_SANDBOXES, free: kinds.length ? Math.max(0, MAX_SANDBOXES - running) : 0, vm }
  }

  private requireDocker() {
    if (!this.deps.docker.available()) throw new SandboxError('Docker is not reachable: run the sandbox-docker sidecar and set STUDIO_SANDBOX_DOCKER_HOST (docs/sandbox.md)', 503)
  }

  async list(caller: SandboxCaller = {}): Promise<SandboxInfo[]> {
    const index = this.read()
    const live = this.deps.docker.available() ? await this.deps.docker.list(this.deps.instance).catch(() => []) : []
    const states = new Map(live.map(c => [c.Labels?.[LABEL_SANDBOX] || '', c.State || '']))
    const hasVms = Object.values(index).some(item => item.kind === 'vm')
    const vms = hasVms && this.deps.vm?.available() ? await this.deps.vm.list(this.vmPrefix()).catch(() => null) : null
    const state = (item: Indexed) => item.kind === 'vm'
      ? (vms ? vms.get(item.containerId) || 'gone' : 'unknown')
      : states.get(item.id) || 'gone'
    return Object.values(index).filter(item => !caller.owner || item.owner === caller.owner)
      .map(full => {
        const { containerId: _c, ip: _ip, ...item } = full
        const { keepMinutes: _k, ...shown } = item
        return { ...shown, allow: item.allow || [], kind: item.kind || 'container', owner: item.owner || '', session: item.session || '', lastUsedAt: item.lastUsedAt || item.createdAt, state: state(full) }
      })
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  async create(input: Record<string, unknown>, caller: SandboxCaller = {}): Promise<SandboxInfo> {
    const kind: SandboxKind = input.kind === 'vm' ? 'vm' : 'container'
    if (kind === 'vm') return this.createVm(input, caller)
    this.requireDocker()
    const distro = str(input.distro, 40).trim().toLowerCase()
    if (distro && !DISTROS[distro]) throw new SandboxError(`Unknown distro ${distro}: ${Object.keys(DISTROS).join(', ')}, or give any image`)
    const image = str(input.image, 300).trim() || (distro ? DISTROS[distro].image : '')
    if (!/^[\w][\w.\-/:@]{0,299}$/.test(image)) throw new SandboxError(`Give a distro (${Object.keys(DISTROS).join(', ')}) or an image, e.g. ubuntu:24.04`)
    const network = input.network === 'none' ? 'none' : 'internet'
    const allow = network === 'internet' ? hostList(input.allow).slice(0, 20) : []
    const refused = blockedOf(allow, this.egressRules().block)
    if (refused.length) throw new SandboxError(`${refused.join(', ')} ${refused.length > 1 ? 'are' : 'is'} on Studio's block list (AI APIs, model hubs): ask the person to change the rules on the Test Lab page`, 403)
    const session = cleanSession(input.session)
    const { minutes, memoryGb, cpus } = await this.limits(input, caller)
    if (!(await this.deps.docker.hasImage(image))) await this.pullImage(image)
    const id = randomBytes(5).toString('hex')
    const createdAt = this.now()
    const expiresAt = createdAt + minutes * 60_000
    // Internet goes only through the egress proxy: no route to the LAN, and every call is logged.
    if (network === 'internet') await this.ensureEgress()
    const containerId = await this.deps.docker.create({
      name: `studio-sandbox-${id}`, image, network: network === 'none' ? 'none' : this.egressNetwork(),
      labels: { [LABEL_SANDBOX]: id, [LABEL_INSTANCE]: this.deps.instance, [LABEL_EXPIRES]: String(expiresAt), ...(caller.owner ? { [LABEL_OWNER]: caller.owner } : {}) },
      memoryBytes: Math.round(memoryGb * 1024 ** 3), nanoCpus: Math.round(cpus * 1e9), pidsLimit: 4096,
      ...(network === 'internet' ? { env: proxyEnv() } : {}),
    })
    const ip = network === 'internet' ? await this.deps.docker.ipOn(containerId, this.egressNetwork()).catch(() => '') : ''
    const item: Indexed = { id, containerId, ip, image, imageId: await this.deps.docker.imageId(image).catch(() => ''), network, purpose: str(input.purpose, 300),
      createdAt, expiresAt, state: 'running', repos: [] as string[], allow, kind: 'container', owner: caller.owner || '',
      session, lastUsedAt: createdAt, ...(session ? { keepMinutes: minutes } : {}) }
    this.change(index => { index[id] = item })
    this.log(item, 'created')
    if (allow.length) await this.refreshEgress()
    const { containerId: _c, ip: _ip, keepMinutes: _k, ...out } = item
    return out
  }

  /** Lifetime and size, within this Studio's limits and, for a paired Studio, what it is lent. */
  private async limits(input: Record<string, unknown>, caller: SandboxCaller) {
    const lent = caller.owner ? caller.limits : undefined
    // A chat's sandbox is kept for days after its last command (paused when idle); others live a day at most.
    const minutes = Math.min(cleanSession(input.session) ? MAX_KEEP_MINUTES : 24 * 60, Math.max(5, Number(input.minutes) || 60))
    const memoryGb = Math.min(lent?.memoryGb ?? 32, 32, Math.max(0.25, Number(input.memoryGb) || 4))
    const cpus = Math.min(16, Math.max(0.5, Number(input.cpus) || 2))
    let all = await this.list()
    if (all.length >= MAX_KEPT) {
      // Too many kept (paused chat sandboxes add up): remove the paused chat sandbox unused longest, /work saved.
      const idle = all.filter(item => item.session && item.state !== 'running' && !this.isBusy(item.id)).sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0]
      if (idle) {
        await this.remove({ sandbox: idle.id, reason: `over ${MAX_KEPT} kept` }).catch(() => undefined)
        all = await this.list()
      }
    }
    const running = all.filter(item => item.state === 'running' || item.state === 'unknown')
    if (running.length >= MAX_SANDBOXES) throw new SandboxError(`${MAX_SANDBOXES} sandboxes are running already: remove one first`, 409)
    if (lent && running.filter(item => item.owner === caller.owner).length >= lent.max) {
      throw new SandboxError(`This Studio lends your Studio ${lent.max} sandbox${lent.max === 1 ? '' : 'es'} at a time: remove one first`, 409)
    }
    return { minutes, memoryGb, cpus }
  }

  /**
   * A microVM through sbx (vm.ts): its own kernel and its own Docker, so an agent may run Docker
   * and compose inside. Its network follows sbx's own policy (`sbx policy`), not Studio's proxy.
   */
  private async createVm(input: Record<string, unknown>, caller: SandboxCaller): Promise<SandboxInfo> {
    const vm = this.vm()
    if (input.network === 'none') throw new SandboxError('VM sandboxes use sbx\'s network policy and can\'t be cut off here: use a container sandbox for network: none')
    if (input.image || input.distro) throw new SandboxError('VM sandboxes start from sbx\'s own image (Ubuntu with Docker inside): leave out distro and image, and install what you need with exec')
    if (input.allow) throw new SandboxError('Extra sites for a VM sandbox are set on its host with `sbx policy allow network <host>`, not with allow')
    const session = cleanSession(input.session)
    const { minutes, memoryGb, cpus } = await this.limits(input, caller)
    const id = randomBytes(5).toString('hex')
    const name = `${this.vmPrefix()}${id}`
    const createdAt = this.now()
    try { await vm.create(name, { memoryGb, cpus }) } catch (error) {
      await vm.remove(name).catch(() => undefined)
      throw new SandboxError(`Could not make the VM: ${(error as Error).message}`, 502)
    }
    const item: Indexed = { id, containerId: name, image: 'sbx shell (microVM)', imageId: '', network: 'internet', purpose: str(input.purpose, 300),
      createdAt, expiresAt: createdAt + minutes * 60_000, state: 'running', repos: [], allow: [], kind: 'vm', owner: caller.owner || '',
      session, lastUsedAt: createdAt, ...(session ? { keepMinutes: minutes } : {}) }
    this.change(index => { index[id] = item })
    this.log(item, 'created')
    const { containerId: _c, ip: _ip, keepMinutes: _k, ...out } = item
    return out
  }

  /** Unpacks a tar into `dir` inside the sandbox (copy_repo, and repos a paired Studio cloned itself). */
  private async putTar(item: Indexed, dir: string, tar: Buffer) {
    if (item.kind === 'vm') {
      const done = await this.vm().exec(item.containerId, `mkdir -p '${dir.replace(/'/g, `'\\''`)}' && tar -x -C '${dir.replace(/'/g, `'\\''`)}'`, { workdir: '/', timeoutSeconds: 600, stdin: tar })
      if (done.exitCode !== 0) throw new SandboxError(`Could not copy into the VM: ${done.output.trim().slice(-300)}`, 502)
      return
    }
    await this.startIfStopped(item)
    this.touch(item)
    await this.deps.docker.exec(item.containerId, `mkdir -p '${dir.replace(/'/g, `'\\''`)}'`, { workdir: '/', timeoutSeconds: 30 })
    await this.deps.docker.putArchive(item.containerId, dir, tar)
  }

  /** A tar (base64) from a paired Studio, unpacked into `path` (default /work). */
  async putArchive(input: Record<string, unknown>, caller: SandboxCaller = {}) {
    const item = this.get(input.sandbox, caller)
    if (item.kind === 'container') this.requireDocker()
    const dir = input.path ? sandboxPath(input.path) : '/work'
    const raw = str(input.tar, MAX_ARCHIVE_B64 + 1)
    if (raw.length > MAX_ARCHIVE_B64) throw new SandboxError('That is more than 14 MB of files: copy less, or clone it inside the sandbox with exec', 413)
    const tar = Buffer.from(raw, 'base64')
    if (!tar.length) throw new SandboxError('Give the files as a base64 tar')
    await this.putTar(item, dir, tar)
    const repo = str(input.repo, 500)
    if (repo) this.change(index => { if (index[item.id]) index[item.id].repos = [...new Set([...(index[item.id].repos || []), repo])] })
    return { sandbox: item.id, path: dir, bytes: tar.length }
  }

  /** Docker Hub images come through the mirror first (Docker Hub's pull limit), then Docker Hub. */
  private async pullImage(image: string) {
    const mirror = this.deps.mirror ?? 'mirror.gcr.io'
    const { from, fallback } = pullReference(image, mirror)
    try {
      await this.deps.docker.pull(from)
      if (fallback) await this.deps.docker.tag(from, image)
    } catch (first) {
      if (!fallback) throw new SandboxError(`Could not pull ${image}: ${(first as Error).message}`, 502)
      try { await this.deps.docker.pull(image) } catch (error) {
        throw new SandboxError(`Could not pull ${image} (from ${mirror} or Docker Hub): ${(error as Error).message}`, 502)
      }
    }
  }

  async exec(input: Record<string, unknown>, caller: SandboxCaller = {}) {
    const item = this.get(input.sandbox, caller)
    if (item.kind === 'container') this.requireDocker()
    const command = str(input.command, 20_000)
    if (!command.trim()) throw new SandboxError('Give the command to run')
    const timeoutSeconds = Math.min(3600, Math.max(1, Number(input.timeoutSeconds) || 300))
    const workdir = input.workdir ? sandboxPath(input.workdir) : '/work'
    const started = this.now()
    this.busy.set(item.id, (this.busy.get(item.id) || 0) + 1)
    let result: { exitCode: number; output: string }
    try {
      this.touch(item)
      // A paused container starts again on its next command (sbx exec starts a stopped VM itself).
      if (item.kind === 'container') await this.startIfStopped(item, caller)
      result = item.kind === 'vm'
        ? await this.vm().exec(item.containerId, command, { workdir, timeoutSeconds })
        : await this.deps.docker.exec(item.containerId, command, { workdir, timeoutSeconds })
    } finally {
      const left = (this.busy.get(item.id) || 1) - 1
      if (left > 0) this.busy.set(item.id, left)
      else this.busy.delete(item.id)
    }
    // sbx exits 125 when it can't run the command, e.g. the VM was removed outside Studio.
    if (item.kind === 'vm' && result.exitCode === 125 && /not found|no such|does not exist/i.test(result.output)) {
      this.forget(item, 'VM gone')
      throw new SandboxError(`Sandbox ${item.id} is gone (its VM was removed): make a new one`, 404)
    }
    this.touch(item)
    // `label`: shown in the history next to the full script (the agent backend sends the model's own command).
    // The real command is always kept: a label can't hide what ran.
    const label = str(input.label, 500).trim()
    this.log(item, 'exec', { command, ...(label && label !== command ? { label } : {}), exitCode: result.exitCode, ms: this.now() - started })
    const out = tail(result.output)
    return { sandbox: item.id, exitCode: result.exitCode, timedOut: result.exitCode === 137 && this.now() - started >= timeoutSeconds * 1000 - 500,
      output: out.text, truncated: out.truncated }
  }

  async writeFile(input: Record<string, unknown>, caller: SandboxCaller = {}) {
    const item = this.get(input.sandbox, caller)
    if (item.kind === 'container') this.requireDocker()
    const path = sandboxPath(input.path)
    const content = typeof input.content === 'string' ? input.content : ''
    if (Buffer.byteLength(content) > MAX_FILE) throw new SandboxError('Files written this way are 1 MB at most: copy a repo in instead')
    const dir = await mkdtemp(join(tmpdir(), 'studio-sandbox-put-'))
    try {
      await writeFile(join(dir, posix.basename(path)), content)
      await this.putTar(item, posix.dirname(path), await pack(dir, [posix.basename(path)]))
    } finally { await rm(dir, { recursive: true, force: true }) }
    return { sandbox: item.id, path, bytes: Buffer.byteLength(content) }
  }

  async readFile(input: Record<string, unknown>, caller: SandboxCaller = {}) {
    const item = this.get(input.sandbox, caller)
    const path = sandboxPath(input.path)
    if (item.kind === 'vm') return this.readVmFile(item, path)
    this.requireDocker()
    let entry = await firstEntry(await this.deps.docker.getArchive(item.containerId, path))
    if (entry.type === 'SymbolicLink') {
      // e.g. /etc/os-release: read what the link points at, inside the sandbox
      const real = (await this.deps.docker.exec(item.containerId, `readlink -f '${path.replace(/'/g, `'\\''`)}'`, { workdir: '/', timeoutSeconds: 10 })).output.trim()
      if (real.startsWith('/')) entry = await firstEntry(await this.deps.docker.getArchive(item.containerId, real))
    }
    if (entry.type === 'Directory') throw new SandboxError(`${path} is a folder: run ls with exec instead`)
    const file = entry.data
    if (!file) throw new SandboxError(`${path} is not a regular file (${entry.type})`)
    if (file.length > MAX_FILE) return { sandbox: item.id, path, bytes: file.length, content: file.subarray(0, MAX_FILE).toString('utf8'), truncated: true }
    return { sandbox: item.id, path, bytes: file.length, content: file.toString('utf8'), truncated: false }
  }

  private async readVmFile(item: Indexed, path: string) {
    const q = `'${path.replace(/'/g, `'\\''`)}'`
    // Size first, then at most 1 MB as base64, so binary files come back whole.
    const done = await this.vm().exec(item.containerId, `if [ -d ${q} ]; then echo DIR; exit 3; fi; [ -f ${q} ] || { echo MISSING; exit 4; }; wc -c < ${q}; head -c ${MAX_FILE} ${q} | base64 | tr -d '\\n'`, { workdir: '/', timeoutSeconds: 60 })
    if (done.exitCode === 3) throw new SandboxError(`${path} is a folder: run ls with exec instead`)
    if (done.exitCode !== 0) throw new SandboxError(`${path} is not a regular file in the sandbox`, 404)
    const [size, data = ''] = done.output.trim().split('\n')
    const file = Buffer.from(data, 'base64')
    const bytes = Number(size) || file.length
    return { sandbox: item.id, path, bytes, content: file.toString('utf8'), truncated: bytes > MAX_FILE }
  }

  /** Clones a repo the way copy_repo does and packs it, so a paired Studio's sandbox gets it without this Studio's login going there. */
  async packRepo(input: Record<string, unknown>): Promise<{ name: string; url: string; tar: Buffer }> {
    const url = str(input.repo, 500).trim()
    const ref = str(input.ref, 200).trim()
    if (!/^(https?:\/\/|git@|ssh:\/\/)[^\s]+$/.test(url) || url.startsWith('-')) throw new SandboxError('Give the repo as a git URL (GitHub or your forge)')
    if (ref && !/^[\w./-]+$/.test(ref)) throw new SandboxError('ref: a branch, tag or commit name')
    const name = (url.replace(/\.git$/, '').split(/[/:]/).filter(Boolean).at(-1) || 'repo').replace(/[^\w.-]/g, '-')
    const dir = await mkdtemp(join(tmpdir(), 'studio-sandbox-repo-'))
    try {
      await (this.deps.clone || ((u, r, d) => this.clone(u, r, d)))(url, ref, join(dir, name))
      return { name, url, tar: await pack(dir, [name]) }
    } finally { await rm(dir, { recursive: true, force: true }) }
  }

  /** Clones a GitHub or forge repo on Studio's machine (with the right token) and copies it to /work/<name>. */
  async copyRepo(input: Record<string, unknown>, caller: SandboxCaller = {}) {
    // A paired Studio never gets this Studio's git login: it clones on its own side (put_archive).
    if (caller.owner) throw new SandboxError('Paired Studios copy repos in with put_archive, cloned with their own login', 403)
    const item = this.get(input.sandbox)
    if (item.kind === 'container') this.requireDocker()
    const { name, url, tar } = await this.packRepo(input)
    await this.putTar(item, '/work', tar)
    this.change(index => { if (index[item.id]) index[item.id].repos = [...new Set([...(index[item.id].repos || []), url])] })
    return { sandbox: item.id, repo: url, path: `/work/${name}` }
  }

  private async clone(url: string, ref: string, dest: string) {
    const forge = this.deps.forge !== undefined ? this.deps.forge : forgeConfig()
    let auth: Record<string, string> = {}
    let secret = ''
    if (onForge(url, forge)) { auth = forgeGitEnv(forge); secret = forge?.token || '' }
    else if (/^https:\/\/github\.com\//i.test(url)) {
      const repoPack = await import('../repo-pack')
      const token = this.deps.githubToken ? await this.deps.githubToken() : await repoPack.githubToken()
      if (token) { auth = repoPack.githubGitEnv(token); secret = token }
    }
    await mkdir(dirname(dest), { recursive: true })
    try {
      await run('git', ['clone', ...(ref ? [] : ['--depth', '50']), '--', url, dest], { timeout: 10 * 60_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ...auth, GIT_TERMINAL_PROMPT: '0' } })
      if (ref) await run('git', ['-C', dest, 'checkout', '--quiet', ref], { timeout: 60_000 })
    } catch (error: any) {
      let reason = String(error?.stderr || error?.message || error).trim().split('\n').filter(Boolean).at(-1) || 'git clone failed'
      if (secret) reason = reason.split(secret).join('****')
      throw new SandboxError(`Could not clone ${url}: ${reason}`, 422)
    }
  }

  async extend(input: Record<string, unknown>, caller: SandboxCaller = {}) {
    const item = this.get(input.sandbox, caller)
    const minutes = Math.min(24 * 60, Math.max(5, Number(input.minutes) || 60))
    let expiresAt = 0
    this.change(index => {
      if (!index[item.id]) return
      index[item.id].expiresAt = expiresAt = Math.max(index[item.id].expiresAt, this.now()) + minutes * 60_000
    })
    return { sandbox: item.id, expiresAt }
  }

  async remove(input: Record<string, unknown>, caller: SandboxCaller = {}) {
    const item = this.get(input.sandbox, caller)
    if (item.session) await this.saveWork(item)
    if (item.kind === 'vm') await this.vm().remove(item.containerId)
    else if (this.deps.docker.available()) await this.deps.docker.remove(item.containerId, this.deps.instance)
    this.change(index => { delete index[item.id] })
    this.log(item, 'removed', { reason: str(input.reason, 80) || 'removed' })
    // Its address may go to the next sandbox: take its extra sites back.
    if (item.allow?.length) await this.refreshEgress().catch(() => undefined)
    return { sandbox: item.id, removed: true }
  }

  /** Removes sandboxes whose time is up, and forgets ones whose container is gone. */
  async sweep(): Promise<string[]> {
    const vmsGone = await this.sweepVms()
    if (!this.deps.docker.available()) return vmsGone
    // Before removing anything, so the log still knows which sandbox each address was.
    await this.collectEgress().catch(() => 0)
    const known = Object.fromEntries(Object.entries(this.read()).filter(([, item]) => item.kind !== 'vm'))
    const removed: string[] = [...vmsGone]
    const live = await this.deps.docker.list(this.deps.instance)
    for (const container of live) {
      const id = container.Labels?.[LABEL_SANDBOX] || ''
      const item = known[id]
      const expires = item?.expiresAt ?? Number(container.Labels?.[LABEL_EXPIRES] || 0)
      if (expires <= this.now()) {
        if (item?.session) await this.saveWork(item)
        await this.deps.docker.remove(container.Id, this.deps.instance).catch(() => false)
        removed.push(id)
        if (item) this.log(item, 'removed', { reason: 'expired' })
      } else if (item?.session && container.State === 'running' && !this.isBusy(id) && (item.lastUsedAt || item.createdAt) < this.now() - IDLE_PAUSE_MS) {
        // Idle chat sandbox: stop it (files kept) so it holds no CPU or memory until its next command.
        await this.pauseItem(item, 'idle').catch(() => undefined)
      }
    }
    try { this.history.prune() } catch { /* best effort */ }
    const liveIds = new Set(live.map(c => c.Labels?.[LABEL_SANDBOX]))
    // A sandbox made while this ran isn't in `live` yet: forget a missing one only when it is older
    // than a minute or Docker says its container is gone.
    const fresh = this.now() - 60_000
    const gone = new Set<string>()
    for (const [id, item] of Object.entries(known)) {
      if (liveIds.has(id) || removed.includes(id)) continue
      if (item.createdAt < fresh || (await this.deps.docker.inspect(item.containerId).catch(() => undefined)) === null) gone.add(id)
    }
    const hadSites = [...removed, ...gone].some(id => known[id]?.allow?.length)
    this.change(index => { for (const id of [...removed, ...gone]) delete index[id] })
    if (hadSites) await this.refreshEgress().catch(() => undefined)
    return removed
  }

  /** VMs whose time is up are removed; ones sbx no longer has are forgotten. */
  private async sweepVms(): Promise<string[]> {
    const vms = Object.values(this.read()).filter(item => item.kind === 'vm')
    if (!vms.length || !this.deps.vm?.available()) return []
    const live = await this.deps.vm.list(this.vmPrefix()).catch(() => null)
    if (!live) return []
    const removed: string[] = []
    const gone: string[] = []
    for (const item of vms) {
      if (!live.has(item.containerId)) { if (item.createdAt < this.now() - 60_000) gone.push(item.id); continue }
      if (item.expiresAt <= this.now()) {
        if (item.session) await this.saveWork(item)
        await this.deps.vm.remove(item.containerId).then(() => { removed.push(item.id); this.log(item, 'removed', { reason: 'expired' }) }, () => undefined)
      } else if (item.session && live.get(item.containerId) === 'running' && !this.isBusy(item.id) && (item.lastUsedAt || item.createdAt) < this.now() - IDLE_PAUSE_MS) {
        await this.pauseItem(item, 'idle').catch(() => undefined)
      }
    }
    // A VM sbx has that Studio no longer knows (made, then Studio's index lost) is left alone: sbx ls shows it.
    this.change(index => { for (const id of [...removed, ...gone]) delete index[id] })
    return removed
  }

  private egressNetwork() { return `studio-sandbox-net-${this.deps.instance}` }
  private egressName() { return `studio-sandbox-egress-${this.deps.instance}` }
  private rulesFile() { return join(this.deps.home(), 'egress.json') }
  private logFile() { return join(this.deps.home(), 'egress.jsonl') }

  /** What sandboxes with internet may reach (Settings on the Sandboxes card; default: the allowlist). */
  egressRules(): EgressRules {
    try { return cleanRules(JSON.parse(readFileSync(this.rulesFile(), 'utf8'))) } catch { return cleanRules(DEFAULT_RULES) }
  }

  async setEgressRules(input: Record<string, unknown>): Promise<EgressRules> {
    // reset: the default lists (they grow with Studio; saved rules keep the lists they had)
    const rules = input.reset ? cleanRules(DEFAULT_RULES) : cleanRules(input as Partial<Record<keyof EgressRules, unknown>>, this.egressRules())
    mkdirSync(this.deps.home(), { recursive: true })
    writeFileSync(this.rulesFile(), JSON.stringify(rules, null, 2))
    // A running proxy takes the new rules at once; otherwise the next sandbox with internet starts it with them.
    await this.refreshEgress()
    return rules
  }

  private sandboxSites() {
    return Object.values(this.read()).filter(item => item.allow?.length && item.ip).map(item => ({ id: item.id, ip: item.ip!, hosts: item.allow }))
  }

  /** Gives a running proxy the current rules and every sandbox's own sites. */
  private async refreshEgress() {
    const proxy = this.deps.docker.available() ? await this.deps.docker.inspect(this.egressName()).catch(() => null) : null
    if (!proxy?.State?.Running) return
    await this.writeSquidConfig(String(proxy.Id), this.egressRules())
    const done = await this.deps.docker.exec(String(proxy.Id), `squid -k reconfigure -f ${EGRESS_CONF_DIR}/squid.conf`, { workdir: '/', timeoutSeconds: 30 })
    if (done.exitCode !== 0) throw new SandboxError(`The proxy did not take the new rules: ${done.output.trim().slice(-300)}`, 502)
  }

  private async writeSquidConfig(containerId: string, rules: EgressRules) {
    const dir = await mkdtemp(join(tmpdir(), 'studio-sandbox-egress-'))
    try {
      await mkdir(join(dir, 'studio'))
      await writeFile(join(dir, 'studio', 'squid.conf'), squidConfig(rules, this.sandboxSites()))
      await this.deps.docker.putArchive(containerId, posix.dirname(EGRESS_CONF_DIR), await pack(dir, ['studio']))
    } finally { await rm(dir, { recursive: true, force: true }) }
  }

  /** The internal network and its proxy, made once and shared by every sandbox with internet. */
  private ensureEgress(): Promise<string> {
    this.egressReady ??= this.startEgress().catch(error => { this.egressReady = null; throw error })
    return this.egressReady
  }

  private async startEgress(): Promise<string> {
    const docker = this.deps.docker
    const labels = { [LABEL_INSTANCE]: this.deps.instance, [LABEL_ROLE]: 'egress' }
    await docker.ensureNetwork(this.egressNetwork(), labels, true)
    let proxy = await docker.inspect(this.egressName())
    if (!proxy) {
      if (!(await docker.hasImage(EGRESS_IMAGE))) await this.pullImage(EGRESS_IMAGE)
      const id = await docker.createContainer(this.egressName(), {
        Image: EGRESS_IMAGE, Labels: labels, Cmd: ['-f', `${EGRESS_CONF_DIR}/squid.conf`, '-NYC'],
        HostConfig: { NetworkMode: 'bridge', RestartPolicy: { Name: 'unless-stopped' }, Memory: 256 * 1024 ** 2, PidsLimit: 512, Binds: [] },
      })
      await this.writeSquidConfig(id, this.egressRules())
      await docker.connect(this.egressNetwork(), id, [EGRESS_ALIAS])
      proxy = { Id: id, State: { Running: false } }
    }
    if (!proxy.State?.Running) await docker.start(String(proxy.Id))
    return String(proxy.Id)
  }

  /** Moves new lines of the proxy's log into egress.jsonl, naming the sandbox each came from. */
  async collectEgress(): Promise<number> {
    if (!this.deps.docker.available()) return 0
    const proxy = await this.deps.docker.inspect(this.egressName()).catch(() => null)
    if (!proxy?.State?.Running) return 0
    const raw = await this.deps.docker.exec(String(proxy.Id), `tail -n 5000 ${EGRESS_LOG} 2>/dev/null || true`, { workdir: '/', timeoutSeconds: 30 })
    const byIp = new Map(Object.values(this.read()).filter(item => item.ip).map(item => [item.ip!, item.id]))
    const stateFile = join(this.deps.home(), 'egress-state.json')
    let last = 0
    try { last = Number(JSON.parse(readFileSync(stateFile, 'utf8')).last) || 0 } catch { /* first run */ }
    const fresh = parseAccessLog(raw.output, ip => byIp.get(ip) || '').filter(entry => entry.time > last)
    if (!fresh.length) return 0
    mkdirSync(this.deps.home(), { recursive: true })
    try {
      if (statSync(this.logFile()).size > MAX_LOG_BYTES) {
        const kept = readFileSync(this.logFile(), 'utf8').split('\n').filter(Boolean)
        writeFileSync(this.logFile(), kept.slice(Math.floor(kept.length / 2)).join('\n') + '\n')
      }
    } catch { /* no log yet */ }
    appendFileSync(this.logFile(), fresh.map(entry => JSON.stringify(entry)).join('\n') + '\n')
    writeFileSync(stateFile, JSON.stringify({ last: fresh.at(-1)!.time }))
    return fresh.length
  }

  /** Calls sandboxes made through the proxy, newest first: all, one sandbox's, or only refused ones. */
  async networkLog(input: Record<string, unknown> = {}, caller: SandboxCaller = {}) {
    await this.collectEgress().catch(() => 0)
    const sandbox = str(input.sandbox, 40)
    if (caller.owner && sandbox) this.get(sandbox, caller)
    const mine = caller.owner ? new Set(Object.values(this.read()).filter(item => item.owner === caller.owner).map(item => item.id)) : null
    const limit = Math.min(500, Math.max(1, Number(input.limit) || 100))
    let entries: EgressEntry[] = []
    try {
      entries = readFileSync(this.logFile(), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as EgressEntry)
    } catch { /* nothing logged yet */ }
    const picked = entries.filter(entry => (!mine || mine.has(entry.sandbox)) && (!sandbox || entry.sandbox === sandbox) && (!input.blocked || !entry.allowed)).reverse().slice(0, limit)
    return { rules: this.egressRules(), calls: picked }
  }

  /** Last command now; a chat's sandbox is kept `keepMinutes` past it. */
  private touch(item: Indexed) {
    const now = this.now()
    this.change(index => {
      const it = index[item.id]
      if (!it) return
      it.lastUsedAt = now
      if (it.session && it.keepMinutes) it.expiresAt = Math.max(it.expiresAt, now + it.keepMinutes * 60_000)
    })
  }

  /** Starts a paused container again (its address on the proxy network may change). Returns whether it was stopped. */
  private async startIfStopped(item: Indexed, caller: SandboxCaller = {}): Promise<boolean> {
    this.requireDocker()
    const info = await this.deps.docker.inspect(item.containerId)
    if (!info) throw new SandboxError(`Sandbox ${item.id} is gone (its container was removed): make a new one`, 404)
    if (info.State?.Running) return false
    await this.makeRoom(item, caller)
    await this.deps.docker.start(item.containerId)
    if (item.network === 'internet') {
      const ip = await this.deps.docker.ipOn(item.containerId, this.egressNetwork()).catch(() => '')
      this.change(index => { if (index[item.id]) index[item.id].ip = ip })
      if (item.allow?.length) await this.refreshEgress().catch(() => undefined)
    }
    this.log(item, 'resumed')
    return true
  }

  /**
   * Starting a paused sandbox counts against the same limits as making one: when they are reached,
   * the chat sandbox (same owner, for a lent cap) idle longest is paused first; else the start is refused.
   */
  private async makeRoom(item: Indexed, caller: SandboxCaller) {
    const lent = caller.owner ? caller.limits : undefined
    const running = (await this.list()).filter(box => box.id !== item.id && (box.state === 'running' || box.state === 'unknown'))
    const full = (boxes: SandboxInfo[], max: number) => boxes.length >= max
    const mine = running.filter(box => box.owner === (item.owner || ''))
    const overAll = full(running, MAX_SANDBOXES)
    const overLent = !!lent && full(mine, lent.max)
    if (!overAll && !overLent) return
    const pool = (overLent ? mine : running).filter(box => box.session && !this.isBusy(box.id) && box.lastUsedAt < this.now() - 60_000)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt)
    const oldest = pool[0]
    if (!oldest) {
      throw new SandboxError(overLent
        ? `This Studio lends your Studio ${lent!.max} running sandbox${lent!.max === 1 ? '' : 'es'} at a time: remove or pause one first`
        : `${MAX_SANDBOXES} sandboxes are running already: remove or pause one first`, 409)
    }
    await this.pauseItem(this.read()[oldest.id], 'making room')
  }

  /** Stops it (files kept), and gives its proxy address back so the next sandbox there doesn't get its extra sites. */
  private async pauseItem(item: Indexed, reason: string) {
    if (item.kind === 'vm') await this.vm().stop(item.containerId)
    else { this.requireDocker(); await this.deps.docker.stop(item.containerId, this.deps.instance) }
    if (item.ip) {
      this.change(index => { if (index[item.id]) index[item.id].ip = '' })
      if (item.allow?.length) await this.refreshEgress().catch(() => undefined)
    }
    this.log(item, 'paused', { reason })
  }

  /** The chat's sandbox, if it still has one (started again when paused); `{ sandbox: null }` when not. */
  async attach(input: Record<string, unknown>, caller: SandboxCaller = {}) {
    const session = cleanSession(input.session)
    if (!session) throw new SandboxError('Give the session (the chat) whose sandbox to find')
    const owner = caller.owner || ''
    const found = Object.values(this.read()).filter(item => item.session === session && (item.owner || '') === owner).sort((a, b) => b.createdAt - a.createdAt)[0]
    if (!found) return { sandbox: null }
    const item = this.get(found.id, caller)
    let resumed = false
    if (item.kind === 'container') {
      try { resumed = await this.startIfStopped(item, caller) } catch (error) {
        if ((error as SandboxError).status !== 404) throw error
        this.forget(item, 'container gone')
        return { sandbox: null }
      }
    }
    const shown = (await this.list(caller)).find(box => box.id === item.id) || null
    if (item.kind === 'vm' && shown?.state === 'gone') { this.forget(item, 'VM gone'); return { sandbox: null } }
    // A paused VM starts on its next exec (sbx exec does).
    if (item.kind === 'vm' && shown && shown.state !== 'running' && shown.state !== 'unknown') resumed = true
    // `resumed`: it was paused, so programs that were running in it (servers, jobs) have stopped.
    return { sandbox: shown, ...(resumed ? { resumed: true } : {}) }
  }

  /** Drops a sandbox whose container or VM is gone from under Studio. */
  private forget(item: Indexed, reason: string) {
    this.change(index => { delete index[item.id] })
    this.log(item, 'removed', { reason })
  }

  /** Stops the sandbox without removing it: files and installs stay, it holds no CPU or memory. */
  async pause(input: Record<string, unknown>, caller: SandboxCaller = {}) {
    const item = this.get(input.sandbox, caller)
    if (this.isBusy(item.id)) throw new SandboxError(`Sandbox ${item.id} is running a command: pause it when that ends`, 409)
    await this.pauseItem(this.read()[item.id], str(input.reason, 80) || 'paused')
    return { sandbox: item.id, paused: true }
  }

  /** Copies /work of a chat's sandbox to Studio before it is removed, for the chat's next sandbox. */
  private async saveWork(item: Indexed): Promise<void> {
    try {
      let tar: Buffer
      if (item.kind === 'vm') {
        if (!this.deps.vm?.available()) return
        const done = await this.deps.vm.exec(item.containerId, `n=$(tar -C / -cf - work 2>/dev/null | wc -c); if [ "$n" -gt ${MAX_VM_SAVE_BYTES} ]; then echo "BIG $n"; exit 5; fi; tar -C / -cf - work 2>/dev/null | base64 | tr -d '\\n'`, { workdir: '/', timeoutSeconds: 300 })
        if (done.exitCode === 5) { this.log(item, 'not_saved', { reason: `/work is ${done.output.trim().split(' ')[1] || 'over 2.9 MB'} bytes: VMs save up to 2.9 MB` }); return }
        if (done.exitCode !== 0) throw new Error(done.output.trim().slice(-200))
        tar = Buffer.from(done.output.trim(), 'base64')
      } else {
        if (!this.deps.docker.available()) return
        tar = await this.deps.docker.getArchive(item.containerId, '/work')
      }
      if (tar.length > MAX_SAVE_BYTES) { this.log(item, 'not_saved', { reason: `/work is ${tar.length} bytes: over 256 MB`, bytes: tar.length }); return }
      this.history.save({ session: item.session, owner: item.owner || '', sandbox: item.id }, tar)
      this.log(item, 'saved', { bytes: tar.length })
    } catch (error) {
      this.log(item, 'not_saved', { reason: String((error as Error).message || error).slice(0, 200) })
    }
  }

  /** A chat's new sandbox: its /work back from the saved copy, and what the old one was. */
  private async carryOver(sandbox: SandboxInfo, caller: SandboxCaller): Promise<PreviousSandbox | null> {
    const owner = caller.owner || ''
    const before = this.history.previous(sandbox.session, owner, sandbox.id)
    const saved = this.history.load(sandbox.session, owner)
    let restored: PreviousSandbox['restored'] = null
    if (saved) {
      try {
        await this.putTar(this.read()[sandbox.id], '/', saved.tar)
        restored = { savedAt: saved.meta.savedAt, bytes: saved.meta.bytes }
        this.log({ ...sandbox }, 'restored', { bytes: saved.meta.bytes, reason: `from ${saved.meta.sandbox}` })
      } catch (error) {
        this.log({ ...sandbox }, 'not_saved', { reason: `could not restore /work: ${String((error as Error).message).slice(0, 160)}` })
      }
    }
    if (!before && !restored) return null
    return { sandbox: before?.sandbox || saved?.meta.sandbox || '', createdAt: before?.createdAt || 0, removedAt: before?.removedAt || saved?.meta.savedAt || 0,
      reason: before?.reason || 'removed', commands: before?.commands || [], restored }
  }

  /** What happened to sandboxes, newest first: all, one sandbox's or one chat's. A paired Studio sees only its own. */
  historyOf(input: Record<string, unknown>, caller: SandboxCaller = {}) {
    return { events: this.history.list({ owner: caller.owner ? caller.owner : undefined, sandbox: str(input.sandbox, 40) || undefined,
      session: cleanSession(input.session) || undefined, limit: Number(input.limit) || 200 }) }
  }

  /** The agent tool: one entry point per action (bin/ekko-studio-mcp.mjs, ekko_studio_use_sandbox). */
  async tool(action: string, input: Record<string, unknown>, caller: SandboxCaller = {}) {
    switch (action) {
      case 'list': return { sandboxes: await this.list(caller), distros: DISTROS }
      case 'create': {
        const sandbox = await this.create(input, caller)
        const previous = sandbox.session ? await this.carryOver(sandbox, caller) : null
        return previous ? { sandbox, previous } : { sandbox }
      }
      case 'attach': return this.attach(input, caller)
      case 'pause': return this.pause(input, caller)
      case 'history': return this.historyOf(input, caller)
      case 'exec': return this.exec(input, caller)
      case 'write_file': return this.writeFile(input, caller)
      case 'read_file': return this.readFile(input, caller)
      case 'copy_repo': return this.copyRepo(input, caller)
      case 'put_archive': return this.putArchive(input, caller)
      case 'extend': return this.extend(input, caller)
      case 'remove': return this.remove(input, caller)
      case 'network_log': return this.networkLog(input, caller)
      case 'capacity': return this.capacity()
      default: throw new SandboxError(`Unknown sandbox action ${action}: list, create, attach, exec, write_file, read_file, copy_repo, extend, pause, remove, history, network_log or capacity`)
    }
  }
}

function cleanSession(value: unknown): string {
  const session = str(value, 200).trim()
  return SESSION.test(session) ? session : ''
}

async function pack(cwd: string, entries: string[]): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of tarCreate({ cwd, portable: true }, entries) as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

/** The tar's first entry: its type and, for a regular file, its bytes. */
function firstEntry(tar: Buffer): Promise<{ type: string; data: Buffer | null }> {
  return new Promise((resolve, reject) => {
    let first: { type: string; data: Buffer | null } | null = null
    const parser = new TarParser({
      onReadEntry: (entry: any) => {
        if (first) { entry.resume(); return }
        first = { type: String(entry.type), data: null }
        if (entry.type !== 'File') { entry.resume(); return }
        const chunks: Buffer[] = []
        const mine = first
        entry.on('data', (chunk: Buffer) => chunks.push(chunk))
        entry.on('end', () => { mine.data = Buffer.concat(chunks) })
      },
    } as any)
    parser.on('end', () => resolve(first || { type: 'none', data: null }))
    parser.on('error', reject)
    parser.end(tar)
  })
}

