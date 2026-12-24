import {
  ARTIFACT_LIMITS, DEFAULT_TYPE, SHARE_DAYS, TYPE_NAMES, block, isPaper, oneLine, parseJson, typeBrief,
  type Artifact, type ArtifactType, type CheckResult,
} from '../../../../../../shared/artifacts'
import { LAYOUT_GUIDE } from '../../../../../../shared/widget-layout'
import type { SourceInfo } from '../../../../../../shared/widget-sources'
import { checkArtifact } from './checks'
import { ArtifactsError, type ArtifactsFile, type StoredShare } from './store'

/**
 * Artifacts (docs/artifacts.md): any Studio chat makes one with
 * ekko_studio_use_artifacts, from a type (the template: rules, sample data,
 * starter, checks). Studio checks every answer in code, keeps versions, and
 * the Artifacts page shows, edits and keeps them. React code is never run
 * here; the browser runs it in a sealed frame.
 */

export interface ArtifactsDeps {
  file: ArtifactsFile
  /** House feed names (STUDIO_WIDGET_FEEDS) a dashboard or widget may read. */
  feeds?: () => string[]
  /** One feed's data, read live for a preview. */
  feed?: (name: string) => Promise<unknown>
  /** Apps and websites a widget button may open, by name (STUDIO_WIDGET_LINKS and the house apps). */
  links?: () => WidgetLink[]
  /** What each house source holds (names and field shapes), for the model. */
  catalog?: () => Promise<SourceInfo[]>
  /** Makes a Studio Own widget from a checked widget draft. */
  addWidget?: (userId: number, draft: unknown) => { id: string; title: string }
  /** Whether this Studio lets people make links (STUDIO_ARTIFACT_SHARING). */
  sharing?: () => boolean
  /** Whether the person who made a link may still use Studio; their links stop with their account. */
  active?: (userId: number) => boolean
}

export interface WidgetLink { name: string; about: string }

export interface Caller { id?: string | number | null; role?: string | null }

export interface MakeInput { type?: unknown; title?: unknown; content?: unknown; data?: unknown; feed?: unknown; note?: unknown }

export const TOOL_ACTIONS = ['types', 'type', 'create', 'update', 'get', 'list'] as const

const linkTo = (id: string) => `/artifacts?open=${encodeURIComponent(id)}`

/** What the model is told back: short, with the failures in words. */
function report(artifact: Artifact, results: CheckResult[]) {
  const failed = results.filter(r => !r.ok)
  return {
    id: artifact.id,
    type: artifact.type,
    title: artifact.title,
    link: linkTo(artifact.id),
    versions: artifact.versions.length,
    checks: failed.length ? failed.map(r => `${r.level === 'must' ? 'MUST' : 'should'} ${r.id}: ${r.detail}`) : ['all passed'],
    ...(failed.length ? { next: `To fix or change it, call update with id ${artifact.id}; create would leave your person with a second copy.` } : {}),
    preview: artifact.preview ? (artifact.preview.ok ? 'drew without errors' : `error while drawing: ${artifact.preview.error}`) : 'not opened yet',
  }
}

export class ArtifactsService {
  constructor(private readonly deps: ArtifactsDeps) {}

  feeds(): string[] { return this.deps.feeds?.() ?? [] }
  links(): WidgetLink[] { return this.deps.links?.() ?? [] }
  private checkExtras() { return { feeds: this.feeds(), links: this.links().map(link => link.name) } }

  // --- Types -------------------------------------------------------------------

  types(): ArtifactType[] { return this.deps.file.types() }
  type(id: string): ArtifactType {
    const known = this.types().some(type => type.id === id)
    return this.deps.file.type((known ? id : TYPE_NAMES[id.toLowerCase()] ?? id) || DEFAULT_TYPE)
  }
  saveType(raw: unknown, id?: string): ArtifactType { return this.deps.file.saveType(raw, id) }
  removeType(id: string): ArtifactType | null { return this.deps.file.removeType(id) }

  // --- Artifacts -------------------------------------------------------------------

