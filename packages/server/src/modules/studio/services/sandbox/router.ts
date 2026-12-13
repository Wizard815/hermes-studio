import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAX_ARCHIVE_B64, SandboxError, type SandboxCapacity, type SandboxKind, type SandboxService } from './service'
import { WORKSHOP_LABEL, WORKSHOP_PLACE, type WorkshopSandboxes } from './workshop'

/**
 * Where a sandbox goes (docs/sandbox.md#on-another-studio): on this Studio, on a paired Studio
 * that lends sandboxes, or `auto` (here when there is room, else the first paired Studio that has
 * room). Every later action on that sandbox goes to the Studio that holds it, over the same signed
 * link as Projects federation (projects/peers.ts). Nothing in the sandbox can reach either Studio.
 * `workshop` sends it to Workshop (workshop.ts): network-off containers only, under Workshop's limits.
 */

export interface SandboxPeers {
  approvedPeers(): Promise<Array<{ id: string; label: string }>>
  remoteSandbox(id: string, action: string, input: Record<string, unknown>): Promise<any>
}

export interface SandboxPlacement {
  /** 'here', 'auto', 'workshop', or a paired Studio's id or name. */
  where: string
  kind: SandboxKind
}

export const DEFAULT_PLACEMENT: SandboxPlacement = { where: 'here', kind: 'container' }

interface RemoteEntry { peer: string; label: string }
/** Where each chat's sandbox lives (`session`), so its next turn finds it again on the same Studio. */
type SessionPlaces = Record<string, RemoteEntry>

const str = (value: unknown, max = 200) => (typeof value === 'string' ? value : value == null ? '' : String(value)).trim().slice(0, max)

export function cleanPlacement(raw: any, base: SandboxPlacement = DEFAULT_PLACEMENT): SandboxPlacement {
  const value = raw && typeof raw === 'object' ? raw : {}
  return {
    where: str(value.where, 120) || base.where,
    kind: value.kind === 'vm' ? 'vm' : value.kind === 'container' ? 'container' : base.kind,
  }
}

export class SandboxRouter {
  constructor(private readonly deps: { home: () => string; local: SandboxService; peers: () => SandboxPeers; workshop?: () => WorkshopSandboxes | null }) {}

  private workshop(): WorkshopSandboxes | null {
    const workshop = this.deps.workshop?.() || null
    return workshop?.on() ? workshop : null
  }

  /** One action on a sandbox somewhere else: Workshop, or a paired Studio over the signed link. */
  private remote(peer: string, action: string, input: Record<string, unknown>): Promise<any> {
    if (peer === WORKSHOP_PLACE) {
      const workshop = this.workshop()
      if (!workshop) return Promise.reject(new SandboxError('Workshop is not set up any more: set STUDIO_WORKSHOP_URL and STUDIO_WORKSHOP_KEY again (docs/sandbox.md#on-workshop)', 409))
      return workshop.tool(action, input)
    }
    return this.deps.peers().remoteSandbox(peer, action, input)
  }

  private file(name: string) { return join(this.deps.home(), name) }

  private readJson<T>(name: string, fallback: T): T {
    try { return JSON.parse(readFileSync(this.file(name), 'utf8')) } catch { return fallback }
  }

