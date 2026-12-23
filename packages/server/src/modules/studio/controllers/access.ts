import type { Context } from 'koa'
import { AccessInputError, accessOverview, accountAccess, changeDefaults, changeGroup, createGroup as addGroup, deleteGroup } from '../services/access/admin'

/** Groups and permissions of limited accounts (docs/accounts.md). */
const groupId = (ctx: Context) => Number(ctx.params.id)

async function answer(ctx: Context, change: () => void) {
  try {
    change()
    ctx.body = await accessOverview()
  } catch (error) {
    if (!(error instanceof AccessInputError)) throw error
    ctx.status = error.status
    ctx.body = { error: error.message }
  }
}

export async function overview(ctx: Context) {
  await answer(ctx, () => {})
}

/** What the signed-in account may do, so the page can hide the rest. */
export async function me(ctx: Context) {
  ctx.body = accountAccess(ctx.state.user!)
}

export async function saveDefaults(ctx: Context) {
  await answer(ctx, () => changeDefaults((ctx.request.body as { permissions?: unknown } | undefined)?.permissions))
}

export async function createGroup(ctx: Context) {
  await answer(ctx, () => addGroup(ctx.request.body))
}

export async function updateGroup(ctx: Context) {
  await answer(ctx, () => changeGroup(groupId(ctx), ctx.request.body))
}

export async function removeGroup(ctx: Context) {
  await answer(ctx, () => deleteGroup(groupId(ctx)))
}
