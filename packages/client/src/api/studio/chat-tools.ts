import { request } from '../client'

/** Connectors switches (docs/chat-tools.md): toolsets and MCP servers one chat has off. */
export interface ChatToolsOff { toolsets: string[]; mcp: string[] }
export interface ChatToolChoice { name: string; description?: string; tools: number }
export interface ChatToolChoices { toolsets: ChatToolChoice[]; mcp: ChatToolChoice[] }

const chat = (id: string) => `/api/studio/chat-tools/chats/${encodeURIComponent(id)}`

export const fetchChatToolsOff = (sessionId: string) => request<ChatToolsOff & { profile: string }>(chat(sessionId))
export const saveChatToolsOff = (sessionId: string, off: ChatToolsOff) =>
  request<ChatToolsOff>(chat(sessionId), { method: 'PUT', body: JSON.stringify(off) })
/** What the chat's profile has on, so what the chat can turn off. */
export const fetchChatToolChoices = (profile: string) =>
  request<ChatToolChoices & { error?: string }>('/api/hermes/mcp/chat-tools', { headers: { 'X-Hermes-Profile': profile } })
