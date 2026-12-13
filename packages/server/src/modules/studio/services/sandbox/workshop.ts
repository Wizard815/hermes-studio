import { posix } from 'node:path'
import { DISTROS, SandboxError, type SandboxCapacity } from './service'

/**
 * Workshop (Wizard815/workshop) as one more place for sandboxes (docs/sandbox.md#on-workshop).
 * A Workshop workspace is a container that stays up and is paused when quiet, so it fits a
 * Studio sandbox: create, exec, files, copy_repo and remove map onto Workshop's `/api`.
 *
 * Workshop's own limits for Studio's key decide how many and how big. Sandboxes there have no
 * network unless the request says `network: "internet"` (and Workshop's limits for Studio allow
 * it): Workshop's "network on" has no egress filter, so it reaches the LAN, not just the internet.
 * Studio's Workshop key stays on Studio: the sandbox never sees it.
 */

export const WORKSHOP_PLACE = 'workshop'
export const WORKSHOP_LABEL = 'Workshop'

export type WorkshopFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string | Buffer }) =>
  Promise<{ status: number; text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> }>

export interface WorkshopConfig { url: string; key: string }

/** STUDIO_WORKSHOP_URL and STUDIO_WORKSHOP_KEY (the `hermes` key Workshop made for Studio). */
export function workshopConfigFromEnv(env: NodeJS.ProcessEnv = process.env): WorkshopConfig | null {
  const url = String(env.STUDIO_WORKSHOP_URL || '').trim().replace(/\/+$/, '')
  const key = String(env.STUDIO_WORKSHOP_KEY || '').trim()
  if (!url || !key || !/^https?:\/\/[^\s]+$/.test(url)) return null
  return { url, key }
}

const ACTIVE = new Set(['queued', 'starting', 'running', 'ready', 'paused'])
const RUN_ID = /^[\w-]{6,40}$/
const MAX_FILE = 1024 * 1024
const str = (value: unknown, max = 200) => (typeof value === 'string' ? value : value == null ? '' : String(value)).trim().slice(0, max)
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

/** `/work/a/b.txt` → `a/b.txt`; Workshop reads and writes files only under /work. */
function workRel(path: unknown): string {
  const value = posix.normalize(str(path, 1000) || '/')
  if (value !== '/work' && !value.startsWith('/work/')) throw new SandboxError('Workshop sandboxes take files only under /work: use exec to move them elsewhere')
  const rel = value.slice('/work/'.length)
  if (!rel || rel.split('/').includes('..')) throw new SandboxError('Give a file path under /work, like /work/notes.txt')
  return rel
}

export class WorkshopSandboxes {
  constructor(private readonly deps: { config: () => WorkshopConfig | null; fetch?: WorkshopFetch; now?: () => number }) {}

  on(): boolean { return !!this.deps.config() }

  private now() { return this.deps.now?.() ?? Date.now() }

