import { randomBytes } from 'node:crypto'
import { getDb, isSqliteAvailable } from '../../infrastructure/database'
import { CHAT_BOARD_CARDS_TABLE, CHAT_BOARDS_TABLE } from '../../infrastructure/database/schemas'
import { getSession, listSessions } from '../../public/sessions'

/**
 * Chat boards (docs/chat-board.md): kanban boards the person makes and puts
 * chats on, so chats working on related things can see each other's state.
 * There are no automatic boards: a chat that is on no board has none.
 *
 * - Each chat on a board has a lane there, and only that chat edits the cards
 *   in it (the person can edit any card on the Boards page).
 * - Every chat on the board reads every lane: check before touching something
 *   shared.
 * - Five stages: owner (the person decides), waiting (on another chat on the
 *   board, named), doing, next, done.
 *
 * The board is the written record; messages between chats
 * (ekko_studio_use_chats) are the nudge. Projects keep their own board.
 */

export const STAGES = ['owner', 'waiting', 'doing', 'next', 'done'] as const
export type Stage = typeof STAGES[number]
export const BOARD_ACTIONS = ['read', 'add', 'update', 'remove', 'boards'] as const
export const PERSON_ACTIONS = ['boards', 'chats', 'read', 'create', 'edit', 'delete', 'add', 'update', 'remove'] as const
export const CARDS_PER_LANE = 60
export const BOARDS_MAX = 50
export const MEMBERS_MAX = 40
export const TITLE_MAX = 200
export const DETAIL_MAX = 2_000
const NAME = /^[^\n\r<>]{1,60}$/

export interface Board {
  id: string
  owner: string
  name: string
  members: string[]
  created_at: number
}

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
export interface BoardChat { id: string; title?: string | null; user_id?: string | number | null; studio_user_id?: string | number | null; is_archived?: number | null; last_active?: number | null }

export interface BoardStore {
  boards: (owner: string) => Board[]
  board: (id: string) => Board | null
  putBoard: (board: Board) => void
  removeBoard: (id: string) => void
  cards: (owner: string, board?: string) => BoardCard[]
  get: (id: string) => BoardCard | null
  put: (card: BoardCard) => void
  remove: (id: string) => void
}

