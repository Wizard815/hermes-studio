import Router from '@koa/router'
import * as ctrl from '../controllers/chat-prs'

/**
 * A chat's pull requests (docs/chat-prs.md). The service checks the chat is
 * the caller's.
 */
export const chatPrRoutes = new Router()

chatPrRoutes.get('/api/studio/chat-prs/chats/:id', ctrl.person)
chatPrRoutes.post('/api/studio/chat-prs/chats/:id/:action', ctrl.person)
chatPrRoutes.post('/api/studio/chat-prs/:action', ctrl.tool)
