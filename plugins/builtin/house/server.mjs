import { boardText, createBoard } from './board.mjs'

/**
 * House board (docs/homelab-plugins.md#house-board): Argos's GPUs and models, and what
 * T.I.T.A.N, A.U.T.O and Overseer report, on one page, in `/house:status` and as a
 * read-only agent tool. Super admins only. It reads; fixes stay on each app's own page.
 */

const ADMIN_TTL_MS = 60_000

export function createAdminCheck(now = Date.now) {
  const known = new Map()
  return async function requireSuperAdmin(run) {
    const key = String(run.identity?.userId ?? '')
    const hit = known.get(key)
    if (hit && now() - hit.at < ADMIN_TTL_MS) { if (hit.ok) return; throw Object.assign(new Error('Only a Studio super admin can see the house board.'), { status: 403 }) }
    let ok = false
    try { ok = (await run.host.request('/api/studio/super-admin'))?.superAdmin === true } catch { ok = false }
    known.set(key, { ok, at: now() })
    if (!ok) throw Object.assign(new Error('Only a Studio super admin can see the house board.'), { status: 403 })
  }
}

export function apply(ctx, deps = {}) {
  const board = deps.board || createBoard({ env: deps.env || process.env, fetch: deps.fetch })
  const requireSuperAdmin = deps.requireSuperAdmin || createAdminCheck()

  ctx.extensions.rpc.register('board', async (input, run) => {
    await requireSuperAdmin(run)
    return board(input?.refresh === true)
  })

  ctx.extensions.tools.register({
    name: 'status',
    description: 'How the house is doing right now: Argos GPUs (busy %, memory, temperature), loaded models and who uses them, the queue, and what T.I.T.A.N, A.U.T.O and Overseer report as problems. Read-only; fixes are made on each app\'s own page after Wizard\'s Yes. Only works for a Studio super admin.',
    readOnly: true,
    inputSchema: { type: 'object', properties: { refresh: { type: 'boolean', description: 'Skip the 20 s cache' } }, additionalProperties: false },
    async execute(input, run) {
      try { await requireSuperAdmin(run) } catch (error) { return { ok: false, content: error.message, error: 'forbidden' } }
      const value = await board(input?.refresh === true)
      return { ok: true, content: boardText(value), data: value }
    },
  })

  ctx.extensions.commands.register({
    name: 'status',
    description: 'Argos, T.I.T.A.N, A.U.T.O and Overseer at a glance.',
    async execute(_args, run) {
      await requireSuperAdmin(run)
      return boardText(await board(true))
    },
  })
}
