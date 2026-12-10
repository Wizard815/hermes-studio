import { describe, expect, it } from 'vitest'
import { ChatBoard, type BoardCard, type BoardStore } from '../../packages/server/src/modules/studio/services/chat-board/service'

function setup() {
  const cards = new Map<string, BoardCard>()
  const store: BoardStore = {
    cards: (owner, board) => [...cards.values()].filter(card => card.owner === owner && (!board || card.board === board)),
    get: id => cards.get(id) ?? null,
    put: card => { cards.set(card.id, { ...card }) },
    remove: id => { cards.delete(id) },
  }
  const chats: Record<string, any> = {
    life: { id: 'life', title: 'Auto-Life', studio_user_id: 'u1' },
    dnd: { id: 'dnd', title: 'D&D kit', studio_user_id: 'u1' },
    other: { id: 'other', title: 'Not mine', studio_user_id: 'u2' },
  }
  let n = 0
  let clock = 100
  const board = new ChatBoard({ store, getChat: id => chats[id] ?? null, newId: () => `c${++n}`, now: () => ++clock })
  return { board, cards }
}
const me = { id: 'u1', role: 'user' }

describe('chat board', () => {
  it('TestChatBoard_eachChatWritesItsOwnLaneAndReadsAll', () => {
    const { board } = setup()
    board.tool('add', { sessionId: 'life', title: 'Push the two commits', stage: 'Owner decides' }, me)
    board.tool('add', { sessionId: 'dnd', title: 'Switch the kit to the new engine', stage: 'waiting', waiting_on: 'life' }, me)
    const view = board.tool('read', { sessionId: 'dnd' }, me) as any
    expect(view.board).toBe('main')
    expect(view.lanes.map((lane: any) => [lane.title, lane.cards.map((card: any) => card.stage)])).toEqual([['Auto-Life', ['owner']], ['D&D kit', ['waiting']]])
    expect(view.lanes[1].cards[0].waiting_on_title).toBe('Auto-Life')
    // dnd can't move life's card; life can.
    expect(() => board.tool('update', { sessionId: 'dnd', card: 'c1', stage: 'done' }, me)).toThrow(/lane of “Auto-Life”/)
    expect(() => board.tool('remove', { sessionId: 'dnd', card: 'c1' }, me)).toThrow(/only that chat/)
    expect((board.tool('update', { sessionId: 'life', card: 'c1', stage: 'done' }, me) as any).card.stage).toBe('done')
    // Leaving "waiting" drops who it waited on.
    expect((board.tool('update', { sessionId: 'dnd', card: 'c2', stage: 'doing' }, me) as any).card.waiting_on).toBeNull()
  })

  it('TestChatBoard_onlyThePersonsChatsAndBoards', () => {
    const { board } = setup()
    expect(() => board.tool('read', { sessionId: 'other' }, me)).toThrow(/not yours/)
    expect(() => board.tool('add', { sessionId: 'life', title: 'x', stage: 'waiting', waiting_on: 'other' }, me)).toThrow(/No chat other/)
    expect(() => board.tool('add', { sessionId: 'life', title: 'x', stage: 'later' }, me)).toThrow(/stage must be one of/)
    board.tool('add', { sessionId: 'life', title: 'Japan map', board: 'games' }, me)
    expect((board.tool('boards', { sessionId: 'life' }, me) as any).boards).toEqual([{ name: 'main', cards: 0 }, { name: 'games', cards: 1 }])
    // Someone else's board is empty to them, and they can't touch this one.
    expect((board.person('read', { board: 'games' }, { id: 'u2' }) as any).cards).toBe(0)
    expect(() => board.person('update', { card: 'c1', stage: 'done' }, { id: 'u2' })).toThrow(/No card/)
  })

  it('TestChatBoard_thePersonChangesAnyLane', () => {
    const { board } = setup()
    board.tool('add', { sessionId: 'life', title: 'Push?', stage: 'owner' }, me)
    expect((board.person('update', { card: 'c1', stage: 'done' }, me) as any).card).toMatchObject({ stage: 'done', updated_by: 'person' })
    expect((board.person('add', { lane: 'dnd', title: 'Check 97 tests' }, me) as any).card).toMatchObject({ lane: 'dnd', stage: 'next' })
    expect(board.person('remove', { card: 'c1' }, me)).toEqual({ removed: 'c1' })
  })
})
