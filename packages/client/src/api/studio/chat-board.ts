import { request } from '../client'

/** The chat board (docs/chat-board.md): one lane per chat; the person sees and changes all of it. */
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
export interface BoardLane { chat: string; title: string; cards: BoardCard[] }
export interface BoardView { board: string; stages: BoardStage[]; lanes: BoardLane[]; cards: number }

export const fetchChatBoard = (board = 'main') => request<BoardView>(`/api/studio/chat-board?board=${encodeURIComponent(board)}`)
export const fetchChatBoards = () => request<{ boards: Array<{ name: string; cards: number }> }>('/api/studio/chat-board/boards')
export const updateBoardCard = (card: string, fields: Partial<Pick<BoardCard, 'stage' | 'title' | 'detail'>>) =>
  request<{ card: BoardCard }>('/api/studio/chat-board/person/update', { method: 'POST', body: JSON.stringify({ card, ...fields }) })
export const removeBoardCard = (card: string) =>
  request<{ removed: string }>('/api/studio/chat-board/person/remove', { method: 'POST', body: JSON.stringify({ card }) })
