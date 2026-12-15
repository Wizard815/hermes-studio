import type { Context } from 'koa'
import { chatBoard } from '../services/chat-board/service'
import { requireBoards } from '../services/projects/coordination'

/** The chat board (docs/chat-board.md): boards you make and put chats on; one lane per chat. */
function respond(ctx: Context, work: () => unknown) {
  try {
    if (ctx.state.sessionShare) ctx.throw(403, 'Studio login required')
    // Boards can be switched off as a whole (docs/lite-coordinators.md#switches); project boards are separate.
    requireBoards()
    ctx.body = work()
  } catch (error) {
    const status = Number((error as { status?: number })?.status)
    ctx.status = status >= 400 && status < 600 ? status : 500
    ctx.body = { error: error instanceof Error ? error.message : String(error) }
  }
}

const body = (ctx: Context) => ((ctx.request as any).body || {}) as Record<string, any>

/** The agents' tool: the calling chat (`sessionId`) edits only its own lane. */
export const tool = (ctx: Context) => respond(ctx, () => chatBoard().tool(String(ctx.params.action || ''), body(ctx), ctx.state.user ?? undefined))

/** The board page: the person's own board, every lane. */
export const read = (ctx: Context) => respond(ctx, () => chatBoard().person('read', { board: ctx.query.board }, ctx.state.user ?? undefined))
export const boards = (ctx: Context) => respond(ctx, () => chatBoard().person('boards', {}, ctx.state.user ?? undefined))
export const chats = (ctx: Context) => respond(ctx, () => chatBoard().person('chats', {}, ctx.state.user ?? undefined))
export const person = (ctx: Context) => respond(ctx, () => chatBoard().person(String(ctx.params.action || ''), body(ctx), ctx.state.user ?? undefined))
