import { getDb, isSqliteAvailable } from '../../infrastructure/database'
import { SESSIONS_TABLE } from '../../infrastructure/database/schemas'
import { getSession } from '../../public/sessions'

/**
 * Chat notes (docs/chat-notes.md): a few small, labelled notes pinned to one
 * chat, like Letta's memory blocks. The person edits them in the chat menu;
 * the chat's agent edits them with ekko_studio_use_chat_notes. Every turn of
 * the chat gets them in its instructions (the system prompt), so they survive
 * compression: they are never part of the message history that gets squeezed.
 *
 * Stored as JSON in sessions.chat_notes. Kept small on purpose: they cost
 * tokens on every turn, and changing one changes the prompt's start (a local
 * model reads the prompt again once).
 */

export const NOTES_MAX = 8
export const LABEL_MAX = 40
export const VALUE_MAX = 2_000
export const TOTAL_MAX = 6_000
export const NOTE_ACTIONS = ['list', 'set', 'append', 'replace', 'delete'] as const
export type NoteAction = typeof NOTE_ACTIONS[number]

export interface ChatNote {
  label: string
  value: string
  updated_at: number
  /** Who wrote it last: 'person' or 'agent'. */
  by: 'person' | 'agent'
}

export interface NotesCaller { id?: string | number | null; role?: string | null }
export interface NotesChat { id: string; user_id?: string | number | null; studio_user_id?: string | number | null }

export interface ChatNotesDeps {
  getChat?: (id: string) => NotesChat | null
  read?: (id: string) => string | null
  write?: (id: string, json: string | null) => void
  now?: () => number
}

const LABEL = /^[A-Za-z0-9][A-Za-z0-9 _.-]*$/

function fail(message: string, status: number): never {
  throw Object.assign(new Error(message), { status })
}

function dbRead(id: string): string | null {
  if (!isSqliteAvailable()) return null
  const row = getDb()!.prepare(`SELECT chat_notes FROM ${SESSIONS_TABLE} WHERE id = ?`).get(id) as { chat_notes?: string | null } | undefined
  return row?.chat_notes ?? null
}

function dbWrite(id: string, json: string | null): void {
  if (!isSqliteAvailable()) fail('Studio\'s database is not ready', 503)
  getDb()!.prepare(`UPDATE ${SESSIONS_TABLE} SET chat_notes = ? WHERE id = ?`).run(json, id)
}

/** A note's text can't close the block it sits in. */
const fence = (value: string) => value.replace(/<\/?(chat_notes|note)\b[^>]*>/gi, match => match.replace('<', '‹').replace('>', '›'))

export class ChatNotes {
  constructor(private readonly deps: ChatNotesDeps = {}) {}

  private now(): number { return (this.deps.now ?? Date.now)() }

  /** The chat, if `caller` may see it: theirs, or any for a super admin. A null caller is Studio itself. */
  chat(id: unknown, caller: NotesCaller | null | undefined): NotesChat {
    const sid = String(id ?? '').trim()
    if (!sid) fail('Name the chat', 400)
    const row = (this.deps.getChat ?? (value => getSession(value) as NotesChat | null))(sid)
    if (!row) fail(`No chat ${sid}`, 404)
    if (caller !== null && caller?.role !== 'super_admin') {
      const me = String(caller?.id ?? '')
      const owner = String(row.studio_user_id ?? row.user_id ?? '')
      if (!me || (owner && owner !== me)) fail('That chat is not yours', 403)
    }
    return row
  }

  /** The chat's notes, oldest first. Unreadable JSON counts as none. */
  read(sessionId: string): ChatNote[] {
    const raw = (this.deps.read ?? dbRead)(sessionId)
    if (!raw) return []
    try {
      const list = JSON.parse(raw)
      if (!Array.isArray(list)) return []
      return list
        .filter(item => item && typeof item.label === 'string' && typeof item.value === 'string')
        .map(item => ({ label: item.label, value: item.value, updated_at: Number(item.updated_at) || 0, by: item.by === 'agent' ? 'agent' : 'person' }))
    } catch {
      return []
    }
  }

  private save(sessionId: string, notes: ChatNote[]): ChatNote[] {
    const total = notes.reduce((sum, note) => sum + note.label.length + note.value.length, 0)
    if (total > TOTAL_MAX) fail(`Chat notes are full (${total} of ${TOTAL_MAX} characters). Shorten or delete a note first.`, 413)
    ;(this.deps.write ?? dbWrite)(sessionId, notes.length ? JSON.stringify(notes) : null)
    return notes
  }

  private label(value: unknown): string {
    const label = String(value ?? '').trim().replace(/\s+/g, ' ')
    if (!label || label.length > LABEL_MAX || !LABEL.test(label)) fail(`A note's label is 1-${LABEL_MAX} letters, digits, spaces, dots, dashes or underscores, e.g. rules`, 400)
    return label
  }

