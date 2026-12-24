import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  ARTIFACT_ID, ARTIFACT_LIMITS, ARTIFACT_STACKS, BUILT_IN_TYPES, SHARE_PATH, TYPE_ID, block, builtInType, oneLine, sanitizeType,
  type Artifact, type ArtifactShare, type ArtifactStack, type ArtifactType, type ArtifactVersion,
} from '../../../../../../shared/artifacts'

/**
 * `HERMES_WEB_UI_HOME/artifacts.json` (docs/artifacts.md): the types you
 * added or changed (Studio's own are in code), and each user's artifacts.
 */

export class ArtifactsError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

/** What a link shows: a copy, so the artifact's next versions stay private. */
export interface SharedCopy { stack: ArtifactStack; title: string; content: string; data: string; versionAt: number }
/**
 * The token is kept as it is, not hashed, so its person can copy the link again.
 * It opens only the copy stored right beside it, so this file gives away nothing more.
 */
export interface StoredShare extends SharedCopy { token: string; createdAt: number; expiresAt: number }

const SHARE_TOKEN = /^[A-Za-z0-9_-]{43}$/

function cleanShare(raw: any): StoredShare | null {
  if (!raw || typeof raw !== 'object' || !SHARE_TOKEN.test(String(raw.token)) || !(ARTIFACT_STACKS as readonly string[]).includes(raw.stack)) return null
  return {
    token: raw.token, stack: raw.stack, title: oneLine(raw.title, ARTIFACT_LIMITS.title),
    content: block(raw.content, ARTIFACT_LIMITS.content), data: block(raw.data, ARTIFACT_LIMITS.sharedData),
    versionAt: Number(raw.versionAt) || 0, createdAt: Number(raw.createdAt) || 0, expiresAt: Number(raw.expiresAt) || 0,
  }
}

interface FileShape {
  /** Links by artifact id. */
  shares: Record<string, StoredShare>
  types: Record<string, ArtifactType>
  users: Record<string, Artifact[]>
}

const empty = (): FileShape => ({ types: {}, users: {}, shares: {} })

function cleanVersion(raw: any): ArtifactVersion | null {
  if (!raw || typeof raw.content !== 'string') return null
  return { content: block(raw.content, ARTIFACT_LIMITS.content), data: block(raw.data, ARTIFACT_LIMITS.sample), at: Number(raw.at) || 0, by: raw.by === 'person' ? 'person' : 'agent', note: oneLine(raw.note, ARTIFACT_LIMITS.note) }
}

function cleanArtifact(raw: any): Artifact | null {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !ARTIFACT_ID.test(raw.id) || !TYPE_ID.test(String(raw.type))) return null
  return {
    id: raw.id,
    type: raw.type,
    title: oneLine(raw.title, ARTIFACT_LIMITS.title) || 'Artifact',
    content: block(raw.content, ARTIFACT_LIMITS.content),
    data: block(raw.data, ARTIFACT_LIMITS.sample),
    feed: /^[a-z][a-z0-9_]{0,23}$/.test(String(raw.feed)) ? raw.feed : '',
    chat: oneLine(raw.chat, 120),
    by: raw.by === 'person' ? 'person' : 'agent',
    checks: Array.isArray(raw.checks) ? raw.checks.slice(0, 20).map((c: any) => ({ id: oneLine(c?.id, 40), level: c?.level === 'must' ? 'must' : 'should', ok: !!c?.ok, detail: oneLine(c?.detail, 400) })) : [],
    preview: raw.preview && typeof raw.preview === 'object' ? { ok: !!raw.preview.ok, error: oneLine(raw.preview.error, 400), at: Number(raw.preview.at) || 0 } : null,
    share: null,
    versions: Array.isArray(raw.versions) ? raw.versions.map(cleanVersion).filter(Boolean).slice(-ARTIFACT_LIMITS.versions) as ArtifactVersion[] : [],
    createdAt: Number(raw.createdAt) || 0,
    updatedAt: Number(raw.updatedAt) || 0,
  }
}

