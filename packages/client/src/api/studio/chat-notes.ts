import { request } from '../client'

/** Chat notes (docs/chat-notes.md): short labelled notes pinned to one chat's prompt. */
export interface ChatNote {
  label: string
  value: string
  updated_at: number
  by: 'person' | 'agent'
}
export interface ChatNotesResult {
  notes: ChatNote[]
  limits: { notes: number; value: number; total: number }
}

const chat = (id: string) => `/api/studio/chat-notes/chats/${encodeURIComponent(id)}`

export const fetchChatNotes = (sessionId: string) => request<ChatNotesResult>(chat(sessionId))
/** Sets a note's whole text; empty text deletes it. */
export const setChatNote = (sessionId: string, label: string, value: string) =>
  request<ChatNotesResult>(`${chat(sessionId)}/set`, { method: 'POST', body: JSON.stringify({ label, value }) })
export const deleteChatNote = (sessionId: string, label: string) =>
  request<ChatNotesResult>(`${chat(sessionId)}/delete`, { method: 'POST', body: JSON.stringify({ label }) })
