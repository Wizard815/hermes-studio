import Router from '@koa/router'
import * as ctrl from '../controllers/chat-tools'

/**
 * Connectors switches (docs/chat-tools.md): what one chat has off. The service
 * checks the chat is the caller's. The list to pick from is /api/hermes/mcp/chat-tools.
 */
export const chatToolRoutes = new Router()

chatToolRoutes.get('/api/studio/chat-tools/chats/:id', ctrl.get)
chatToolRoutes.put('/api/studio/chat-tools/chats/:id', ctrl.set)
