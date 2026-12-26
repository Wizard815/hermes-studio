import { request } from '../client'
import type { PrResult } from './projects'

/** A chat's own pull requests (docs/chat-prs.md). */
export interface ChatPr { url: string; source: 'created' | 'agent' | 'person'; added_at: number; status?: PrResult }

const chat = (id: string) => `/api/studio/chat-prs/chats/${encodeURIComponent(id)}`

export const fetchChatPrs = async (sessionId: string) => (await request<{ prs: ChatPr[] }>(chat(sessionId))).prs
export const addChatPr = async (sessionId: string, url: string) =>
  (await request<{ prs: ChatPr[] }>(`${chat(sessionId)}/add`, { method: 'POST', body: JSON.stringify({ url }) })).prs
export const removeChatPr = async (sessionId: string, url: string) =>
  (await request<{ prs: ChatPr[] }>(`${chat(sessionId)}/remove`, { method: 'POST', body: JSON.stringify({ url }) })).prs
