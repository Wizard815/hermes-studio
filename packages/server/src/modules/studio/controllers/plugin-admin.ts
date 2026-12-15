import type { Context } from 'koa'

/** Reached only through requireSuperAdmin (routes/plugin-admin.ts). */
export function check(ctx: Context) {
  ctx.set('cache-control', 'no-store')
  ctx.body = { superAdmin: true }
}
