import Router from '@koa/router'
import { requireSuperAdmin } from '../middleware/auth'
import * as ctrl from '../controllers/plugin-admin'

/**
 * Plugins see who calls them but not their role (SDK v1). The fork's built-in plugins
 * (docs/homelab-plugins.md) ask this route through `host.request` before a super-admin
 * action: it answers 200 to a super admin and 403 to everyone else.
 */
export const pluginAdminRoutes = new Router()

pluginAdminRoutes.get('/api/studio/super-admin', requireSuperAdmin, ctrl.check)
