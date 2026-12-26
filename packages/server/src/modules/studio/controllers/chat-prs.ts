import type { Context } from 'koa'
import { chatPrs, type PrSource } from '../services/chat-prs/service'

/** A chat's pull requests (docs/chat-prs.md). */
async function respond(ctx: Context, action: string, input: Record<string, any>, by: PrSource) {
  try {
    if (ctx.state.sessionShare) ctx.throw(403, 'Studio login required')
    ctx.body = await chatPrs().run(action, input, ctx.state.user ?? undefined, by)
  } catch (error) {
    const status = Number((error as { status?: number })?.status)
    ctx.status = status >= 400 && status < 600 ? status : 500
    ctx.body = { error: error instanceof Error ? error.message : String(error) }
  }
}

const body = (ctx: Context) => ((ctx.request as any).body || {}) as Record<string, any>

/** The agents' tool: the calling chat is `sessionId`; additions are marked as the agent's. */
export const tool = (ctx: Context) => respond(ctx, String(ctx.params.action || ''), body(ctx), 'agent')

/** The chat menu's Pull requests box: the same actions, marked as the person's. */
export const person = (ctx: Context) => respond(ctx, String(ctx.params.action || 'list'), { ...body(ctx), sessionId: ctx.params.id }, 'person')
