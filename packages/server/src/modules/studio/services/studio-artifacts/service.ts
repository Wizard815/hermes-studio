import {
  ARTIFACT_LIMITS, DEFAULT_TYPE, block, oneLine, parseJson, typeBrief,
  type Artifact, type ArtifactComment, type ArtifactType, type CheckResult,
} from '../../../../../../shared/artifacts'
import { randomUUID } from 'node:crypto'
import { LAYOUT_GUIDE } from '../../../../../../shared/widget-layout'
import type { SourceInfo } from '../../../../../../shared/widget-sources'
import { checkArtifact } from './checks'
import { ArtifactsError, type ArtifactsFile } from './store'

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
  /** What each house source holds (names and field shapes), for the model. */
  catalog?: () => Promise<SourceInfo[]>
  /** Makes a Studio Own widget from a checked widget draft. */
  addWidget?: (userId: number, draft: unknown) => { id: string; title: string }
  /** Starts a turn in a chat with this message (it does not wait for the answer). */
  sendToChat?: (input: { chat: string; text: string; display: string; caller: Caller | null }) => Promise<void>
  /** Whether the chat is running a turn now. */
  chatBusy?: (chat: string) => boolean
  /** Whether the chat is the caller's own (for picking a chat on the page). */
  ownsChat?: (chat: string, caller: Caller | null) => boolean
}

export interface Caller { id?: string | number | null; role?: string | null }

export interface MakeInput { type?: unknown; title?: unknown; content?: unknown; data?: unknown; feed?: unknown; note?: unknown }

export const TOOL_ACTIONS = ['types', 'type', 'create', 'update', 'get', 'list', 'notes', 'answer'] as const

export interface NoteInput { x?: unknown; y?: unknown; target?: unknown; text?: unknown; spot?: unknown }

const OPEN = new Set(['new', 'sent'])
const noteId = () => `c_${randomUUID().replace(/-/g, '').slice(0, 10)}`

/** Where a note points, in words for the model. */
function place(note: ArtifactComment, stack: string): string {
  if (!note.spot) return 'the whole artifact'
  const at = stack === 'widget' ? `${Math.round(note.x)}% across, ${Math.round(note.y)}% down` : `${Math.round(note.x)}% across, ${Math.round(note.y)} px down`
  return `${note.target || 'a spot'} (${at})`
}

/** The notes as the model reads them: open ones in full, with their threads. */
function notesForModel(artifact: Artifact, stack: string, only?: Set<string>) {
  return artifact.comments
    .filter(c => (only ? only.has(c.id) : OPEN.has(c.status)))
    .map(c => ({
      comment: c.id,
      on: place(c, stack),
      note: c.text,
      leftOnVersion: c.version,
      status: c.status,
      ...(c.replies.length ? { thread: c.replies.map(r => `${r.by === 'agent' ? 'you' : 'person'}: ${r.text}`) } : {}),
    }))
}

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
    preview: artifact.preview ? (artifact.preview.ok ? 'drew without errors' : `error while drawing: ${artifact.preview.error}`) : 'not opened yet',
  }
}

export class ArtifactsService {
  constructor(private readonly deps: ArtifactsDeps) {}

  feeds(): string[] { return this.deps.feeds?.() ?? [] }

  // --- Types -------------------------------------------------------------------

