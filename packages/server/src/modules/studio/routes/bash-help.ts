import Router from '@koa/router'
import { requireSuperAdmin } from '../middleware/auth'
import * as ctrl from '../controllers/bash-help'

/** Shell batching help in every harness's prompt (docs/bash-help.md). Changing it is super-admin. */
export const bashHelpRoutes = new Router()

bashHelpRoutes.get('/api/studio/bash-help', ctrl.getSettings)
bashHelpRoutes.put('/api/studio/bash-help', requireSuperAdmin, ctrl.saveSettings)