  list(userId: number, chat?: string): Artifact[] {
    const all = this.deps.file.list(userId)
    return chat ? all.filter(a => a.chat === chat) : all
  }

  get(userId: number, id: string): Artifact { return this.deps.file.get(userId, id) }

  private cleanData(value: unknown): string {
    if (value === undefined || value === null || value === '') return ''
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
    if (text.length > ARTIFACT_LIMITS.sample) throw new ArtifactsError(`Data is at most ${ARTIFACT_LIMITS.sample / 1000} KB; give a smaller sample.`, 413)
    const parsed = parseJson(text)
    if (!parsed.ok) throw new ArtifactsError(`data is not JSON: ${parsed.error}`)
    return block(text, ARTIFACT_LIMITS.sample)
  }

  private cleanFeed(value: unknown): string {
    const name = oneLine(value, 24)
    if (!name) return ''
    if (!this.feeds().includes(name)) throw new ArtifactsError(`There is no house feed "${name}". Feeds: ${this.feeds().join(', ') || 'none are set up (STUDIO_WIDGET_FEEDS)'}.`, 404)
    return name
  }

  private cleanContent(value: unknown): string {
    const text = typeof value === 'string' ? value : value && typeof value === 'object' ? JSON.stringify(value, null, 2) : ''
    if (!text.trim()) throw new ArtifactsError('Give the content: the whole component (React), the widget JSON, or the text of the document, diagram or slides.')
    if (text.length > ARTIFACT_LIMITS.content) throw new ArtifactsError(`An artifact is at most ${ARTIFACT_LIMITS.content / 1000} KB (this one is ${Math.ceil(text.length / 1000)} KB).`, 413)
    return block(text, ARTIFACT_LIMITS.content)
  }

  /** Runs the checks; a failed must check stops the save with every reason in words. */
  private async check(content: string, type: ArtifactType) {
    const outcome = await checkArtifact(content, type, this.checkExtras())
    if (!outcome.passed) {
      const failed = outcome.results.filter(r => !r.ok && r.level === 'must').map(r => `${r.id}: ${r.detail}`)
      throw new ArtifactsError(`Not saved: it fails ${failed.length === 1 ? 'a check' : `${failed.length} checks`} it must pass. ${failed.join(' ')} Fix it and send the whole thing again.`, 422)
    }
    return outcome
  }

  async create(userId: number, input: MakeInput, by: Artifact['by'], chat = '') {
    const type = this.type(oneLine(input.type, 32) || DEFAULT_TYPE)
    const content = this.cleanContent(input.content)
    const outcome = await this.check(content, type)
    const title = oneLine(input.title, ARTIFACT_LIMITS.title) || `${type.name} ${new Date().toISOString().slice(0, 10)}`
    const artifact = this.deps.file.create(userId, {
      type: type.id, title, content, data: isPaper(type.stack) ? '' : this.cleanData(input.data), feed: isPaper(type.stack) ? '' : this.cleanFeed(input.feed), chat: oneLine(chat, 120), by, checks: outcome.results,
    }, oneLine(input.note, ARTIFACT_LIMITS.note))
    return { artifact, report: report(artifact, outcome.results) }
  }

  /** `before` runs again right before the save, since a person may save while the checks run. */
  async update(userId: number, id: string, input: MakeInput, by: Artifact['by'], before?: (current: Artifact) => void) {
    const current = this.get(userId, id)
    const type = this.type(current.type)
    const content = input.content === undefined ? current.content : this.cleanContent(input.content)
    const outcome = await this.check(content, type)
    before?.(this.get(userId, id))
    const paper = isPaper(type.stack)
    const artifact = this.deps.file.update(userId, id, {
      title: input.title === undefined ? undefined : (oneLine(input.title, ARTIFACT_LIMITS.title) || current.title),
      content,
      data: paper || input.data === undefined ? undefined : this.cleanData(input.data),
      feed: paper || input.feed === undefined ? undefined : this.cleanFeed(input.feed),
      checks: outcome.results,
      by,
    }, oneLine(input.note, ARTIFACT_LIMITS.note))
    return { artifact, report: report(artifact, outcome.results) }
  }

