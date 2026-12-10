import Router from '@koa/router'
import * as ctrl from '../controllers/chat-notes'

/**
 * Chat notes (docs/chat-notes.md): small labelled notes pinned to one chat.
 * The service checks the chat is the caller's.
 */
export const chatNoteRoutes = new Router()

chatNoteRoutes.get('/api/studio/chat-notes/chats/:id', ctrl.person)
chatNoteRoutes.post('/api/studio/chat-notes/chats/:id/:action', ctrl.person)
chatNoteRoutes.post('/api/studio/chat-notes/:action', ctrl.tool)
