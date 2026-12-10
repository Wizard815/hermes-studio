import { randomBytes } from 'node:crypto'
import { getDb, isSqliteAvailable } from '../../infrastructure/database'
import { CHAT_BOARD_CARDS_TABLE } from '../../infrastructure/database/schemas'
import { getSession } from '../../public/sessions'

/**
 * The chat board (docs/chat-board.md): one kanban board that a person's chats
 * share, so many chats working on related things can see each other's state.
 *
 * - Each chat has a lane, and only that chat edits the cards in it (the
 *   person can edit any card from the board page).
 * - Every chat reads every lane: check before touching something shared.
 * - Five stages: owner (the person decides), waiting (on another chat, named),
 *   doing, next, done.
 * - A person can keep several boards by name; "main" is the default.
 *
 * The board is the written record; messages between chats
 * (ekko_studio_use_chats) are the nudge.
 */

export const STAGES = ['owner', 'waiting', 'doing', 'next', 'done'] as const
export type Stage = typeof STAGES[number]
export const BOARD_ACTIONS = ['read', 'add', 'update', 'remove', 'boards'] as const
export const CARDS_PER_LANE = 60
export const TITLE_MAX = 200
export const DETAIL_MAX = 2_000
const BOARD = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,39}$/

export interface BoardCard {
  id: string
  owner: string
  board: string
  lane: string
  stage: Stage
  title: string
  detail: string
  waiting_on: string | null
  created_at: number
  updated_at: number
  updated_by: 'person' | 'agent'
}

export interface BoardCaller { id?: string | number | null; role?: string | null }
export interface BoardChat { id: string; title?: string | null; user_id?: string | number | null; studio_user_id?: string | number | null; is_archived?: number | null }

export interface BoardStore {
  cards: (owner: string, board?: string) => BoardCard[]
  get: (id: string) => BoardCard | null
  put: (card: BoardCard) => void
  remove: (id: string) => void
}

export interface ChatBoardDeps {
  getChat?: (id: string) => BoardChat | null
  store?: BoardStore
  now?: () => number
  newId?: () => string
}

function fail(message: string, status: number): never {
  throw Object.assign(new Error(message), { status })
}

const text = (value: unknown, max: number) => String(value ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max)
const ownerOf = (row: BoardChat) => String(row.studio_user_id ?? row.user_id ?? '')
const title = (row: BoardChat | null, id: string) => text(row?.title, 80) || id.slice(0, 8)

