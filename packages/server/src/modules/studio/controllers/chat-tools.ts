import type { Context } from 'koa'
import { chatTools } from '../services/chat-tools/service'

/** Connectors switches (docs/chat-tools.md): toolsets and MCP servers one chat has off. */
function respond(ctx: Context, work: () => unknown) {
  try {
    if (ctx.state.sessionShare) ctx.throw(403, 'Studio login required')
    ctx.body = work()
  } catch (error) {
    const status = Number((error as { status?: number })?.status)
    ctx.status = status >= 400 && status < 600 ? status : 500
    ctx.body = { error: error instanceof Error ? error.message : String(error) }
  }
}

export const get = (ctx: Context) => respond(ctx, () => chatTools().get(ctx.params.id, ctx.state.user ?? undefined))

export const set = (ctx: Context) => respond(ctx, () => {
  const input = ((ctx.request as any).body || {}) as Record<string, unknown>
  return chatTools().set(ctx.params.id, input, ctx.state.user ?? undefined)
})
