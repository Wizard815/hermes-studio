import { request } from '../client'

/** Chat boards (docs/chat-board.md): boards you make and put chats on; one lane per chat. */
export type BoardStage = 'owner' | 'waiting' | 'doing' | 'next' | 'done'
export interface BoardCard {
  id: string
  stage: BoardStage
  title: string
  detail: string
  waiting_on: string | null
  waiting_on_title?: string
  created_at: number
  updated_at: number
  updated_by: 'person' | 'agent'
}
export interface BoardLane { chat: string; title: string; member: boolean; cards: BoardCard[] }
export interface BoardView { board: { id: string; name: string; kind?: 'board' | 'all'; chats?: number }; stages: BoardStage[]; lanes: BoardLane[]; cards: number }
export interface BoardSummary { id: string; name: string; kind?: 'board' | 'all'; chats: Array<{ id: string; title: string }>; off?: Array<{ id: string; title: string }>; cards: number }

const person = <T>(action: string, body: Record<string, unknown>) =>
  request<T>(`/api/studio/chat-board/person/${action}`, { method: 'POST', body: JSON.stringify(body) })

export const fetchChatBoard = (board: string) => request<BoardView>(`/api/studio/chat-board?board=${encodeURIComponent(board)}`)
export const fetchChatBoards = () => request<{ boards: BoardSummary[] }>('/api/studio/chat-board/boards')
export const fetchBoardChats = () => request<{ chats: Array<{ id: string; title: string }> }>('/api/studio/chat-board/chats')
export const createChatBoard = (name: string, chats: string[]) => person<{ board: BoardSummary }>('create', { name, chats })
export const editChatBoard = (board: string, fields: { name?: string; chats?: string[]; off?: string[]; on?: string[] }) => person<{ board: BoardSummary }>('edit', { board, ...fields })
export const deleteChatBoard = (board: string) => person<{ deleted: string }>('delete', { board })
export const updateBoardCard = (card: string, fields: Partial<Pick<BoardCard, 'stage' | 'title' | 'detail'>>) => person<{ card: BoardCard }>('update', { card, ...fields })
export const removeBoardCard = (card: string) => person<{ removed: string }>('remove', { card })