  private value(value: unknown): string {
    const text = String(value ?? '').replace(/\r\n?/g, '\n').trim()
    if (text.length > VALUE_MAX) fail(`A note holds at most ${VALUE_MAX} characters (this one has ${text.length}). Keep it short: facts and rules, not a transcript.`, 413)
    return text
  }

  /** Sets a note's text; a new label adds a note. Empty text deletes it. */
  set(sessionId: string, label: unknown, value: unknown, by: ChatNote['by']): ChatNote[] {
    const name = this.label(label)
    const text = this.value(value)
    const notes = this.read(sessionId)
    const at = notes.findIndex(note => note.label.toLowerCase() === name.toLowerCase())
    if (!text) return at < 0 ? notes : this.save(sessionId, notes.filter((_, index) => index !== at))
    const note: ChatNote = { label: at < 0 ? name : notes[at].label, value: text, updated_at: this.now(), by }
    if (at < 0) {
      if (notes.length >= NOTES_MAX) fail(`A chat has at most ${NOTES_MAX} notes. Add to an existing one instead.`, 409)
      return this.save(sessionId, [...notes, note])
    }
    return this.save(sessionId, notes.map((item, index) => index === at ? note : item))
  }

  /** Adds a line to a note (making it if needed), like Letta's core_memory_append. */
  append(sessionId: string, label: unknown, text: unknown, by: ChatNote['by']): ChatNote[] {
    const name = this.label(label)
    const line = this.value(text)
    if (!line) fail('Give the text to add', 400)
    const current = this.read(sessionId).find(note => note.label.toLowerCase() === name.toLowerCase())
    return this.set(sessionId, name, current?.value ? `${current.value}\n${line}` : line, by)
  }

  /** Replaces one exact piece of a note, like Letta's core_memory_replace. */
  replace(sessionId: string, label: unknown, old: unknown, next: unknown, by: ChatNote['by']): ChatNote[] {
    const name = this.label(label)
    const current = this.read(sessionId).find(note => note.label.toLowerCase() === name.toLowerCase())
    if (!current) fail(`This chat has no note "${name}"`, 404)
    const find = String(old ?? '')
    if (!find) fail('Give the old text to replace', 400)
    const count = current.value.split(find).length - 1
    if (count === 0) fail(`The note "${current.label}" doesn't contain that text. List the notes to see it as it is now.`, 409)
    if (count > 1) fail(`That text is in the note "${current.label}" ${count} times. Give more of it so it is found once.`, 409)
    return this.set(sessionId, current.label, current.value.replace(find, String(next ?? '')), by)
  }

  remove(sessionId: string, label: unknown): ChatNote[] {
    return this.set(sessionId, label, '', 'person')
  }

  /** The agents' tool and the API: each action checks the chat is the caller's. */
  run(action: string, input: Record<string, any>, caller: NotesCaller | null | undefined, by: ChatNote['by'] = 'agent'): { notes: ChatNote[]; limits: { notes: number; value: number; total: number } } {
    if (!(NOTE_ACTIONS as readonly string[]).includes(action)) fail(`action must be one of: ${NOTE_ACTIONS.join(', ')}`, 400)
    const chat = this.chat(input.sessionId ?? input.session_id, caller)
    let notes: ChatNote[]
    switch (action as NoteAction) {
      case 'list': notes = this.read(chat.id); break
      case 'set': notes = this.set(chat.id, input.label, input.value ?? input.text, by); break
      case 'append': notes = this.append(chat.id, input.label, input.text ?? input.value, by); break
      case 'replace': notes = this.replace(chat.id, input.label, input.old ?? input.old_text, input.new ?? input.new_text, by); break
      case 'delete': notes = this.set(chat.id, input.label, '', by); break
    }
    return { notes, limits: { notes: NOTES_MAX, value: VALUE_MAX, total: TOTAL_MAX } }
  }

  /** The block every turn of the chat gets in its instructions; '' when the chat has no notes. */
  instruction(sessionId: string | undefined | null): string {
    if (!sessionId) return ''
    let notes: ChatNote[]
    try { notes = this.read(sessionId) } catch { return '' }
    if (!notes.length) return ''
    return [
      '<chat_notes>',
      'Notes pinned to this chat by your person and you. They stay in your instructions on every turn, even after old messages are compressed. Follow the rules in them, and keep them true: when something lasting changes (a decision, a fact, a rule), update the note with ekko_studio_use_chat_notes (append, replace or set). Keep them short; never copy whole messages in.',
      ...notes.map(note => `<note label="${fence(note.label).replace(/"/g, "'")}">\n${fence(note.value)}\n</note>`),
      '</chat_notes>',
    ].join('\n')
  }
}

let shared: ChatNotes | null = null
export function chatNotes(): ChatNotes {
  if (!shared) shared = new ChatNotes()
  return shared
}