  private async call(method: string, path: string, body?: unknown, raw?: Buffer): Promise<{ status: number; data: any; bytes?: Buffer }> {
    const config = this.deps.config()
    if (!config) throw new SandboxError('Workshop is not set up: set STUDIO_WORKSHOP_URL and STUDIO_WORKSHOP_KEY (docs/sandbox.md#on-workshop)', 409)
    const doFetch: WorkshopFetch = this.deps.fetch || (globalThis.fetch as any)
    const headers: Record<string, string> = { Authorization: `Bearer ${config.key}` }
    let payload: string | Buffer | undefined
    if (raw) { headers['Content-Type'] = 'application/octet-stream'; payload = raw }
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body) }
    let reply
    try { reply = await doFetch(`${config.url}${path}`, { method, headers, body: payload }) } catch (error) {
      throw new SandboxError(`Workshop at ${config.url} isn't answering (${(error as Error).message}): check that its container is running`, 502)
    }
    if (method === 'GET' && path.includes('/files?') && reply.status === 200) return { status: 200, data: null, bytes: Buffer.from(await reply.arrayBuffer()) }
    const text = await reply.text()
    let data: any = null
    try { data = text ? JSON.parse(text) : null } catch { data = { error: text.slice(0, 300) } }
    if (reply.status >= 400) {
      const why = str(data?.error, 500) || `HTTP ${reply.status}`
      const status = reply.status === 401 || reply.status === 403 ? 403 : reply.status === 404 ? 404 : reply.status >= 500 ? 502 : 409
      throw new SandboxError(`Workshop said no: ${why}`, status)
    }
    return { status: reply.status, data }
  }

  /** A Workshop run as a Studio sandbox entry. */
  private info(run: any) {
    const spec = run?.spec || {}
    const sec = (value: unknown) => Number(value) > 0 ? Number(value) * 1000 : 0
    return {
      id: str(run?.id, 40),
      image: str(spec.image, 300),
      imageId: str(run?.image_digest, 200),
      network: (spec.network === true ? 'internet' : 'none') as 'internet' | 'none',
      purpose: str(spec.title || run?.note, 300),
      createdAt: sec(run?.created),
      expiresAt: sec(run?.expires),
      state: str(run?.state, 40),
      repos: [] as string[],
      allow: [] as string[],
      kind: 'container' as const,
      owner: '',
      session: str(spec.session, 200),
      lastUsedAt: sec(run?.last_used) || sec(run?.started) || sec(run?.created),
      host: WORKSHOP_LABEL,
    }
  }

  private id(input: Record<string, unknown>): string {
    const id = str(input.sandbox, 40)
    if (!RUN_ID.test(id)) throw new SandboxError('Give the sandbox id')
    return id
  }

  private async mine(): Promise<any[]> {
    const { data } = await this.call('GET', '/api/runs')
    return (Array.isArray(data?.runs) ? data.runs : []).filter((run: any) => run?.kind === 'workspace' && ACTIVE.has(String(run?.state)))
  }

  async capacity(): Promise<SandboxCapacity> {
    const [{ data: limits }, running] = await Promise.all([this.call('GET', '/api/limits'), this.mine()])
    const max = Math.max(0, Number(limits?.limits?.workspaces ?? limits?.workspaces ?? 0) || 0)
    return { kinds: ['container'], running: running.length, max, free: Math.max(0, max - running.length), vm: 'Workshop has no VMs: use a VM sandbox here or on a paired Studio' }
  }

  private async create(input: Record<string, unknown>) {
    if (input.kind === 'vm') throw new SandboxError('Workshop has no VMs: use where: "here" or a paired Studio for a VM sandbox')
    // Off unless asked. Workshop has no proxy, so "internet" there is the whole network, LAN too.
    const network = input.network === 'internet'
    if (Array.isArray(input.allow) && input.allow.length) throw new SandboxError('allow needs Studio\'s proxy, and Workshop has none: make this sandbox here (where: "here") to limit its sites')
    const distro = str(input.distro, 40)
    if (distro && !DISTROS[distro]) throw new SandboxError(`Unknown distro ${distro}: ${Object.keys(DISTROS).join(', ')}, or give any image`)
    const image = str(input.image, 300) || (distro ? DISTROS[distro].image : '')
    if (!/^[\w][\w.\-/:@]{0,299}$/.test(image)) throw new SandboxError(`Give a distro (${Object.keys(DISTROS).join(', ')}) or an image, e.g. ubuntu:24.04`)
    const minutes = Math.min(24 * 60, Math.max(5, Number(input.minutes) || 60))
    const spec: Record<string, unknown> = {
      title: str(input.purpose, 200) || 'Studio sandbox',
      image,
      keep: true,
      network,
      gpu: 'none',
      hours: Math.round((minutes / 60) * 100) / 100,
      wait: 600,
    }
    if (Number(input.cpus) > 0) spec.cpus = Math.min(16, Number(input.cpus))
    if (Number(input.memoryGb) > 0) spec.memory_mb = Math.round(Math.min(32, Number(input.memoryGb)) * 1024)
    const session = str(input.session, 200)
    if (session) spec.session = `studio:${session}`.slice(0, 200)
    const { data } = await this.call('POST', '/api/runs', spec).catch((error: SandboxError) => {
      if (network && /network/i.test(error.message)) {
        throw new SandboxError(`${error.message}. Workshop's limits for Studio keep the network off: add network=on to WORKSHOP_LIMITS_HERMES, or make this sandbox with no network`, error.status)
      }
      throw error
    })
    const state = str(data?.state, 40)
    if (!ACTIVE.has(state)) throw new SandboxError(`Workshop couldn't start it (${state || 'no answer'}): ${str(data?.error || data?.summary, 400)}`, 409)
    return { sandbox: this.info(data) }
  }

  /** The chat's Workshop workspace, if it still has one. */
  private async attach(input: Record<string, unknown>) {
    const session = str(input.session, 200)
    if (!session) return { sandbox: null }
    const want = `studio:${session}`.slice(0, 200)
    const run = (await this.mine()).find(item => str(item?.spec?.session, 200) === want)
    return { sandbox: run ? this.info(run) : null }
  }

  private async exec(input: Record<string, unknown>) {
    const id = this.id(input)
    const command = str(input.command, 20_000)
    if (!command) throw new SandboxError('Give the command to run')
    const timeoutSeconds = Math.min(3600, Math.max(1, Number(input.timeoutSeconds) || 300))
    const workdir = input.workdir ? posix.normalize(str(input.workdir, 1000)) : '/work'
    if (!workdir.startsWith('/')) throw new SandboxError('workdir must be an absolute path')
    const { data } = await this.call('POST', `/api/runs/${id}/exec`, { command: `cd ${quote(workdir)} && ${command}`, timeout_seconds: timeoutSeconds })
    return { sandbox: id, exitCode: Number(data?.exit_code ?? -1), timedOut: !!data?.timed_out, output: String(data?.output ?? ''), truncated: !!data?.truncated, host: WORKSHOP_LABEL }
  }

  private async writeFile(input: Record<string, unknown>) {
    const id = this.id(input)
    const rel = workRel(input.path)
    const content = typeof input.content === 'string' ? input.content : ''
    if (Buffer.byteLength(content) > MAX_FILE) throw new SandboxError('Files written this way are 1 MB at most: copy a repo in instead')
    await this.call('PUT', `/api/runs/${id}/files?path=${encodeURIComponent(rel)}`, undefined, Buffer.from(content))
    return { sandbox: id, path: `/work/${rel}`, bytes: Buffer.byteLength(content), host: WORKSHOP_LABEL }
  }

  private async readFile(input: Record<string, unknown>) {
    const id = this.id(input)
    const rel = workRel(input.path)
    const { bytes = Buffer.alloc(0) } = await this.call('GET', `/api/runs/${id}/files?path=${encodeURIComponent(rel)}`)
    const truncated = bytes.length > MAX_FILE
    return { sandbox: id, path: `/work/${rel}`, content: bytes.subarray(0, MAX_FILE).toString('utf8'), bytes: bytes.length, truncated, host: WORKSHOP_LABEL }
  }

  /** A repo Studio cloned with its own login: the tar goes in as a file, then is unpacked in the workspace. */
  private async putArchive(input: Record<string, unknown>) {
    const id = this.id(input)
    const tar = Buffer.from(str(input.tar, 30 * 1024 * 1024), 'base64')
    if (!tar.length) throw new SandboxError('No files to copy in')
    const dest = posix.normalize(str(input.path, 1000) || '/work')
    if (dest !== '/work' && !dest.startsWith('/work/')) throw new SandboxError('Repos go under /work')
    const name = `.studio-in-${this.now()}.tar`
    await this.call('PUT', `/api/runs/${id}/files?path=${encodeURIComponent(name)}`, undefined, tar)
    const { data } = await this.call('POST', `/api/runs/${id}/exec`, { command: `mkdir -p ${quote(dest)} && tar -xf /work/${name} -C ${quote(dest)}; code=$?; rm -f /work/${name}; exit $code`, timeout_seconds: 600 })
    if (Number(data?.exit_code) !== 0) throw new SandboxError(`Unpacking in the Workshop sandbox failed: ${str(data?.output, 400)} (the image needs tar)`, 409)
    return { sandbox: id, path: dest }
  }

  async tool(action: string, input: Record<string, unknown>): Promise<any> {
    switch (action) {
      case 'create': return this.create(input)
      case 'attach': return this.attach(input)
      case 'list': return { sandboxes: (await this.mine()).map(run => this.info(run)) }
      case 'capacity': return this.capacity()
      case 'exec': return this.exec(input)
      case 'write_file': return this.writeFile(input)
      case 'read_file': return this.readFile(input)
      case 'put_archive': return this.putArchive(input)
      case 'pause': return { sandbox: this.id(input), paused: true, note: 'Workshop pauses quiet workspaces itself; the next exec wakes it' }
      case 'extend': throw new SandboxError('Workshop sets a workspace\'s time from its own limits: make a new sandbox when this one ends', 409)
      case 'remove': {
        const id = this.id(input)
        await this.call('POST', `/api/runs/${id}/cancel`)
        return { sandbox: id, removed: true, host: WORKSHOP_LABEL }
      }
      case 'history': return { events: [] }
      case 'network_log': throw new SandboxError('Workshop sandboxes don\'t go through Studio\'s proxy, so there is no network log', 409)
      default: throw new SandboxError(`Workshop sandboxes don't take ${action}`)
    }
  }
}
