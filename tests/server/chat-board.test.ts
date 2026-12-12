import { describe, expect, it } from 'vitest'
import { ChatBoard, type Board, type BoardCard, type BoardStore } from '../../packages/server/src/modules/studio/services/chat-board/service'

function setup() {
  const cards = new Map<string, BoardCard>()
  const boards = new Map<string, Board>()
  const store: BoardStore = {
    boards: owner => [...boards.values()].filter(board => board.owner === owner),
    board: id => boards.get(id) ?? null,
    putBoard: board => { boards.set(board.id, { ...board }) },
    removeBoard: id => { boards.delete(id); for (const card of [...cards.values()]) if (card.board === id) cards.delete(card.id) },
    cards: (owner, board) => [...cards.values()].filter(card => card.owner === owner && (!board || card.board === board)),
    get: id => cards.get(id) ?? null,
    put: card => { cards.set(card.id, { ...card }) },
    remove: id => { cards.delete(id) },
  }
  const chats: Record<string, any> = {
    life: { id: 'life', title: 'Auto-Life', studio_user_id: 'u1' },
    dnd: { id: 'dnd', title: 'D&D kit', studio_user_id: 'u1' },
    lone: { id: 'lone', title: 'Not on a board', studio_user_id: 'u1' },
    other: { id: 'other', title: 'Not mine', studio_user_id: 'u2' },
  }
  let n = 0
  let clock = 100
  const board = new ChatBoard({ store, getChat: id => chats[id] ?? null, chatsOf: owner => Object.values(chats).filter(chat => chat.studio_user_id === owner), newId: () => `id${++n}`, now: () => ++clock })
  return { board, cards, boards, chats }
}
const me = { id: 'u1', role: 'user' }