  private writeJson(name: string, value: unknown) {
    mkdirSync(this.deps.home(), { recursive: true })
    const tmp = `${this.file(name)}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(value, null, 2))
    renameSync(tmp, this.file(name))
  }

  /** Default place and kind for new sandboxes (Test Lab → Sandboxes; an agent's `where`/`kind` wins). */
  placement(): SandboxPlacement { return cleanPlacement(this.readJson('placement.json', {})) }

  setPlacement(input: Record<string, unknown>): SandboxPlacement {
    const next = cleanPlacement(input, this.placement())
    this.writeJson('placement.json', next)
    return next
  }

  private remotes(): Record<string, RemoteEntry> { return this.readJson('remote.json', {}) }

  private setRemote(id: string, entry: RemoteEntry | null) {
    const all = this.remotes()
    if (entry) all[id] = entry
    else delete all[id]
    this.writeJson('remote.json', all)
  }

  private sessions(): SessionPlaces { return this.readJson('sessions.json', {}) }

  private setSession(session: string, entry: RemoteEntry | null) {
    if (!session) return
    const all = this.sessions()
    if (entry) all[session] = entry
    else if (!all[session]) return
    else delete all[session]
    this.writeJson('sessions.json', all)
  }

  /** The chat's sandbox wherever it lives; on a paired Studio that isn't answering: `{ sandbox: null, unreachable }`. */
  private async attach(fields: Record<string, unknown>): Promise<unknown> {
    const session = str(fields.session, 200)
    const place = session ? this.sessions()[session] : undefined
    if (!place) return this.deps.local.tool('attach', fields)
    let reply: any
    try { reply = await this.remote(place.peer, 'attach', fields) } catch (error) {
      return { sandbox: null, unreachable: place.label, error: (error as Error).message }
    }
    const id = str(reply?.sandbox?.id, 40)
    if (!id) return { sandbox: null }
    this.setRemote(id, place)
    return { sandbox: { ...reply.sandbox, host: place.label } }
  }

  /** Events from this Studio and every paired Studio holding sandboxes for it, newest first. */
  private async history(fields: Record<string, unknown>): Promise<unknown> {
    const local = await this.deps.local.tool('history', fields) as { events: any[] }
    const events = local.events.map(event => ({ ...event, host: 'here' }))
    const peers = new Map<string, string>()
    for (const entry of [...Object.values(this.remotes()), ...Object.values(this.sessions())]) peers.set(entry.peer, entry.label)
    for (const [peer, label] of peers) {
      const reply = await this.remote(peer, 'history', fields).catch(() => null)
      if (Array.isArray(reply?.events)) events.push(...reply.events.map((event: any) => ({ ...event, host: label })))
    }
    const limit = Math.min(1000, Math.max(1, Number(fields.limit) || 200))
    return { events: events.sort((a, b) => b.at - a.at).slice(0, limit) }
  }

  private async findPeer(nameOrId: string) {
    const peers = await this.deps.peers().approvedPeers()
    const want = nameOrId.toLowerCase()
    const peer = peers.find(item => item.id === nameOrId) || peers.find(item => item.label.toLowerCase() === want)
    if (!peer) throw new SandboxError(`No paired Studio ${nameOrId}: pair it under Projects → Studios, or use where: "here"`, 404)
    return peer
  }

  /** Where this sandbox should go: here, or the paired Studio to ask. */
  private async place(where: string, kind: SandboxKind, network: string): Promise<{ id: string; label: string } | null> {
    if (where === 'here' || where === '') return null
    if (where.toLowerCase() === WORKSHOP_PLACE) {
      if (!this.workshop()) throw new SandboxError('Workshop is not set up: set STUDIO_WORKSHOP_URL and STUDIO_WORKSHOP_KEY (docs/sandbox.md#on-workshop), or use where: "here"', 409)
      return { id: WORKSHOP_PLACE, label: WORKSHOP_LABEL }
    }
    if (where !== 'auto') return this.findPeer(where)
    const fits = (cap: SandboxCapacity) => cap.kinds.includes(kind) && cap.free > 0
    if (fits(await this.deps.local.capacity())) return null
    for (const peer of await this.deps.peers().approvedPeers()) {
      const cap = await this.remote(peer.id, 'capacity', {}).catch(() => null) as SandboxCapacity | null
      if (cap && fits(cap)) return peer
    }
    // Workshop last, and only for what it can hold: a container with no network.
    const workshop = this.workshop()
    if (workshop && kind === 'container' && network === 'none') {
      const cap = await workshop.capacity().catch(() => null)
      if (cap && fits(cap)) return { id: WORKSHOP_PLACE, label: WORKSHOP_LABEL }
    }
    throw new SandboxError(`No room for a ${kind === 'vm' ? 'VM' : 'container'} sandbox here or on a paired Studio that lends them: remove one, or lend sandboxes from another Studio under Projects → Studios`, 409)
  }

  async tool(action: string, input: Record<string, unknown>): Promise<unknown> {
    const { where: _w, ...fields } = input
    if (action === 'create') {
      const defaults = this.placement()
      const kind: SandboxKind = input.kind === 'vm' ? 'vm' : input.kind === 'container' ? 'container' : defaults.kind
      const target = await this.place(str(input.where, 120) || defaults.where, kind, str(input.network, 20))
      const session = str(fields.session, 200)
      if (!target) {
        const made = await this.deps.local.tool('create', { ...fields, kind })
        this.setSession(session, null)
        return made
      }
      const reply = await this.remote(target.id, 'create', { ...fields, kind })
      const id = str(reply?.sandbox?.id, 40)
      if (id) this.setRemote(id, { peer: target.id, label: target.label })
      if (id) this.setSession(session, { peer: target.id, label: target.label })
      return { ...reply, sandbox: { ...reply?.sandbox, host: target.label } }
    }
    if (action === 'list') {
      const local = await this.deps.local.tool('list', fields) as any
      const remote: unknown[] = []
      const byPeer = new Map<string, string>()
      for (const entry of Object.values(this.remotes())) byPeer.set(entry.peer, entry.label)
      for (const [peer, label] of byPeer) {
        const reply = await this.remote(peer, 'list', {}).catch((error: Error) => ({ error: error.message }))
        if (Array.isArray(reply?.sandboxes)) remote.push(...reply.sandboxes.map((item: any) => ({ ...item, host: label })))
        else remote.push({ host: label, error: reply?.error || 'not answering' })
      }
      return { ...local, sandboxes: [...local.sandboxes.map((item: any) => ({ ...item, host: 'here' })), ...remote] }
    }
    if (action === 'capacity') return this.deps.local.capacity()
    if (action === 'attach') return this.attach(fields)
    if (action === 'history' && !str(input.sandbox, 40)) return this.history(fields)
    const id = str(input.sandbox, 40)
    const remote = id ? this.remotes()[id] : undefined
    if (!remote) return this.deps.local.tool(action, fields)
    if (action === 'copy_repo') {
      // Cloned here with this Studio's login; only the files cross to the other Studio.
      const { name, url, tar } = await this.deps.local.packRepo(fields)
      if (Math.ceil(tar.length / 3) * 4 > MAX_ARCHIVE_B64) throw new SandboxError(`${url} is more than 14 MB packed: clone it inside the sandbox with exec instead (a public repo), or use a sandbox here`, 413)
      await this.remote(remote.peer, 'put_archive', { sandbox: id, path: '/work', tar: tar.toString('base64'), repo: url })
      return { sandbox: id, repo: url, path: `/work/${name}`, host: remote.label }
    }
    const reply = await this.remote(remote.peer, action, fields)
    if (action === 'remove') this.setRemote(id, null)
    return reply && typeof reply === 'object' ? { ...reply, host: remote.label } : reply
  }

  /** Forgets remote sandboxes their Studio no longer has (its own sweep removed them). */
  async sweepRemote(): Promise<void> {
    const all = this.remotes()
    const peers = new Set(Object.values(all).map(entry => entry.peer))
    for (const peer of peers) {
      const reply = await this.remote(peer, 'list', {}).catch(() => null)
      if (!Array.isArray(reply?.sandboxes)) continue
      const live = new Set(reply.sandboxes.filter((item: any) => item.state !== 'gone').map((item: any) => item.id))
      for (const [id, entry] of Object.entries(all)) if (entry.peer === peer && !live.has(id)) this.setRemote(id, null)
    }
  }
}
