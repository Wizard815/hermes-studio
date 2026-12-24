import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Agent keys (docs/agent-keys.md): API tokens and passwords a person lets
 * their agents use. The person adds a key on Settings → Keys (or fills an
 * agent's request there); an agent never sees a value. It asks Studio to make
 * an HTTP call with the key put in (`fetch`), only to the hosts the person
 * listed for that key, and gets the answer with the key masked. A key that
 * says `ask` needs the person's Yes in the chat, once per chat.
 *
 * Values are sealed with AES-256-GCM in <home>/agent-keys/keys.json. The
 * sealing key is STUDIO_KEYS_SECRET (any text, hashed) or
 * <home>/agent-keys/.secret (made once, mode 0600). That protects the file
 * when it is copied, backed up or read by an agent's shell tool alone; anyone
 * who can read both files can open it.
 */

export const KEY_ALLOW = ['ask', 'always', 'never'] as const
export type KeyAllow = typeof KEY_ALLOW[number]
export const KEY_NAME = /^[A-Z][A-Z0-9_]{1,63}$/
export const MAX_KEYS = 200
export const MAX_REQUESTS = 50
export const VALUE_MAX = 16 * 1024
export const BODY_MAX = 256 * 1024
const RESERVED = new Set(['PATH', 'HOME', 'SHELL', 'USER', 'PWD', 'IFS', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'BASH_ENV', 'ENV', 'TERM'])

/** How a key goes into a request: `bearer`, `basic` (value is user:password), `header:<Name>` or `query:<param>`. */
export type KeyInject = string

interface StoredKey {
  id: string
  owner: string
  name: string
  note: string
  hosts: string[]
  inject: KeyInject
  allow: KeyAllow
  value: string
  created_at: number
  updated_at: number
  used_at?: number
  uses: number
}

export type PublicKey = Omit<StoredKey, 'value' | 'owner'>

export interface KeyRequest {
  id: string
  owner: string
  name: string
  why: string
  where: string
  /** The chat that asked, or `client:<name>` for Studio-cli. */
  from: string
  session_id?: string
  created_at: number
}

export interface KeyGrant { key_id: string; session_id: string; at: number }

interface Store { version: 1; keys: StoredKey[]; requests: KeyRequest[]; grants: KeyGrant[] }

export interface KeyFetchInput {
  name: string
  url: string
  method?: string
  headers?: Record<string, unknown>
  body?: unknown
}

export interface KeyFetchResult {
  status: number
  ok: boolean
  content_type: string
  body: string
  truncated?: boolean
  location?: string
}

export interface AgentKeysDeps {
  dir?: string
  secret?: string
  now?: () => number
  fetch?: typeof fetch
}

export class KeyError extends Error {
  constructor(message: string, public readonly status = 400, public readonly code = '') { super(message) }
}

const fail = (message: string, status = 400, code = ''): never => { throw new KeyError(message, status, code) }

function line(value: unknown, max: number): string {
  return String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max)
}

export function cleanKeyName(value: unknown): string {
  const name = String(value ?? '').trim().toUpperCase().replace(/[-. ]/g, '_')
  if (!KEY_NAME.test(name) || RESERVED.has(name) || name.startsWith('STUDIO_')) {
    fail('A key\'s name is 2-64 capital letters, digits or _, starting with a letter, like HA_TOKEN')
  }
  return name
}

function cleanAllow(value: unknown, fallback: KeyAllow = 'ask'): KeyAllow {
  if (value === undefined || value === null || value === '') return fallback
  const allow = String(value).trim().toLowerCase()
  if (!(KEY_ALLOW as readonly string[]).includes(allow)) fail('allow is ask, always or never')
  return allow as KeyAllow
}

/** A host entry: `ha.example.com`, `192.168.20.8:8123` or `*.example.com`. */
export function cleanHosts(value: unknown): string[] {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[\s,]+/)
  const out: string[] = []
  for (const raw of list) {
    let host = String(raw ?? '').trim().toLowerCase()
    if (!host) continue
    host = host.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
    if (!/^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(host) && !/^\[[0-9a-f:]+\](:\d{1,5})?$/.test(host)) {
      fail(`"${raw}" is not a host. Write it like ha.example.com or 192.168.20.8:8123`)
    }
    if (!out.includes(host)) out.push(host)
  }
  if (out.length > 20) fail('At most 20 hosts per key')
  return out
}