  /** The newest version each chat has read, as "chat artifact" -> its time. */
  private readonly readByChat = new Map<string, number>()

  /**
   * A chat sends the whole content from memory, so it would undo what the person
   * changed by hand. The first try is refused with the person's version to start from.
   */
  private keepHandEdits(current: Artifact, chat: string) {
    const newest = current.versions.at(-1)
    const key = `${chat} ${current.id}`
    if (newest?.by !== 'person' || this.readByChat.get(key) === newest.at) return
    this.readByChat.set(key, newest.at)
    throw new ArtifactsError(`Not saved: your person changed this by hand (version ${current.versions.length}). Start from their version below, keep their changes, and send update again with the whole content.\n\n${current.content}`, 409)
  }

  /** Brings back an earlier version as the newest one. */
  async revert(userId: number, id: string, version: unknown) {
    const current = this.get(userId, id)
    const at = Math.round(Number(version))
    const old = current.versions[at]
    if (!Number.isInteger(at) || !old) throw new ArtifactsError(`There is no version ${version}; this artifact has ${current.versions.length}.`, 404)
    return this.update(userId, id, { content: old.content, data: old.data, note: `Back to version ${at + 1}` }, 'person')
  }

  remove(userId: number, id: string): void { this.deps.file.remove(userId, id) }

  /**
   * What the page's preview draws: the compiled script (or checked widget),
   * and the data: a live feed when one is set, else the artifact's own, else
   * the type's sample. Checked again, so a hand edit to the file can't slip by.
   */
  async preview(userId: number, id: string) {
    const artifact = this.get(userId, id)
    const type = this.type(artifact.type)
    const outcome = await checkArtifact(artifact.content, type, this.checkExtras())
    let data = artifact.data || type.sample
    let dataError = ''
    if (artifact.feed && this.deps.feed) {
      try { data = JSON.stringify(await this.deps.feed(artifact.feed)) } catch (error) {
        dataError = `The house feed "${artifact.feed}" did not answer (${error instanceof Error ? error.message.slice(0, 120) : String(error)}); showing the sample instead.`
      }
    }
    const parsed = parseJson(data)
    return { stack: type.stack, compiled: outcome.compiled, passed: outcome.passed, checks: outcome.results, data: parsed.ok ? parsed.value : {}, dataError, ...(type.stack === 'widget' ? { links: this.links() } : {}) }
  }

  /** The page tells Studio whether the artifact drew, so the chat's model can read it back. */
  reportPreview(userId: number, id: string, input: { ok?: unknown; error?: unknown }): Artifact {
    return this.deps.file.setPreview(userId, id, { ok: input.ok === true, error: input.ok === true ? '' : oneLine(input.error, 400) || 'It did not draw.', at: Date.now() })
  }

  /** A widget artifact becomes a Studio Own widget (docs/widgets.md); it is checked again there. */
  async addToPhone(userId: number, id: string) {
    const artifact = this.get(userId, id)
    const type = this.type(artifact.type)
    if (type.stack !== 'widget') throw new ArtifactsError('Only widget artifacts go on the phone.')
    if (!this.deps.addWidget) throw new ArtifactsError('Widgets are not set up on this Studio.', 503)
    const outcome = await this.check(artifact.content, type)
    const draft = JSON.parse(outcome.compiled)
    return this.deps.addWidget(userId, { ...draft, title: draft.title || artifact.title })
  }

  // --- Links that open without a Studio login --------------------------------------------

  sharing(): boolean { return this.deps.sharing?.() ?? true }

