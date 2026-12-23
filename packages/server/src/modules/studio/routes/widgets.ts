import Router from '@koa/router'
import type { Context, Next } from 'koa'
import { requireSuperAdmin } from '../middleware/auth'
import * as ctrl from '../controllers/widgets'

/**
 * Home screen widgets (docs/widgets.md). The page is super-admin only, each
 * for their own widgets. The device routes take only a paired phone's key,
 * and act on that phone's owner's widgets.
 */
export const widgetRoutes = new Router()

async function requirePhoneKey(ctx: Context, next: Next) {
  if (!ctx.state.phoneKey) { ctx.status = 403; ctx.body = { error: 'Only a paired phone can use this. Pair one in Settings → Android app.' }; return }
  await next()
}

widgetRoutes.get('/api/studio/widgets', requireSuperAdmin, ctrl.list)
widgetRoutes.get('/api/studio/widgets/preview', requireSuperAdmin, ctrl.preview)
widgetRoutes.post('/api/studio/widgets', requireSuperAdmin, ctrl.create)
widgetRoutes.post('/api/studio/widgets/make', requireSuperAdmin, ctrl.make)
widgetRoutes.put('/api/studio/widgets/:id', requireSuperAdmin, ctrl.update)
widgetRoutes.delete('/api/studio/widgets/:id', requireSuperAdmin, ctrl.remove)

widgetRoutes.get('/api/studio/widgets/device', requirePhoneKey, ctrl.deviceList)
widgetRoutes.post('/api/studio/widgets/device/:id/act', requirePhoneKey, ctrl.deviceAct)