function cleanInject(value: unknown): KeyInject {
  const raw = String(value ?? '').trim()
  if (!raw || raw === 'bearer') return 'bearer'
  if (raw === 'basic') return 'basic'
  const header = /^header:([A-Za-z0-9-]{1,64})$/.exec(raw)
  if (header) {
    if (/^(host|content-length|transfer-encoding|connection|cookie)$/i.test(header[1])) fail(`${header[1]} can't carry a key`)
    return `header:${header[1]}`
  }
  const query = /^query:([A-Za-z0-9_.-]{1,64})$/.exec(raw)
  if (query) return `query:${query[1]}`
  return fail('inject is bearer, basic, header:<Name> or query:<param>')
}

/** Whether a URL's host is on a key's list. A bare host allows any port. */
export function hostAllowed(url: URL, hosts: string[]): boolean {
  const host = url.hostname.toLowerCase()
  const port = url.port || (url.protocol === 'https:' ? '443' : '80')
  return hosts.some(entry => {
    const m = /^(.*?)(?::(\d+))?$/.exec(entry.startsWith('[') ? entry.replace(/^\[([^\]]+)\](.*)$/, '$1$2') : entry)!
    const [name, wantPort] = [m[1], m[2]]
    if (wantPort && wantPort !== port) return false
    const bare = host.replace(/^\[|\]$/g, '')
    if (name.startsWith('*.')) return bare.endsWith(name.slice(1)) && bare.length > name.length - 1
    return bare === name
  })
}

/** The ways a value shows up in an answer: as it is, base64 (Basic), URL- and form-encoded. */
function forms(value: string): string[] {
  const list = new Set([value, value.trim(), Buffer.from(value).toString('base64'), Buffer.from(value).toString('base64').replace(/=+$/, ''), encodeURIComponent(value), new URLSearchParams({ k: value }).toString().slice(2)])
  return [...list].filter(form => form.length >= 6).sort((a, b) => b.length - a.length)
}

export function scrubKeys(text: string, keys: Record<string, string>): string {
  const pairs: Array<[string, string]> = []
  for (const [name, value] of Object.entries(keys)) for (const form of forms(value)) pairs.push([name, form])
  pairs.sort((a, b) => b[1].length - a[1].length)
  let out = text
  for (const [name, form] of pairs) out = out.split(form).join(`[key ${name}]`)
  return out
}

function publicKey(key: StoredKey): PublicKey {
  const { value: _value, owner: _owner, ...rest } = key
  return rest
}

export class AgentKeys {
  private aes: Buffer | null = null

  constructor(private readonly deps: AgentKeysDeps = {}) {}

  private dir(): string {
    if (this.deps.dir) return this.deps.dir
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { config } = require('../../public/config') as typeof import('../../public/config')
    return join(config.appHome, 'agent-keys')
  }

  private now(): number { return (this.deps.now ?? Date.now)() }

