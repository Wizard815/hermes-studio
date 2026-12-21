import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  ARTIFACT_ID, ARTIFACT_LIMITS, BUILT_IN_TYPES, TYPE_ID, block, builtInType, oneLine, sanitizeType,
  COMMENT_STATUSES, type Artifact, type ArtifactComment, type ArtifactType, type ArtifactVersion,
} from '../../../../../../shared/artifacts'

/**
 * `HERMES_WEB_UI_HOME/artifacts.json` (docs/artifacts.md): the types you
 * added or changed (Studio's own are in code), and each user's artifacts.
 */

export class ArtifactsError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

interface FileShape {
  types: Record<string, ArtifactType>
  users: Record<string, Artifact[]>
}

const empty = (): FileShape => ({ types: {}, users: {} })

function cleanVersion(raw: any): ArtifactVersion | null {
  if (!raw || typeof raw.content !== 'string') return null
  return { content: block(raw.content, ARTIFACT_LIMITS.content), data: block(raw.data, ARTIFACT_LIMITS.sample), at: Number(raw.at) || 0, by: raw.by === 'person' ? 'person' : 'agent', note: oneLine(raw.note, ARTIFACT_LIMITS.note) }
}

export function cleanComment(raw: any): ArtifactComment | null {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !/^c_[A-Za-z0-9]{4,20}$/.test(raw.id)) return null
  const text = block(raw.text, ARTIFACT_LIMITS.commentText).trim()
  if (!text) return null
  return {
    id: raw.id,
    x: Math.max(0, Math.min(100, Number(raw.x) || 0)),
    y: Math.max(0, Math.min(100_000, Number(raw.y) || 0)),
    target: oneLine(raw.target, ARTIFACT_LIMITS.target),
    text,
    version: Math.max(1, Math.round(Number(raw.version) || 1)),
    status: (COMMENT_STATUSES as readonly string[]).includes(raw.status) ? raw.status : 'new',
    replies: Array.isArray(raw.replies) ? raw.replies.slice(-ARTIFACT_LIMITS.replies).map((r: any) => ({ by: r?.by === 'agent' ? 'agent' : 'person', text: block(r?.text, ARTIFACT_LIMITS.commentText).trim(), at: Number(r?.at) || 0 })).filter((r: any) => r.text) : [],
    spot: raw.spot !== false,
    at: Number(raw.at) || 0,
  }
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
    versions: Array.isArray(raw.versions) ? raw.versions.map(cleanVersion).filter(Boolean).slice(-ARTIFACT_LIMITS.versions) as ArtifactVersion[] : [],
    comments: Array.isArray(raw.comments) ? raw.comments.map(cleanComment).filter(Boolean).slice(-ARTIFACT_LIMITS.comments) as ArtifactComment[] : [],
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

  create(userId: number, fields: Omit<Artifact, 'id' | 'versions' | 'comments' | 'createdAt' | 'updatedAt' | 'preview'>, note = ''): Artifact {
    const data = this.load()
    const list = data.users[String(userId)] ??= []
    if (list.length >= ARTIFACT_LIMITS.perUser) throw new ArtifactsError(`You have ${ARTIFACT_LIMITS.perUser} artifacts. Remove some on the Artifacts page first.`, 409)
    const at = this.now()
    const artifact: Artifact = {
      ...fields, id: `a_${randomUUID().replace(/-/g, '').slice(0, 12)}`, preview: null, comments: [],
      versions: [{ content: fields.content, data: fields.data, at, by: fields.by, note: oneLine(note, ARTIFACT_LIMITS.note) }],
      createdAt: at, updatedAt: at,
    }
    list.push(artifact)
    this.save()
    return artifact
  }

  /** A new version: the content and data change together and the old ones stay in versions. */
  update(userId: number, id: string, fields: Partial<Pick<Artifact, 'title' | 'content' | 'data' | 'feed' | 'checks' | 'by' | 'chat'>>, note = ''): Artifact {
    const artifact = this.get(userId, id)
    const changed = (fields.content !== undefined && fields.content !== artifact.content) || (fields.data !== undefined && fields.data !== artifact.data)
    Object.assign(artifact, Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)))
    artifact.updatedAt = this.now()
    if (changed) {
      artifact.preview = null
      artifact.versions = [...artifact.versions, { content: artifact.content, data: artifact.data, at: artifact.updatedAt, by: artifact.by, note: oneLine(note, ARTIFACT_LIMITS.note) }].slice(-ARTIFACT_LIMITS.versions)
    }
    this.save()
    return artifact
  }

  /** Changes the artifact's notes; `change` gets the list and returns the new one. Not a new version. */
  setComments(userId: number, id: string, change: (comments: ArtifactComment[]) => ArtifactComment[]): Artifact {
    const artifact = this.get(userId, id)
    artifact.comments = change(artifact.comments.map(c => ({ ...c, replies: [...c.replies] }))).slice(-ARTIFACT_LIMITS.comments)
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
    this.save()
  }
}