describe('chat board', () => {
  it('TestChatBoard_onlyBoardsThePersonMakesAndChatsTheyPutOnThem', () => {
    const { board } = setup()
    const games = (board.person('create', { name: 'Games', chats: ['life', 'dnd'] }, me) as any).board
    expect(games).toMatchObject({ name: 'Games', chats: [{ id: 'life', title: 'Auto-Life' }, { id: 'dnd', title: 'D&D kit' }], cards: 0 })
    expect(() => board.person('create', { name: 'games' }, me)).toThrow(/already have/)
    expect(() => board.person('create', { name: 'X', chats: ['other'] }, me)).toThrow(/No chat other of yours/)
    // A chat not on the board can't use it, even by name.
    expect(() => board.tool('read', { sessionId: 'lone', board: 'Games' }, me)).toThrow(/not on the board "Games"/)
    const view = board.tool('read', { sessionId: 'life' }, me) as any
    expect(view.board.name).toBe('Games')
    expect(view.lanes.map((lane: any) => lane.title)).toEqual(['Auto-Life', 'D&D kit'])
    expect((board.person('chats', {}, me) as any).chats.map((chat: any) => chat.id)).toEqual(['life', 'dnd', 'lone'])
    expect(() => board.person('create', { name: 'all chats' }, me)).toThrow(/pick another name/)
  })

  it('TestChatBoard_allChatsHoldsEveryChatOnNoOtherBoard', () => {
    const { board } = setup()
    // Before any board, every chat is on All chats.
    expect((board.person('boards', {}, me) as any).boards).toEqual([
      { id: 'all-u1', name: 'All chats', kind: 'all', chats: [{ id: 'life', title: 'Auto-Life' }, { id: 'dnd', title: 'D&D kit' }, { id: 'lone', title: 'Not on a board' }], off: [], cards: 0 },
    ])
    board.tool('add', { sessionId: 'lone', title: 'Tidy notes' }, me)
    // A chat put on a board leaves All chats; its lane there shows only its cards.
    board.person('create', { name: 'Games', chats: ['life'] }, me)
    const all = (board.person('boards', {}, me) as any).boards[0]
    expect(all.chats.map((chat: any) => chat.id)).toEqual(['dnd', 'lone'])
    expect((board.tool('boards', { sessionId: 'life' }, me) as any).boards.map((item: any) => item.name)).toEqual(['Games'])
    const view = board.tool('read', { sessionId: 'dnd' }, me) as any
    expect(view.board).toMatchObject({ name: 'All chats', kind: 'all', chats: 2 })
    expect(view.lanes.map((lane: any) => lane.title)).toEqual(['D&D kit', 'Not on a board'])
    // Taken off: it has no board until put back.
    board.person('edit', { board: 'all-u1', off: ['dnd'] }, me)
    expect(() => board.tool('read', { sessionId: 'dnd' }, me)).toThrow(/on no board/)
    expect((board.person('boards', {}, me) as any).boards[0].off).toEqual([{ id: 'dnd', title: 'D&D kit' }])
    board.person('edit', { board: 'All chats', chats: ['dnd', 'lone'] }, me)
    expect((board.tool('read', { sessionId: 'dnd' }, me) as any).board.name).toBe('All chats')
    expect(() => board.person('delete', { board: 'all-u1' }, me)).toThrow(/can't be deleted/)
    expect(() => board.person('edit', { board: 'all-u1', name: 'Mine' }, me)).toThrow(/can't be renamed/)
  })

  it('TestChatBoard_aNewChatCanStartOffAllChats', () => {
    const { board, chats } = setup()
    // The new chat page sends the id right after the chat is made; it may not be saved yet.
    board.person('edit', { board: 'All chats', off: ['fresh'] }, me)
    chats.fresh = { id: 'fresh', title: 'Fresh', studio_user_id: 'u1' }
    const all = (board.person('boards', {}, me) as any).boards[0]
    expect(all.chats.map((chat: any) => chat.id)).toEqual(['life', 'dnd', 'lone'])
    expect(all.off).toEqual([{ id: 'fresh', title: 'Fresh' }])
    expect(() => board.tool('read', { sessionId: 'fresh' }, me)).toThrow(/on no board/)
    // Someone else's saved chat still can't be named.
    expect(() => board.person('edit', { board: 'All chats', off: ['other'] }, me)).toThrow(/not yours/)
  })

  it('TestChatBoard_eachChatWritesItsOwnLaneAndReadsAll', () => {
    const { board } = setup()
    board.person('create', { name: 'Games', chats: ['life', 'dnd'] }, me)
    board.tool('add', { sessionId: 'life', title: 'Push the two commits', stage: 'Owner decides' }, me)
    board.tool('add', { sessionId: 'dnd', title: 'Switch the kit', stage: 'waiting', waiting_on: 'life' }, me)
    expect(() => board.tool('add', { sessionId: 'dnd', title: 'x', stage: 'waiting', waiting_on: 'lone' }, me)).toThrow(/not on the board/)
    const view = board.tool('read', { sessionId: 'dnd' }, me) as any
    expect(view.lanes.map((lane: any) => [lane.title, lane.cards.map((card: any) => card.stage)])).toEqual([['Auto-Life', ['owner']], ['D&D kit', ['waiting']]])
    expect(view.lanes[1].cards[0].waiting_on_title).toBe('Auto-Life')
    expect(() => board.tool('update', { sessionId: 'dnd', card: 'id2', stage: 'done' }, me)).toThrow(/lane of “Auto-Life”/)
    expect((board.tool('update', { sessionId: 'life', card: 'id2', stage: 'done' }, me) as any).card.stage).toBe('done')
    expect((board.tool('update', { sessionId: 'dnd', card: 'id3', stage: 'doing' }, me) as any).card.waiting_on).toBeNull()
  })

  it('TestChatBoard_aChatOnTwoBoardsNamesOne', () => {
    const { board } = setup()
    board.person('create', { name: 'Games', chats: ['life'] }, me)
    board.person('create', { name: 'Japan', chats: ['life'] }, me)
    expect(() => board.tool('add', { sessionId: 'life', title: 'x' }, me)).toThrow(/on 2 boards/)
    expect((board.tool('add', { sessionId: 'life', title: 'Map', board: 'japan' }, me) as any).card.board).toBe('id2')
    expect((board.tool('boards', { sessionId: 'life' }, me) as any).boards.map((item: any) => item.name)).toEqual(['Games', 'Japan'])
  })

  it('TestChatBoard_thePersonEditsBoardsAndAnyCard', () => {
    const { board, cards } = setup()
    board.person('create', { name: 'Games', chats: ['life'] }, me)
    board.tool('add', { sessionId: 'life', title: 'Push?', stage: 'owner' }, me)
    expect((board.person('update', { card: 'id2', stage: 'done' }, me) as any).card).toMatchObject({ stage: 'done', updated_by: 'person' })
    expect(() => board.person('add', { board: 'Games', lane: 'dnd', title: 'x' }, me)).toThrow(/on the board first/)
    expect((board.person('edit', { board: 'Games', name: 'Games 2', chats: ['life', 'dnd'] }, me) as any).board.chats).toHaveLength(2)
    expect((board.person('add', { board: 'Games 2', lane: 'dnd', title: 'Check 97 tests' }, me) as any).card).toMatchObject({ lane: 'dnd', stage: 'next' })
    // Someone else sees none of it.
    expect((board.person('boards', {}, { id: 'u2' }) as any).boards.map((item: any) => [item.name, item.chats.length])).toEqual([['All chats', 1]])
    expect(() => board.person('update', { card: 'id2', stage: 'next' }, { id: 'u2' })).toThrow(/No card/)
    board.person('delete', { board: 'Games 2' }, me)
    expect(cards.size).toBe(0)
  })
})
