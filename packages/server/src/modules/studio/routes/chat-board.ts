import Router from '@koa/router'
import * as ctrl from '../controllers/chat-board'

/** The chat board (docs/chat-board.md). The service checks every chat and card is the caller's. */
export const chatBoardRoutes = new Router()

chatBoardRoutes.get('/api/studio/chat-board', ctrl.read)
chatBoardRoutes.get('/api/studio/chat-board/boards', ctrl.boards)
chatBoardRoutes.get('/api/studio/chat-board/chats', ctrl.chats)
chatBoardRoutes.post('/api/studio/chat-board/person/:action', ctrl.person)
chatBoardRoutes.post('/api/studio/chat-board/tool/:action', ctrl.tool)
