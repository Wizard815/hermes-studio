import { createMonitor, signalProcess } from './monitor.mjs'
import { createDocker } from './docker.mjs'

/**
 * System page (docs/homelab-plugins.md#system-page): CPU, memory, disks, network, processes
 * and Docker on the Studio host. Plugins see who calls them but not their role, so every
 * call first asks Studio whether the caller is a super admin (GET /api/studio/super-admin).
 */

const ADMIN_TTL_MS = 60_000

export function createAdminCheck(now = Date.now) {
  const known = new Map()
  return async function requireSuperAdmin(run) {
    const key = String(run.identity?.userId ?? '')
    const hit = known.get(key)
    if (hit && now() - hit.at < ADMIN_TTL_MS) { if (hit.ok) return; throw Object.assign(new Error('Only a Studio super admin can use the System page.'), { status: 403 }) }
    let ok = false
    try { ok = (await run.host.request('/api/studio/super-admin'))?.superAdmin === true } catch { ok = false }
    known.set(key, { ok, at: now() })
    if (!ok) throw Object.assign(new Error('Only a Studio super admin can use the System page.'), { status: 403 })
  }
}

export function apply(ctx, deps = {}) {
  const snapshot = deps.snapshot || createMonitor()
  const docker = deps.docker || createDocker()
  const requireSuperAdmin = deps.requireSuperAdmin || createAdminCheck()
  const kill = deps.kill
  const guarded = work => async (input, run) => { await requireSuperAdmin(run); return work(input || {}, run) }

  ctx.extensions.rpc.register('snapshot', guarded(() => snapshot()))
  ctx.extensions.rpc.register('signal', guarded(input => {
    signalProcess(Number(input.pid), input.signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM', kill)
    return { ok: true }
  }))
  ctx.extensions.rpc.register('docker', guarded(async () => {
    const status = await docker.status()
    return { ...status, containers: status.available ? await docker.containers() : [] }
  }))
  ctx.extensions.rpc.register('docker-action', guarded(async input => {
    await docker.action(String(input.id || ''), String(input.action || ''))
    return { ok: true }
  }))
  ctx.extensions.rpc.register('docker-logs', guarded(async input => ({ logs: await docker.logs(String(input.id || ''), Number(input.tail) || 200) })))
}