function cleanStoredType(raw: any, id: string): ArtifactType | null {
  if (!TYPE_ID.test(id) || !raw || typeof raw !== 'object') return null
  const base = builtInType(id)
  const type = sanitizeType({ ...raw, id }, base)
  if (!type.name) return null
  return { ...type, builtIn: !!base, edited: !!base, updatedAt: Number(raw.updatedAt) || 0 }
}

const view = (share: StoredShare): ArtifactShare =>
  ({ path: `${SHARE_PATH}${share.token}`, createdAt: share.createdAt, expiresAt: share.expiresAt, versionAt: share.versionAt })

export class ArtifactsFile {
  private data: FileShape | null = null

  constructor(private readonly path: string, private readonly now: () => number = Date.now) {}

  private load(): FileShape {
    if (this.data) return this.data
    let parsed: any = null
    if (existsSync(this.path)) {
      try { parsed = JSON.parse(readFileSync(this.path, 'utf8')) } catch { parsed = null }
    }
    const data = empty()
    for (const [id, raw] of Object.entries(parsed?.types && typeof parsed.types === 'object' ? parsed.types : {})) {
      const type = cleanStoredType(raw, id)
      if (type) data.types[id] = type
    }
    for (const [user, list] of Object.entries(parsed?.users && typeof parsed.users === 'object' ? parsed.users : {})) {
      if (!/^\d+$/.test(user) || !Array.isArray(list)) continue
      data.users[user] = list.map(cleanArtifact).filter(Boolean).slice(0, ARTIFACT_LIMITS.perUser) as Artifact[]
    }
    for (const artifact of Object.values(data.users).flat()) {
      const share = cleanShare(parsed?.shares?.[artifact.id])
      if (!share) continue
      data.shares[artifact.id] = share
      artifact.share = view(share)
    }
    this.data = data
    return data
  }