export const dbBoardStore: BoardStore = {
  cards(owner, board) {
    if (!isSqliteAvailable()) return []
    const sql = `SELECT * FROM ${CHAT_BOARD_CARDS_TABLE} WHERE owner = ?${board ? ' AND board = ?' : ''} ORDER BY created_at, id`
    return getDb()!.prepare(sql).all(...(board ? [owner, board] : [owner])) as unknown as BoardCard[]
  },
  get(id) {
    if (!isSqliteAvailable()) return null
    return (getDb()!.prepare(`SELECT * FROM ${CHAT_BOARD_CARDS_TABLE} WHERE id = ?`).get(id) as unknown as BoardCard | undefined) ?? null
  },
  put(card) {
    if (!isSqliteAvailable()) fail('Studio\'s database is not ready', 503)
    getDb()!.prepare(`INSERT OR REPLACE INTO ${CHAT_BOARD_CARDS_TABLE} (id, owner, board, lane, stage, title, detail, waiting_on, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(card.id, card.owner, card.board, card.lane, card.stage, card.title, card.detail, card.waiting_on, card.created_at, card.updated_at, card.updated_by)
  },
  remove(id) {
    if (!isSqliteAvailable()) return
    getDb()!.prepare(`DELETE FROM ${CHAT_BOARD_CARDS_TABLE} WHERE id = ?`).run(id)
  },
}

export class ChatBoard {
  constructor(private readonly deps: ChatBoardDeps = {}) {}

  private get store(): BoardStore { return this.deps.store ?? dbBoardStore }
  private now(): number { return (this.deps.now ?? Date.now)() }
  private getChat(id: string): BoardChat | null { return (this.deps.getChat ?? (value => getSession(value) as BoardChat | null))(id) }

  /** A chat the caller may use: theirs (any for a super admin). */
  chat(id: unknown, caller: BoardCaller | null | undefined): BoardChat {
    const sid = text(id, 200)
    if (!sid) fail('Name the chat', 400)
    const row = this.getChat(sid)
    if (!row) fail(`No chat ${sid}`, 404)
    if (caller?.role !== 'super_admin') {
      const me = String(caller?.id ?? '')
      if (!me || ownerOf(row) !== me) fail('That chat is not yours', 403)
    }
    return row
  }

  private boardName(value: unknown): string {
    const name = text(value, 40) || 'main'
    if (!BOARD.test(name)) fail('A board name is 1-40 letters, digits, spaces, dots, dashes or underscores', 400)
    return name
  }

  private stage(value: unknown): Stage {
    const stage = String(value ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '')
    const found = STAGES.find(item => item === stage) ?? ({ ownerdecides: 'owner', waitingonchat: 'waiting', todo: 'next' } as Record<string, Stage>)[stage]
    if (!found) fail(`stage must be one of: ${STAGES.join(', ')}`, 400)
    return found
  }

  /** The board as lanes of cards, each lane a chat with its title. */
  read(owner: string, input: { board?: unknown; lane?: unknown; stage?: unknown }) {
    const board = this.boardName(input.board)
    const lane = text(input.lane, 200)
    const stage = input.stage ? this.stage(input.stage) : null
    const cards = this.store.cards(owner, board).filter(card => (!lane || card.lane === lane) && (!stage || card.stage === stage))
    const titles = new Map<string, string>()
    const nameOf = (id: string) => {
      if (!titles.has(id)) titles.set(id, title(this.getChat(id), id))
      return titles.get(id)!
    }
    const lanes = new Map<string, { chat: string; title: string; cards: Array<Omit<BoardCard, 'owner' | 'board' | 'lane'> & { waiting_on_title?: string }> }>()
    for (const card of cards) {
      if (!lanes.has(card.lane)) lanes.set(card.lane, { chat: card.lane, title: nameOf(card.lane), cards: [] })
      const { owner: _owner, board: _board, lane: _lane, ...rest } = card
      lanes.get(card.lane)!.cards.push({ ...rest, ...(card.waiting_on ? { waiting_on_title: nameOf(card.waiting_on) } : {}) })
    }
    return { board, stages: STAGES, lanes: [...lanes.values()], cards: cards.length }
  }

  boards(owner: string) {
    const counts = new Map<string, number>()
    for (const card of this.store.cards(owner)) counts.set(card.board, (counts.get(card.board) ?? 0) + 1)
    if (!counts.has('main')) counts.set('main', 0)
    return { boards: [...counts.entries()].map(([name, cards]) => ({ name, cards })).sort((a, b) => a.name === 'main' ? -1 : b.name === 'main' ? 1 : a.name.localeCompare(b.name)) }
  }

  private waitingOn(value: unknown, owner: string, lane: string): string | null {
    const id = text(value, 200)
    if (!id) return null
    const row = this.getChat(id)
    if (!row || ownerOf(row) !== owner) fail(`No chat ${id} to wait on`, 404)
    if (row.id === lane) fail('A card can\'t wait on its own chat', 400)
    return row.id
  }

  add(owner: string, lane: string, input: Record<string, any>, by: BoardCard['updated_by']): BoardCard {
    const board = this.boardName(input.board)
    const cardTitle = text(input.title, TITLE_MAX)
    if (!cardTitle) fail('Give the card a title', 400)
    if (this.store.cards(owner, board).filter(card => card.lane === lane).length >= CARDS_PER_LANE) fail(`A lane holds at most ${CARDS_PER_LANE} cards. Remove done ones first.`, 409)
    const stage = this.stage(input.stage ?? input.column ?? 'next')
    const now = this.now()
    const card: BoardCard = {
      id: (this.deps.newId ?? (() => randomBytes(4).toString('hex')))(),
      owner, board, lane, stage, title: cardTitle,
      detail: text(input.detail, DETAIL_MAX),
      waiting_on: stage === 'waiting' ? this.waitingOn(input.waiting_on, owner, lane) : null,
      created_at: now, updated_at: now, updated_by: by,
    }
    this.store.put(card)
    return card
  }

  /** The card, if it is on this person's board; `lane` set: only if it is in that chat's lane. */
  private card(id: unknown, owner: string, lane: string | null): BoardCard {
    const card = this.store.get(text(id, 40))
    if (!card || card.owner !== owner) fail(`No card ${text(id, 40)} on your board`, 404)
    if (lane && card.lane !== lane) fail(`That card is in the lane of “${title(this.getChat(card.lane), card.lane)}”: only that chat (or your person) changes it. Message that chat instead.`, 403)
    return card
  }

  update(owner: string, lane: string | null, input: Record<string, any>, by: BoardCard['updated_by']): BoardCard {
    const card = this.card(input.card ?? input.id, owner, lane)
    const next: BoardCard = { ...card, updated_at: this.now(), updated_by: by }
    if (input.title !== undefined) {
      next.title = text(input.title, TITLE_MAX)
      if (!next.title) fail('A card needs a title', 400)
    }
    if (input.detail !== undefined) next.detail = text(input.detail, DETAIL_MAX)
    if (input.stage !== undefined || input.column !== undefined) next.stage = this.stage(input.stage ?? input.column)
    if (input.waiting_on !== undefined) next.waiting_on = this.waitingOn(input.waiting_on, owner, card.lane)
    if (next.stage !== 'waiting') next.waiting_on = null
    this.store.put(next)
    return next
  }

  remove(owner: string, lane: string | null, input: Record<string, any>): { removed: string } {
    const card = this.card(input.card ?? input.id, owner, lane)
    this.store.remove(card.id)
    return { removed: card.id }
  }

  /** The agents' tool: the calling chat's lane is its own; it reads all. */
  tool(action: string, input: Record<string, any>, caller: BoardCaller | null | undefined): unknown {
    if (!(BOARD_ACTIONS as readonly string[]).includes(action)) fail(`action must be one of: ${BOARD_ACTIONS.join(', ')}`, 400)
    const chat = this.chat(input.sessionId ?? input.session_id, caller)
    const owner = ownerOf(chat)
    if (!owner) fail('This chat has no person, so it has no board', 409)
    switch (action) {
      case 'read': return { ...this.read(owner, { ...input, lane: input.lane === 'this' ? chat.id : input.lane }), you: { chat: chat.id, title: title(chat, chat.id) } }
      case 'boards': return this.boards(owner)
      case 'add': return { card: this.add(owner, chat.id, input, 'agent') }
      case 'update': return { card: this.update(owner, chat.id, input, 'agent') }
      case 'remove': return this.remove(owner, chat.id, input)
    }
    return null
  }

  /** The board page: the person sees and changes every lane of their own board. */
  person(action: string, input: Record<string, any>, caller: BoardCaller | null | undefined): unknown {
    const owner = String(caller?.id ?? '')
    if (!owner) fail('Studio login required', 401)
    switch (action) {
      case 'read': return this.read(owner, input)
      case 'boards': return this.boards(owner)
      case 'add': {
        const lane = this.chat(input.lane, caller)
        if (ownerOf(lane) !== owner) fail('That chat is not yours', 403)
        return { card: this.add(owner, lane.id, input, 'person') }
      }
      case 'update': return { card: this.update(owner, null, input, 'person') }
      case 'remove': return this.remove(owner, null, input)
      default: fail(`action must be one of: ${BOARD_ACTIONS.join(', ')}`, 400)
    }
  }
}

let shared: ChatBoard | null = null
export function chatBoard(): ChatBoard {
  if (!shared) shared = new ChatBoard()
  return shared
}