export interface ChatBoardDeps {
  getChat?: (id: string) => BoardChat | null
  /** The person's chats, newest first (for picking a board's chats). */
  chatsOf?: (owner: string) => BoardChat[]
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

function rowToBoard(row: Record<string, unknown>): Board {
  let members: string[] = []
  try { members = JSON.parse(String(row.members || '[]')).filter((id: unknown) => typeof id === 'string') } catch { /* none */ }
  return { id: String(row.id), owner: String(row.owner), name: String(row.name), members, created_at: Number(row.created_at) || 0 }
}

export const dbBoardStore: BoardStore = {
  boards(owner) {
    if (!isSqliteAvailable()) return []
    return (getDb()!.prepare(`SELECT * FROM ${CHAT_BOARDS_TABLE} WHERE owner = ? ORDER BY name COLLATE NOCASE, id`).all(owner) as Record<string, unknown>[]).map(rowToBoard)
  },
  board(id) {
    if (!isSqliteAvailable()) return null
    const row = getDb()!.prepare(`SELECT * FROM ${CHAT_BOARDS_TABLE} WHERE id = ?`).get(id) as Record<string, unknown> | undefined
    return row ? rowToBoard(row) : null
  },
  putBoard(board) {
    if (!isSqliteAvailable()) fail('Studio\'s database is not ready', 503)
    getDb()!.prepare(`INSERT OR REPLACE INTO ${CHAT_BOARDS_TABLE} (id, owner, name, members, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(board.id, board.owner, board.name, JSON.stringify(board.members), board.created_at)
  },
  removeBoard(id) {
    if (!isSqliteAvailable()) return
    getDb()!.prepare(`DELETE FROM ${CHAT_BOARD_CARDS_TABLE} WHERE board = ?`).run(id)
    getDb()!.prepare(`DELETE FROM ${CHAT_BOARDS_TABLE} WHERE id = ?`).run(id)
  },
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
  private newId(): string { return (this.deps.newId ?? (() => randomBytes(4).toString('hex')))() }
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

  private stage(value: unknown): Stage {
    const stage = String(value ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '')
    const found = STAGES.find(item => item === stage) ?? ({ ownerdecides: 'owner', waitingonchat: 'waiting', todo: 'next' } as Record<string, Stage>)[stage]
    if (!found) fail(`stage must be one of: ${STAGES.join(', ')}`, 400)
    return found
  }

  /** One of the person's boards, by id or name. */
  private findBoard(owner: string, value: unknown): Board {
    const key = text(value, 80)
    if (!key) fail('Name the board', 400)
    const boards = this.store.boards(owner)
    const board = boards.find(item => item.id === key) ?? boards.find(item => item.name.toLowerCase() === key.toLowerCase())
    if (!board) fail(`No board "${key}". Your boards: ${boards.map(item => item.name).join(', ') || 'none yet'}`, 404)
    return board
  }

  /** The board a chat works on: the one named (it must be on it), or its only board. */
  private boardOfChat(owner: string, chat: BoardChat, value: unknown): Board {
    const mine = this.store.boards(owner).filter(board => board.members.includes(chat.id))
    if (text(value, 80)) {
      const board = this.findBoard(owner, value)
      if (!board.members.includes(chat.id)) fail(`This chat is not on the board "${board.name}". Its boards: ${mine.map(item => item.name).join(', ') || 'none'}`, 403)
      return board
    }
    if (!mine.length) fail('This chat is on no board. Your person makes boards and puts chats on them on the Boards page.', 409)
    if (mine.length > 1) fail(`This chat is on ${mine.length} boards (${mine.map(item => item.name).join(', ')}): name one with board.`, 400)
    return mine[0]
  }

  /** The board as lanes: one per chat on it (in the order they were added), then any old lanes with cards left. */
  read(board: Board, input: { lane?: unknown; stage?: unknown }) {
    const lane = text(input.lane, 200)
    const stage = input.stage ? this.stage(input.stage) : null
    const all = this.store.cards(board.owner, board.id)
    const titles = new Map<string, string>()
    const nameOf = (id: string) => {
      if (!titles.has(id)) titles.set(id, title(this.getChat(id), id))
      return titles.get(id)!
    }
    const lanes = new Map<string, { chat: string; title: string; member: boolean; cards: Array<Omit<BoardCard, 'owner' | 'board' | 'lane'> & { waiting_on_title?: string }> }>()
    for (const id of board.members) lanes.set(id, { chat: id, title: nameOf(id), member: true, cards: [] })
    for (const card of all) {
      if (!lanes.has(card.lane)) lanes.set(card.lane, { chat: card.lane, title: nameOf(card.lane), member: false, cards: [] })
      if ((lane && card.lane !== lane) || (stage && card.stage !== stage)) continue
      const { owner: _owner, board: _board, lane: _lane, ...rest } = card
      lanes.get(card.lane)!.cards.push({ ...rest, ...(card.waiting_on ? { waiting_on_title: nameOf(card.waiting_on) } : {}) })
    }
    const shown = [...lanes.values()].filter(item => !lane || item.chat === lane)
    return { board: { id: board.id, name: board.name }, stages: STAGES, lanes: shown, cards: all.length }
  }

  private waitingOn(value: unknown, board: Board, lane: string): string | null {
    const id = text(value, 200)
    if (!id) return null
    if (!board.members.includes(id)) fail(`Chat ${id} is not on the board "${board.name}"; a card can wait only on a chat on the same board`, 404)
    if (id === lane) fail('A card can\'t wait on its own chat', 400)
    return id
  }

  private addCard(board: Board, lane: string, input: Record<string, any>, by: BoardCard['updated_by']): BoardCard {
    const cardTitle = text(input.title, TITLE_MAX)
    if (!cardTitle) fail('Give the card a title', 400)
    if (this.store.cards(board.owner, board.id).filter(card => card.lane === lane).length >= CARDS_PER_LANE) fail(`A lane holds at most ${CARDS_PER_LANE} cards. Remove done ones first.`, 409)
    const stage = this.stage(input.stage ?? input.column ?? 'next')
    const now = this.now()
    const card: BoardCard = {
      id: this.newId(), owner: board.owner, board: board.id, lane, stage, title: cardTitle,
      detail: text(input.detail, DETAIL_MAX),
      waiting_on: stage === 'waiting' ? this.waitingOn(input.waiting_on, board, lane) : null,
      created_at: now, updated_at: now, updated_by: by,
    }
    this.store.put(card)
    return card
  }

  /** The card, if it is on this person's board; `lane` set: only if it is in that chat's lane. */
  private card(id: unknown, owner: string, lane: string | null): BoardCard {
    const card = this.store.get(text(id, 40))
    if (!card || card.owner !== owner) fail(`No card ${text(id, 40)} on your boards`, 404)
    if (lane && card.lane !== lane) fail(`That card is in the lane of “${title(this.getChat(card.lane), card.lane)}”: only that chat (or your person) changes it. Message that chat instead.`, 403)
    return card
  }

  private updateCard(owner: string, lane: string | null, input: Record<string, any>, by: BoardCard['updated_by']): BoardCard {
    const card = this.card(input.card ?? input.id, owner, lane)
    const board = this.store.board(card.board)
    if (!board) fail('That card\'s board is gone', 404)
    const next: BoardCard = { ...card, updated_at: this.now(), updated_by: by }
    if (input.title !== undefined) {
      next.title = text(input.title, TITLE_MAX)
      if (!next.title) fail('A card needs a title', 400)
    }
    if (input.detail !== undefined) next.detail = text(input.detail, DETAIL_MAX)
    if (input.stage !== undefined || input.column !== undefined) next.stage = this.stage(input.stage ?? input.column)
    if (input.waiting_on !== undefined) next.waiting_on = this.waitingOn(input.waiting_on, board, card.lane)
    if (next.stage !== 'waiting') next.waiting_on = null
    this.store.put(next)
    return next
  }

  private removeCard(owner: string, lane: string | null, input: Record<string, any>): { removed: string } {
    const card = this.card(input.card ?? input.id, owner, lane)
    this.store.remove(card.id)
    return { removed: card.id }
  }

  private summary(board: Board) {
    return {
      id: board.id,
      name: board.name,
      chats: board.members.map(id => ({ id, title: title(this.getChat(id), id) })),
      cards: this.store.cards(board.owner, board.id).length,
    }
  }

  /** The chats a board may hold: the owner's own, checked one by one. */
  private members(owner: string, value: unknown): string[] {
    const list = Array.isArray(value) ? value : []
    const ids = [...new Set(list.map(id => text(id, 200)).filter(Boolean))]
    if (ids.length > MEMBERS_MAX) fail(`A board holds at most ${MEMBERS_MAX} chats`, 400)
    for (const id of ids) {
      const row = this.getChat(id)
      if (!row || ownerOf(row) !== owner) fail(`No chat ${id} of yours`, 404)
    }
    return ids
  }

  private name(owner: string, value: unknown, except?: string): string {
    const name = text(value, 60).replace(/\s+/g, ' ')
    if (!NAME.test(name)) fail('A board name is 1-60 characters on one line', 400)
    if (this.store.boards(owner).some(board => board.id !== except && board.name.toLowerCase() === name.toLowerCase())) fail(`You already have a board called "${name}"`, 409)
    return name
  }

  /** The agents' tool: only on boards the calling chat is on; its lane is its own, it reads all. */
  tool(action: string, input: Record<string, any>, caller: BoardCaller | null | undefined): unknown {
    if (!(BOARD_ACTIONS as readonly string[]).includes(action)) fail(`action must be one of: ${BOARD_ACTIONS.join(', ')}`, 400)
    const chat = this.chat(input.sessionId ?? input.session_id, caller)
    const owner = ownerOf(chat)
    if (!owner) fail('This chat has no person, so it has no board', 409)
    if (action === 'boards') {
      return { boards: this.store.boards(owner).filter(board => board.members.includes(chat.id)).map(board => this.summary(board)) }
    }
    if (action === 'update') return { card: this.updateCard(owner, chat.id, input, 'agent') }
    if (action === 'remove') return this.removeCard(owner, chat.id, input)
    const board = this.boardOfChat(owner, chat, input.board)
    if (action === 'add') return { card: this.addCard(board, chat.id, input, 'agent') }
    return { ...this.read(board, { ...input, lane: input.lane === 'this' ? chat.id : input.lane }), you: { chat: chat.id, title: title(chat, chat.id) } }
  }

  /** The Boards page: the person makes boards, puts their chats on them, and changes any card. */
  person(action: string, input: Record<string, any>, caller: BoardCaller | null | undefined): unknown {
    const owner = String(caller?.id ?? '')
    if (!owner) fail('Studio login required', 401)
    switch (action) {
      case 'boards': return { boards: this.store.boards(owner).map(board => this.summary(board)) }
      case 'chats': {
        const rows = this.deps.chatsOf?.(owner)
          ?? (listSessions(undefined, undefined, 500, { lite: true }) as unknown as BoardChat[]).filter(row => ownerOf(row) === owner)
        return { chats: rows.filter(row => !row.is_archived).map(row => ({ id: row.id, title: title(row, row.id) })) }
      }
      case 'read': return this.read(this.findBoard(owner, input.board), input)
      case 'create': {
        if (this.store.boards(owner).length >= BOARDS_MAX) fail(`You have ${BOARDS_MAX} boards; delete one first`, 409)
        const board: Board = { id: this.newId(), owner, name: this.name(owner, input.name), members: this.members(owner, input.chats), created_at: this.now() }
        this.store.putBoard(board)
        return { board: this.summary(board) }
      }
      case 'edit': {
        const board = this.findBoard(owner, input.board)
        const next: Board = {
          ...board,
          ...(input.name !== undefined ? { name: this.name(owner, input.name, board.id) } : {}),
          ...(input.chats !== undefined ? { members: this.members(owner, input.chats) } : {}),
        }
        this.store.putBoard(next)
        return { board: this.summary(next) }
      }
      case 'delete': {
        const board = this.findBoard(owner, input.board)
        this.store.removeBoard(board.id)
        return { deleted: board.id }
      }
      case 'add': {
        const board = this.findBoard(owner, input.board)
        const lane = text(input.lane, 200)
        if (!board.members.includes(lane)) fail('Put the chat on the board first', 400)
        return { card: this.addCard(board, lane, input, 'person') }
      }
      case 'update': return { card: this.updateCard(owner, null, input, 'person') }
      case 'remove': return this.removeCard(owner, null, input)
      default: fail(`action must be one of: ${PERSON_ACTIONS.join(', ')}`, 400)
    }
  }
}

let shared: ChatBoard | null = null
export function chatBoard(): ChatBoard {
  if (!shared) shared = new ChatBoard()
  return shared
}