  private save(): void {
    const data = this.load()
    mkdirSync(dirname(this.path), { recursive: true })
    const tmp = `${this.path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    renameSync(tmp, this.path)
  }

  // --- Types -------------------------------------------------------------------

  /** Studio's types (or your copy of them) first, then yours, by name. */
  types(): ArtifactType[] {
    const stored = this.load().types
    const builtIns = BUILT_IN_TYPES.map(type => stored[type.id] ?? { ...type })
    const own = Object.values(stored).filter(type => !builtInType(type.id)).sort((a, b) => a.name.localeCompare(b.name))
    return [...builtIns, ...own]
  }

  type(id: string): ArtifactType {
    const found = this.types().find(type => type.id === id)
    if (!found) throw new ArtifactsError(`There is no artifact type "${id}". Types: ${this.types().map(t => t.id).join(', ')}.`, 404)
    return found
  }

  saveType(raw: unknown, id?: string): ArtifactType {
    const data = this.load()
    const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const typeId = String(id ?? input.id ?? '').trim()
    if (!TYPE_ID.test(typeId)) throw new ArtifactsError('A type\'s id is 2-32 lower-case letters, digits or dashes, starting with a letter, e.g. menu-board.')
    const existing = this.types().find(type => type.id === typeId)
    if (!existing && this.types().length >= ARTIFACT_LIMITS.types) throw new ArtifactsError(`Studio keeps at most ${ARTIFACT_LIMITS.types} types. Remove one first.`, 409)
    const type = sanitizeType({ ...input, id: typeId }, existing)
    if (!type.name) throw new ArtifactsError('Give the type a name.')
    if (!type.rules.trim()) throw new ArtifactsError('Give the type its rules: what the model must follow.')
    const builtIn = !!builtInType(typeId)
    const saved: ArtifactType = { ...type, builtIn, edited: builtIn, updatedAt: this.now() }
    data.types[typeId] = saved
    this.save()
    return saved
  }

  /** Your own type is deleted; a built-in one goes back to Studio's. */
  removeType(id: string): ArtifactType | null {
    const data = this.load()
    if (!data.types[id] && !builtInType(id)) throw new ArtifactsError(`There is no artifact type "${id}".`, 404)
    delete data.types[id]
    this.save()
    const builtIn = builtInType(id)
    return builtIn ? { ...builtIn } : null
  }

  // --- Artifacts -------------------------------------------------------------------

  list(userId: number): Artifact[] {
    return [...(this.load().users[String(userId)] ?? [])].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  get(userId: number, id: string): Artifact {
    const found = (this.load().users[String(userId)] ?? []).find(a => a.id === id)
    if (!found) throw new ArtifactsError(`There is no artifact ${id}. List them to see their ids.`, 404)
    return found
  }

  create(userId: number, fields: Omit<Artifact, 'id' | 'versions' | 'createdAt' | 'updatedAt' | 'preview' | 'share'>, note = ''): Artifact {
    const data = this.load()
    const list = data.users[String(userId)] ??= []
    if (list.length >= ARTIFACT_LIMITS.perUser) throw new ArtifactsError(`You have ${ARTIFACT_LIMITS.perUser} artifacts. Remove some on the Artifacts page first.`, 409)
    const at = this.now()
    const artifact: Artifact = {
      ...fields, id: `a_${randomUUID().replace(/-/g, '').slice(0, 12)}`, preview: null, share: null,
      versions: [{ content: fields.content, data: fields.data, at, by: fields.by, note: oneLine(note, ARTIFACT_LIMITS.note) }],
      createdAt: at, updatedAt: at,
    }
    list.push(artifact)
    this.save()
    return artifact
  }

  /** A new version: the content and data change together and the old ones stay in versions. */
  update(userId: number, id: string, fields: Partial<Pick<Artifact, 'title' | 'content' | 'data' | 'feed' | 'checks' | 'by'>>, note = ''): Artifact {
    const artifact = this.get(userId, id)
    const changed = (fields.content !== undefined && fields.content !== artifact.content) || (fields.data !== undefined && fields.data !== artifact.data)
    Object.assign(artifact, Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)))
    // A version is known by its time, so two in the same millisecond still differ.
    artifact.updatedAt = Math.max(this.now(), (artifact.versions.at(-1)?.at ?? 0) + 1)
    if (changed) {
      artifact.preview = null
      artifact.versions = [...artifact.versions, { content: artifact.content, data: artifact.data, at: artifact.updatedAt, by: artifact.by, note: oneLine(note, ARTIFACT_LIMITS.note) }].slice(-ARTIFACT_LIMITS.versions)
    }
    this.save()
    return artifact
  }

  setPreview(userId: number, id: string, preview: Artifact['preview']): Artifact {
    const artifact = this.get(userId, id)
    artifact.preview = preview
    this.save()
    return artifact
  }

  remove(userId: number, id: string): void {
    const data = this.load()
    const list = data.users[String(userId)] ?? []
    const at = list.findIndex(a => a.id === id)
    if (at < 0) throw new ArtifactsError(`There is no artifact ${id}.`, 404)
    list.splice(at, 1)
    delete data.shares[id]
    this.save()
  }

  // --- Links ------------------------------------------------------------------------

  /** One link per artifact: a second share keeps the address and shows the new copy. */
  setShare(userId: number, id: string, copy: SharedCopy, days: number): Artifact {
    const artifact = this.get(userId, id)
    const { shares } = this.load()
    const at = this.now()
    const old = shares[id]
    const live = old && old.expiresAt > at
    shares[id] = { ...copy, token: live ? old.token : randomBytes(32).toString('base64url'), createdAt: live ? old.createdAt : at, expiresAt: at + days * 86_400_000 }
    artifact.share = view(shares[id])
    this.save()
    return artifact
  }

  stopShare(userId: number, id: string): Artifact {
    const artifact = this.get(userId, id)
    delete this.load().shares[id]
    artifact.share = null
    this.save()
    return artifact
  }

  byToken(token: string): { userId: number; share: StoredShare } | null {
    if (!SHARE_TOKEN.test(token)) return null
    const data = this.load()
    const id = Object.keys(data.shares).find(key => data.shares[key].token === token)
    if (!id) return null
    const user = Object.keys(data.users).find(key => data.users[key].some(a => a.id === id))
    return user ? { userId: Number(user), share: data.shares[id] } : null
  }
}
