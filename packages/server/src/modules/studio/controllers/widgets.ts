import type { Context } from 'koa'
import { getWidgets } from '../services/widgets'
import { getApprovalAlerts } from '../services/approval-alerts'

/** Home screen widgets for Studio Own (docs/widgets.md). */

function fail(ctx: Context, error: unknown) {
  const status = Number((error as { status?: number })?.status)
  ctx.status = status >= 400 && status < 600 ? status : 500
  ctx.body = { error: error instanceof Error ? error.message : String(error) }
}

const body = (ctx: Context) => ((ctx.request as any).body || {}) as Record<string, any>
const userId = (ctx: Context) => Number(ctx.state.user?.id)
const id = (ctx: Context) => String(ctx.params.id || '').slice(0, 60)

// --- The page (super admins, their own widgets) -------------------------------

export async function list(ctx: Context) {
  try {
    const service = getWidgets()
    ctx.body = { widgets: service.list(userId(ctx)), templates: service.templates(), modelReady: service.modelReady(), house: service.houseExtras() }
  } catch (error) { fail(ctx, error) }
}

export async function preview(ctx: Context) {
  try { ctx.body = { widgets: await getWidgets().render(userId(ctx)) } } catch (error) { fail(ctx, error) }
}

export async function create(ctx: Context) {
  try {
    ctx.status = 201
    ctx.body = { widget: getWidgets().create(userId(ctx), body(ctx).widget ?? body(ctx)) }
  } catch (error) { fail(ctx, error) }
}

export async function update(ctx: Context) {
  try { ctx.body = { widget: getWidgets().update(userId(ctx), id(ctx), body(ctx).widget ?? body(ctx)) } } catch (error) { fail(ctx, error) }
}

export async function remove(ctx: Context) {
  try {
    getWidgets().remove(userId(ctx), id(ctx))
    ctx.body = { removed: true }
  } catch (error) { fail(ctx, error) }
}

export async function make(ctx: Context) {
  try { ctx.body = { widget: await getWidgets().make(String(body(ctx).description || ''), body(ctx).start, body(ctx).earlier) } } catch (error) { fail(ctx, error) }
}

// --- The phone's key ----------------------------------------------------------

const phoneOwner = (ctx: Context) => getApprovalAlerts().device(ctx.state.phoneKey?.id).userId

export async function deviceList(ctx: Context) {
  try { ctx.body = { widgets: await getWidgets().render(phoneOwner(ctx)), at: Date.now() } } catch (error) { fail(ctx, error) }
}

export async function deviceAct(ctx: Context) {
  try {
    const input = body(ctx)
    ctx.body = { widget: await getWidgets().act(phoneOwner(ctx), id(ctx), input.action, { item: input.item, text: input.text, node: input.node }) }
  } catch (error) { fail(ctx, error) }
}