  private sealingKey(): Buffer {
    if (this.aes) return this.aes
    const fromEnv = (this.deps.secret ?? process.env.STUDIO_KEYS_SECRET ?? '').trim()
    if (fromEnv) return (this.aes = createHash('sha256').update(fromEnv).digest())
    const dir = this.dir()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const path = join(dir, '.secret')
    if (!existsSync(path)) {
      try { writeFileSync(path, randomBytes(32).toString('base64') + '\n', { mode: 0o600, flag: 'wx' }) } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error
      }
    }
    const key = Buffer.from(readFileSync(path, 'utf8').trim(), 'base64')
    if (key.length !== 32) fail(`${path} is not a keys secret; move it away to start an empty vault`, 500)
    return (this.aes = key)
  }

  private seal(key: Pick<StoredKey, 'id' | 'name'>, value: string): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.sealingKey(), iv)
    cipher.setAAD(Buffer.from(`${key.id}\0${key.name}`))
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.')
  }

  private open(key: StoredKey): string {
    const [version, iv, tag, data] = key.value.split('.')
    if (version !== 'v1' || !iv || !tag || !data) fail(`The key ${key.name} is damaged; add it again`, 500)
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.sealingKey(), Buffer.from(iv, 'base64'))
      decipher.setAAD(Buffer.from(`${key.id}\0${key.name}`))
      decipher.setAuthTag(Buffer.from(tag, 'base64'))
      return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8')
    } catch {
      return fail(`The key ${key.name} won't open: STUDIO_KEYS_SECRET or agent-keys/.secret is not the one it was saved with`, 500)
    }
  }

  private load(): Store {
    const path = join(this.dir(), 'keys.json')
    if (!existsSync(path)) return { version: 1, keys: [], requests: [], grants: [] }
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8'))
      return {
        version: 1,
        keys: Array.isArray(raw.keys) ? raw.keys : [],
        requests: Array.isArray(raw.requests) ? raw.requests : [],
        grants: Array.isArray(raw.grants) ? raw.grants : [],
      }
    } catch {
      return fail(`${path} is not readable. Fix or move it; Studio won't overwrite it`, 500)
    }
  }

  private save(store: Store): void {
    const dir = this.dir()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    try { chmodSync(dir, 0o700) } catch { /* not ours to change */ }
    const path = join(dir, 'keys.json')
    const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`
    writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', { mode: 0o600 })
    renameSync(tmp, path)
  }

  private mine(store: Store, owner: string, id: string): StoredKey {
    const key = store.keys.find(item => item.id === id && item.owner === owner)
    return key ?? fail('No such key', 404)
  }

  private byName(store: Store, owner: string, name: string): StoredKey | undefined {
    return store.keys.find(item => item.owner === owner && item.name === name)
  }

  // ── The person ─────────────────────────────────────────────────────────

  list(owner: string) {
    const store = this.load()
    const keys = store.keys.filter(key => key.owner === owner)
    const ids = new Set(keys.map(key => key.id))
    return {
      keys: keys.map(publicKey).sort((a, b) => a.name.localeCompare(b.name)),
      requests: store.requests.filter(item => item.owner === owner).map(({ owner: _o, ...rest }) => rest),
      grants: store.grants.filter(grant => ids.has(grant.key_id)),
    }
  }

  /** Adds a key, or replaces the value of the one with that name. */
  put(owner: string, input: Record<string, unknown>): PublicKey {
    const name = cleanKeyName(input.name)
    const value = String(input.value ?? '').replace(/[\r\n]+$/, '')
    if (!value.trim()) fail('The key is empty')
    if (value.length > VALUE_MAX) fail('A key is at most 16 KB')
    const store = this.load()
    const now = this.now()
    let key = this.byName(store, owner, name)
    if (key) {
      key.value = this.seal(key, value)
      if (input.note !== undefined) key.note = line(input.note, 200)
      if (input.hosts !== undefined) key.hosts = cleanHosts(input.hosts)
      if (input.inject !== undefined) key.inject = cleanInject(input.inject)
      if (input.allow !== undefined) key.allow = cleanAllow(input.allow)
      key.updated_at = now
    } else {
      if (store.keys.filter(item => item.owner === owner).length >= MAX_KEYS) fail(`At most ${MAX_KEYS} keys`)
      const id = randomUUID()
      key = {
        id, owner, name, note: line(input.note, 200), hosts: cleanHosts(input.hosts), inject: cleanInject(input.inject),
        allow: cleanAllow(input.allow), value: '', created_at: now, updated_at: now, uses: 0,
      }
      key.value = this.seal(key, value)
      store.keys.push(key)
    }
    // A filled key answers the requests for it.
    store.requests = store.requests.filter(item => !(item.owner === owner && item.name === name))
    this.save(store)
    return publicKey(key)
  }

  update(owner: string, id: string, input: Record<string, unknown>): PublicKey {
    const store = this.load()
    const key = this.mine(store, owner, id)
    if (input.value !== undefined && String(input.value).trim()) {
      const value = String(input.value).replace(/[\r\n]+$/, '')
      if (value.length > VALUE_MAX) fail('A key is at most 16 KB')
      key.value = this.seal(key, value)
    }
    if (input.note !== undefined) key.note = line(input.note, 200)
    if (input.hosts !== undefined) key.hosts = cleanHosts(input.hosts)
    if (input.inject !== undefined) key.inject = cleanInject(input.inject)
    if (input.allow !== undefined) key.allow = cleanAllow(input.allow)
    key.updated_at = this.now()
    this.save(store)
    return publicKey(key)
  }

  remove(owner: string, id: string): { ok: true } {
    const store = this.load()
    const key = this.mine(store, owner, id)
    store.keys = store.keys.filter(item => item !== key)
    store.grants = store.grants.filter(grant => grant.key_id !== key.id)
    this.save(store)
    return { ok: true }
  }

  /** The person pastes the value an agent asked for. The asking chat may use it from then on. */
  fill(owner: string, requestId: string, input: Record<string, unknown>): PublicKey {
    const request = this.load().requests.find(item => item.id === requestId && item.owner === owner) ?? fail('That request is gone', 404)
    const key = this.put(owner, { ...input, name: request.name, note: input.note ?? [request.why, request.where].filter(Boolean).join(' · ') })
    if (request.session_id) this.grant(owner, key.id, request.session_id)
    return key
  }

  decline(owner: string, requestId: string): { ok: true } {
    const store = this.load()
    const before = store.requests.length
    store.requests = store.requests.filter(item => !(item.id === requestId && item.owner === owner))
    if (store.requests.length === before) fail('That request is gone', 404)
    this.save(store)
    return { ok: true }
  }

  grant(owner: string, keyId: string, sessionId: string): KeyGrant {
    const store = this.load()
    const key = this.mine(store, owner, keyId)
    const session = line(sessionId, 200)
    if (!session) fail('Name the chat')
    let grant = store.grants.find(item => item.key_id === key.id && item.session_id === session)
    if (!grant) {
      grant = { key_id: key.id, session_id: session, at: this.now() }
      store.grants.push(grant)
      this.save(store)
    }
    return grant
  }

  revoke(owner: string, keyId: string, sessionId: string): { ok: true } {
    const store = this.load()
    const key = this.mine(store, owner, keyId)
    store.grants = store.grants.filter(item => !(item.key_id === key.id && item.session_id === sessionId))
    this.save(store)
    return { ok: true }
  }

  /** A key's value for a person's own program (Studio-cli with the person's login), never for an agent. */
  value(owner: string, rawName: unknown): { name: string; value: string; allow: KeyAllow } {
    const name = cleanKeyName(rawName)
    const store = this.load()
    const key = this.byName(store, owner, name) ?? fail(`There is no key ${name}`, 404)
    if (key.allow === 'never') fail(`${name} is set to never`, 403)
    const value = this.open(key)
    key.used_at = this.now()
    key.uses += 1
    this.save(store)
    return { name, value, allow: key.allow }
  }

  // ── The agents ─────────────────────────────────────────────────────────

  private ready(store: Store, key: StoredKey, sessionId: string): boolean {
    if (key.allow === 'always') return true
    if (key.allow === 'never') return false
    return !!sessionId && store.grants.some(grant => grant.key_id === key.id && grant.session_id === sessionId)
  }

  toolList(owner: string, sessionId = '') {
    const store = this.load()
    return {
      keys: store.keys.filter(key => key.owner === owner).sort((a, b) => a.name.localeCompare(b.name)).map(key => ({
        name: key.name, note: key.note, hosts: key.hosts, allow: key.allow, ready: this.ready(store, key, sessionId),
      })),
      waiting: store.requests.filter(item => item.owner === owner).map(item => item.name),
    }
  }

  /** An agent asks the person for a key; it waits on Settings → Keys. */
  toolAsk(owner: string, input: { name: unknown; why?: unknown; where?: unknown; from: string; sessionId?: string }) {
    const name = cleanKeyName(input.name)
    const store = this.load()
    if (this.byName(store, owner, name)) return { saved: true, message: `${name} is already saved. Use it with action fetch.` }
    const existing = store.requests.find(item => item.owner === owner && item.name === name)
    if (existing) return { saved: false, request: existing.id, message: `${name} was already asked for; it waits on Settings → Keys.` }
    if (store.requests.filter(item => item.owner === owner).length >= MAX_REQUESTS) fail('Too many keys are waiting already; ask the person to answer them on Settings → Keys', 429)
    const request: KeyRequest = {
      id: randomUUID(), owner, name, why: line(input.why, 300), where: line(input.where, 300),
      from: line(input.from, 200), ...(input.sessionId ? { session_id: line(input.sessionId, 200) } : {}), created_at: this.now(),
    }
    store.requests.push(request)
    this.save(store)
    return { saved: false, request: request.id, message: `Asked for ${name}. The person pastes it on Studio's Settings → Keys page; it never goes into the chat.` }
  }

  /** Whether a key is saved (after the person was told about a request). */
  has(owner: string, rawName: unknown): boolean {
    return !!this.byName(this.load(), owner, cleanKeyName(rawName))
  }

  /**
   * An HTTP call with a key put in. `approve` asks the person when the key
   * says ask and this chat has no Yes yet; it returns true for a Yes for this
   * whole chat.
   */
  async toolFetch(owner: string, sessionId: string, input: KeyFetchInput, approve: (key: PublicKey, url: URL) => Promise<boolean>): Promise<KeyFetchResult> {
    const name = cleanKeyName(input.name)
    let store = this.load()
    const key = this.byName(store, owner, name) ?? fail(`There is no key ${name}. Ask the person for it with action ask; never ask them to paste it into the chat.`, 404)
    if (key.allow === 'never') fail(`The person set ${name} to never: no agent may use it`, 403)
    let url: URL
    try { url = new URL(String(input.url ?? '')) } catch { return fail('url must be a full http(s) address') }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') fail('url must be http or https')
    if (url.username || url.password) fail('Put no login in the url; the key is added for you')
    if (!key.hosts.length) fail(`${name} has no hosts yet. Ask the person to list where it may be sent (Settings → Keys).`, 403, 'no_hosts')
    if (!hostAllowed(url, key.hosts)) fail(`${name} may only be sent to ${key.hosts.join(', ')}, not ${url.host}`, 403, 'host')
    if (!this.ready(store, key, sessionId)) {
      if (!await approve(publicKey(key), url)) fail(`The person did not allow ${name} in this chat`, 403, 'declined')
      this.grant(owner, key.id, sessionId)
      store = this.load()
    }
    const live = this.byName(store, owner, name) ?? fail(`There is no key ${name}`, 404)
    const value = this.open(live)

    const method = String(input.method || 'GET').toUpperCase()
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) fail('method is GET, POST, PUT, PATCH, DELETE or HEAD')
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(input.headers && typeof input.headers === 'object' ? input.headers : {})) {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(k) || /^(host|content-length|transfer-encoding|connection|cookie|authorization)$/i.test(k)) continue
      headers[k] = line(v, 2000)
    }
    if (live.inject === 'bearer') headers.Authorization = `Bearer ${value}`
    else if (live.inject === 'basic') headers.Authorization = `Basic ${Buffer.from(value).toString('base64')}`
    else if (live.inject.startsWith('header:')) headers[live.inject.slice(7)] = value
    else if (live.inject.startsWith('query:')) url.searchParams.set(live.inject.slice(6), value)
    let body: string | undefined
    if (input.body !== undefined && input.body !== null && method !== 'GET' && method !== 'HEAD') {
      body = typeof input.body === 'string' ? input.body : JSON.stringify(input.body)
      if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) headers['Content-Type'] = typeof input.body === 'string' ? 'text/plain' : 'application/json'
      if (body.length > BODY_MAX) fail('The request body is too big (256 KB at most)')
    }
    live.used_at = this.now()
    live.uses += 1
    this.save(store)

    const scrub = (text: string) => scrubKeys(text, { [name]: value })
    let response: Response
    try {
      response = await (this.deps.fetch ?? fetch)(url, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(30_000) })
    } catch (error) {
      return fail(scrub(`The call to ${url.host} failed: ${error instanceof Error ? error.message : String(error)}`), 502)
    }
    const location = response.headers.get('location')
    let text = ''
    let truncated = false
    if (method !== 'HEAD') {
      const raw = Buffer.from(await response.arrayBuffer())
      truncated = raw.length > BODY_MAX
      text = raw.subarray(0, BODY_MAX).toString('utf8')
    }
    return {
      status: response.status,
      ok: response.ok,
      content_type: response.headers.get('content-type') || '',
      body: scrub(text),
      ...(truncated ? { truncated } : {}),
      // Redirects are never followed: the key would go with them.
      ...(location ? { location: scrub(location) } : {}),
    }
  }
}

let shared: AgentKeys | null = null
export function agentKeys(): AgentKeys {
  if (!shared) shared = new AgentKeys()
  return shared
}