  types(): ArtifactType[] { return this.deps.file.types() }
  type(id: string): ArtifactType { return this.deps.file.type(id || DEFAULT_TYPE) }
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
    if (!text.trim()) throw new ArtifactsError('Give the content: the whole component (React) or the widget JSON.')
    if (text.length > ARTIFACT_LIMITS.content) throw new ArtifactsError(`An artifact is at most ${ARTIFACT_LIMITS.content / 1000} KB (this one is ${Math.ceil(text.length / 1000)} KB).`, 413)
    return block(text, ARTIFACT_LIMITS.content)
  }

  /** Runs the checks; a failed must check stops the save with every reason in words. */
  private check(content: string, type: ArtifactType) {
    const outcome = checkArtifact(content, type, { feeds: this.feeds() })
    if (!outcome.passed) {
      const failed = outcome.results.filter(r => !r.ok && r.level === 'must').map(r => `${r.id}: ${r.detail}`)
      throw new ArtifactsError(`Not saved: it fails ${failed.length === 1 ? 'a check' : `${failed.length} checks`} it must pass. ${failed.join(' ')} Fix it and send the whole thing again.`, 422)
    }
    return outcome
  }

  create(userId: number, input: MakeInput, by: Artifact['by'], chat = '') {
    const type = this.type(oneLine(input.type, 32) || DEFAULT_TYPE)
    const content = this.cleanContent(input.content)
    const outcome = this.check(content, type)
    const title = oneLine(input.title, ARTIFACT_LIMITS.title) || `${type.name} ${new Date().toISOString().slice(0, 10)}`
    const artifact = this.deps.file.create(userId, {
      type: type.id, title, content, data: this.cleanData(input.data), feed: this.cleanFeed(input.feed), chat: oneLine(chat, 120), by, checks: outcome.results,
    }, oneLine(input.note, ARTIFACT_LIMITS.note))
    return { artifact, report: report(artifact, outcome.results) }
  }

  update(userId: number, id: string, input: MakeInput, by: Artifact['by']) {
    const current = this.get(userId, id)
    const type = this.type(current.type)
    const content = input.content === undefined ? current.content : this.cleanContent(input.content)
    const outcome = this.check(content, type)
    const artifact = this.deps.file.update(userId, id, {
      title: input.title === undefined ? undefined : (oneLine(input.title, ARTIFACT_LIMITS.title) || current.title),
      content,
      data: input.data === undefined ? undefined : this.cleanData(input.data),
      feed: input.feed === undefined ? undefined : this.cleanFeed(input.feed),
      checks: outcome.results,
      by,
    }, oneLine(input.note, ARTIFACT_LIMITS.note))
    return { artifact, report: report(artifact, outcome.results) }
  }

  /** Brings back an earlier version as the newest one. */
  revert(userId: number, id: string, version: unknown) {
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
    const outcome = checkArtifact(artifact.content, type, { feeds: this.feeds() })
    let data = artifact.data || type.sample
    let dataError = ''
    if (artifact.feed && this.deps.feed) {
      try { data = JSON.stringify(await this.deps.feed(artifact.feed)) } catch (error) {
        dataError = `The house feed "${artifact.feed}" did not answer (${error instanceof Error ? error.message.slice(0, 120) : String(error)}); showing the sample instead.`
      }
    }
    const parsed = parseJson(data)
    return { stack: type.stack, compiled: outcome.compiled, passed: outcome.passed, checks: outcome.results, data: parsed.ok ? parsed.value : {}, dataError }
  }

  /** The page tells Studio whether the artifact drew, so the chat's model can read it back. */
  reportPreview(userId: number, id: string, input: { ok?: unknown; error?: unknown }): Artifact {
    return this.deps.file.setPreview(userId, id, { ok: input.ok === true, error: input.ok === true ? '' : oneLine(input.error, 400) || 'It did not draw.', at: Date.now() })
  }

  /** A widget artifact becomes a Studio Own widget (docs/widgets.md); it is checked again there. */
  addToPhone(userId: number, id: string) {
    const artifact = this.get(userId, id)
    const type = this.type(artifact.type)
    if (type.stack !== 'widget') throw new ArtifactsError('Only widget artifacts go on the phone.')
    if (!this.deps.addWidget) throw new ArtifactsError('Widgets are not set up on this Studio.', 503)
    const outcome = this.check(artifact.content, type)
    const draft = JSON.parse(outcome.compiled)
    return this.deps.addWidget(userId, { ...draft, title: draft.title || artifact.title })
  }

  // --- Notes (pins and asks) -------------------------------------------------------

  private cleanText(value: unknown): string {
    const text = block(value, ARTIFACT_LIMITS.commentText).trim()
    if (!text) throw new ArtifactsError('Write the note first: what should change?')
    return text
  }

  private findNote(artifact: Artifact, commentId: string): ArtifactComment {
    const found = artifact.comments.find(c => c.id === commentId)
    if (!found) throw new ArtifactsError(`There is no note ${commentId} on this artifact.`, 404)
    return found
  }

  /** A note on a spot (a pin) or, with spot false, on the whole artifact. Not sent yet. */
  addNote(userId: number, id: string, input: NoteInput): { artifact: Artifact; note: ArtifactComment } {
    const text = this.cleanText(input.text)
    const current = this.get(userId, id)
    if (current.comments.filter(c => c.status !== 'done').length >= ARTIFACT_LIMITS.comments) throw new ArtifactsError(`This artifact has ${ARTIFACT_LIMITS.comments} open notes. Mark some Done or remove them first.`, 409)
    const spot = input.spot !== false
    const note: ArtifactComment = {
      id: noteId(),
      x: spot ? Math.max(0, Math.min(100, Number(input.x) || 0)) : 0,
      y: spot ? Math.max(0, Math.min(100_000, Number(input.y) || 0)) : 0,
      target: spot ? oneLine(input.target, ARTIFACT_LIMITS.target) : '',
      text,
      version: Math.max(1, current.versions.length),
      status: 'new',
      replies: [],
      spot,
      at: Date.now(),
    }
    // Done notes go first when the list is full, so open ones are never dropped.
    const artifact = this.deps.file.setComments(userId, id, list => {
      const next = [...list, note]
      while (next.length > ARTIFACT_LIMITS.comments) {
        const done = next.findIndex(c => c.status === 'done')
        next.splice(done >= 0 ? done : 0, 1)
      }
      return next
    })
    return { artifact, note }
  }

  /** The person answers on a note: it is open again and goes with the next send. */
  replyNote(userId: number, id: string, commentId: string, text: unknown): Artifact {
    const words = this.cleanText(text)
    this.findNote(this.get(userId, id), commentId)
    return this.deps.file.setComments(userId, id, list => list.map(c => c.id !== commentId ? c : {
      ...c, status: 'new', replies: [...c.replies, { by: 'person' as const, text: words, at: Date.now() }].slice(-ARTIFACT_LIMITS.replies),
    }))
  }

  /** Done (handled) or open again. */
  markNote(userId: number, id: string, commentId: string, done: boolean): Artifact {
    this.findNote(this.get(userId, id), commentId)
    return this.deps.file.setComments(userId, id, list => list.map(c => c.id !== commentId ? c : {
      ...c, status: done ? 'done' : (c.replies.at(-1)?.by === 'agent' ? 'answered' : 'new'),
    }))
  }

  removeNote(userId: number, id: string, commentId: string): Artifact {
    this.findNote(this.get(userId, id), commentId)
    return this.deps.file.setComments(userId, id, list => list.filter(c => c.id !== commentId))
  }

  /**
   * Sends every note not sent yet to the chat that made the artifact (or the
   * chat the person picks), as one message. The chat changes the artifact
   * and answers on each note with the answer action. It does not wait.
   */
  async sendNotes(userId: number, id: string, input: { chat?: unknown }, caller: Caller | null) {
    let artifact = this.get(userId, id)
    if (!this.deps.sendToChat) throw new ArtifactsError('Chats are not ready on this Studio yet. Try again in a minute.', 503)
    const picked = oneLine(input.chat, 120)
    let chat = artifact.chat
    if (picked && picked !== chat) {
      if (!this.deps.ownsChat?.(picked, caller)) throw new ArtifactsError('That chat is not yours, or it is gone. Pick another one.', 403)
      chat = picked
    }
    if (!chat) throw new ArtifactsError('This artifact was made on this page, so no chat made it. Pick a chat to send the notes to.', 400)
    const fresh = artifact.comments.filter(c => c.status === 'new')
    if (!fresh.length) throw new ArtifactsError('There are no new notes to send. Add a note or reply on one first.')
    if (this.deps.chatBusy?.(chat)) throw new ArtifactsError('That chat is answering something now. Send the notes when it is done.', 409)
    const type = this.type(artifact.type)
    const ids = new Set(fresh.map(c => c.id))
    const notes = notesForModel(artifact, type.stack, ids)
    const lines = notes.map((n, i) => {
      const thread = n.thread ? `\n   Earlier on this note: ${n.thread.join(' | ')}` : ''
      return `${i + 1}. [${n.comment}] On ${n.on}: ${n.note}${thread}`
    })
    const text = [
      `The person left ${notes.length === 1 ? 'a note' : `${notes.length} notes`} on the artifact "${artifact.title}" (id ${artifact.id}, type ${type.id}, version ${artifact.versions.length}, ${linkTo(artifact.id)}).`,
      '',
      ...lines,
      '',
      `Do this: call ekko_studio_use_artifacts with action "get" and {"id": "${artifact.id}"} for the current content. Make the changes and save them with action "update" ({"id", "content": the whole thing, "note": what changed}); one update for all the notes is best.`,
      `Then answer every note with action "answer": {"id": "${artifact.id}", "comment": "<note id>", "text": "what you changed, or why not, or your question", "done": true when it is handled}. If a note is unclear, answer with a question and done false instead of guessing.`,
    ].join('\n')
    const display = `📌 ${notes.length === 1 ? '1 note' : `${notes.length} notes`} on "${artifact.title}"`
    if (chat !== artifact.chat) artifact = this.deps.file.update(userId, id, { chat })
    artifact = this.deps.file.setComments(userId, id, list => list.map(c => ids.has(c.id) ? { ...c, status: 'sent' } : c))
    await this.deps.sendToChat({ chat, text, display, caller })
    return { artifact, sent: notes.length, chat }
  }

  /** The chat answers on a note (the answer tool action). */
  answerNote(userId: number, id: string, input: Record<string, any>): Artifact {
    const commentId = oneLine(input.comment ?? input.note, 40)
    if (!commentId) throw new ArtifactsError('Give the note\'s id as "comment" (like c_ab12cd34ef, from the message or the notes action).')
    const text = this.cleanText(input.text)
    this.findNote(this.get(userId, id), commentId)
    return this.deps.file.setComments(userId, id, list => list.map(c => c.id !== commentId ? c : {
      ...c,
      status: input.done === true ? 'done' : 'answered',
      replies: [...c.replies, { by: 'agent' as const, text, at: Date.now() }].slice(-ARTIFACT_LIMITS.replies),
    }))
  }

  // --- The chats' tool -------------------------------------------------------------

  async run(action: string, input: Record<string, any>, owner: number, chat: string) {
    switch (action) {
      case 'types':
        return { types: this.types().map(t => ({ id: t.id, name: t.name, stack: t.stack, about: t.about, default: t.id === DEFAULT_TYPE })), hint: 'Call type with the id you need, then create.' }
      case 'type': {
        const type = this.type(oneLine(input.type ?? input.id, 32) || DEFAULT_TYPE)
        const sources = type.stack === 'widget' || type.checks.includes('uses-data') ? await this.deps.catalog?.().catch(() => []) ?? [] : []
        return { ...typeBrief(type, { layoutGuide: LAYOUT_GUIDE, feeds: this.feeds() }), ...(sources.length ? { sources } : {}) }
      }
      case 'create':
        return this.create(owner, input, 'agent', chat).report
      case 'update': {
        const id = oneLine(input.id ?? input.artifact, 60)
        if (!id) throw new ArtifactsError('Give the artifact\'s id (from create or list).')
        return this.update(owner, id, input, 'agent').report
      }
      case 'get': {
        const artifact = this.get(owner, oneLine(input.id ?? input.artifact, 60))
        const notes = notesForModel(artifact, this.type(artifact.type).stack)
        return { ...report(artifact, artifact.checks), content: artifact.content, data: artifact.data || '(the type\'s sample)', feed: artifact.feed || undefined, ...(notes.length ? { notes } : {}) }
      }
      case 'notes': {
        const artifact = this.get(owner, oneLine(input.id ?? input.artifact, 60))
        const all = input.all === true
        const notes = all
          ? notesForModel(artifact, this.type(artifact.type).stack, new Set(artifact.comments.map(c => c.id)))
          : notesForModel(artifact, this.type(artifact.type).stack)
        return { id: artifact.id, notes, ...(notes.length ? {} : { hint: all ? 'No notes on this artifact.' : 'No open notes. Give {"all": true} for answered and done ones too.' }) }
      }
      case 'answer': {
        const id = oneLine(input.id ?? input.artifact, 60)
        if (!id) throw new ArtifactsError('Give the artifact\'s id.')
        const artifact = this.answerNote(owner, id, input)
        const open = artifact.comments.filter(c => OPEN.has(c.status)).length
        return { ok: true, open, ...(open ? { hint: `${open} note${open === 1 ? '' : 's'} still waiting for an answer.` } : {}) }
      }
      case 'list': {
        const all = input.all === true
        return { artifacts: this.list(owner, all ? undefined : chat).slice(0, 40).map(a => ({ id: a.id, type: a.type, title: a.title, versions: a.versions.length, link: linkTo(a.id), updatedAt: a.updatedAt })), ...(all ? {} : { hint: 'Only this chat\'s; give {"all": true} for every one of your person\'s.' }) }
      }
    }
    throw new ArtifactsError(`Unknown artifacts action "${action}". Use one of: ${TOOL_ACTIONS.join(', ')}.`)
  }
}