  /**
   * Makes the person's link, or points it at the newest version. The link shows a copy
   * from now (a house feed's numbers too), so later work on the artifact stays private
   * until they press Update. Only the person's own page calls this, never a chat's tool.
   */
  async share(userId: number, id: string, days: unknown): Promise<Artifact> {
    if (!this.sharing()) throw new ArtifactsError('Links are turned off on this Studio (STUDIO_ARTIFACT_SHARING).', 403)
    const artifact = this.get(userId, id)
    const type = this.type(artifact.type)
    if (type.stack === 'widget') throw new ArtifactsError('A widget is drawn by the phone, so it has no link.')
    const length = Number(days ?? 30)
    if (!(SHARE_DAYS as readonly number[]).includes(length)) throw new ArtifactsError(`A link lasts ${SHARE_DAYS.join(', ')} days.`)
    const { content } = artifact
    const versionAt = artifact.versions.at(-1)?.at ?? 0
    await this.check(content, type)
    let data = isPaper(type.stack) ? '' : artifact.data || type.sample
    if (artifact.feed && this.deps.feed) {
      try { data = JSON.stringify(await this.deps.feed(artifact.feed)) ?? '' } catch {
        throw new ArtifactsError(`Not shared: the house feed "${artifact.feed}" did not answer, so there are no numbers to show. Try again when it is back.`, 502)
      }
      if (data.length > ARTIFACT_LIMITS.sharedData) throw new ArtifactsError(`Not shared: the house feed "${artifact.feed}" holds too much for a link.`, 413)
    }
    return this.deps.file.setShare(userId, id, { stack: type.stack, title: artifact.title, content, data, versionAt }, length)
  }

  unshare(userId: number, id: string): Artifact { return this.deps.file.stopShare(userId, id) }

  /**
   * Who may open a link, in one place: today anyone who has it, until it expires, its
   * person stops it, their account is off, or sharing is turned off. All look the same from outside.
   */
  shared(token: string): StoredShare | null {
    if (!this.sharing()) return null
    const found = this.deps.file.byToken(token)
    if (!found || found.share.expiresAt <= Date.now() || !(this.deps.active?.(found.userId) ?? true)) return null
    return found.share
  }

  // --- The chats' tool -------------------------------------------------------------

  async run(action: string, input: Record<string, any>, owner: number, chat: string) {
    switch (action) {
      case 'types':
        return { types: this.types().map(t => ({ id: t.id, name: t.name, stack: t.stack, about: t.about, default: t.id === DEFAULT_TYPE })), hint: 'Call type with the id you need, then create.' }
      case 'type': {
        const type = this.type(oneLine(input.type ?? input.id, 32) || DEFAULT_TYPE)
        const sources = type.stack === 'widget' || type.checks.includes('uses-data') ? await this.deps.catalog?.().catch(() => []) ?? [] : []
        return { ...typeBrief(type, { layoutGuide: LAYOUT_GUIDE, feeds: this.feeds() }), ...(type.stack === 'widget' ? { links: this.links() } : {}), ...(sources.length ? { sources } : {}) }
      }
      case 'create':
        return (await this.create(owner, input, 'agent', chat)).report
      case 'update': {
        const id = oneLine(input.id ?? input.artifact, 60)
        if (!id) throw new ArtifactsError('Give the artifact\'s id (from create or list).')
        const keep = (current: Artifact) => { if (input.content !== undefined) this.keepHandEdits(current, chat) }
        keep(this.get(owner, id))
        return (await this.update(owner, id, input, 'agent', keep)).report
      }
      case 'get': {
        const artifact = this.get(owner, oneLine(input.id ?? input.artifact, 60))
        this.readByChat.set(`${chat} ${artifact.id}`, artifact.versions.at(-1)?.at ?? 0)
        return { ...report(artifact, artifact.checks), content: artifact.content, data: artifact.data || '(the type\'s sample)', feed: artifact.feed || undefined }
      }
      case 'list': {
        const all = input.all === true
        return { artifacts: this.list(owner, all ? undefined : chat).slice(0, 40).map(a => ({ id: a.id, type: a.type, title: a.title, versions: a.versions.length, link: linkTo(a.id), updatedAt: a.updatedAt })), ...(all ? {} : { hint: 'Only this chat\'s; give {"all": true} for every one of your person\'s.' }) }
      }
    }
    throw new ArtifactsError(`Unknown artifacts action "${action}". Use one of: types, type, create, update, get, list.`)
  }
}
