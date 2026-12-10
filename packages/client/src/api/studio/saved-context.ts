import { request } from '../client'

/**
 * Saved contexts (docs/saved-context.md): opening a chat asks Studio to load
 * its saved context back in Argos, so its next message starts fast. Studio
 * skips it when a slot still holds the chat or nothing is saved.
 */
export async function warmChatContext(sessionId: string): Promise<unknown> {
  return request<unknown>('/api/studio/context/warm', { method: 'POST', body: JSON.stringify({ sessionId }) })
}
