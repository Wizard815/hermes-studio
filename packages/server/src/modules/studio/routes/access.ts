import Router from '@koa/router'
import * as ctrl from '../controllers/access'
import { requireSuperAdmin } from '../public/auth'

/** Groups and permissions of limited accounts (docs/accounts.md). */
export const accessRoutes = new Router()

accessRoutes.get('/api/access/me', ctrl.me)
accessRoutes.get('/api/access', requireSuperAdmin, ctrl.overview)
accessRoutes.put('/api/access/defaults', requireSuperAdmin, ctrl.saveDefaults)
accessRoutes.post('/api/access/groups', requireSuperAdmin, ctrl.createGroup)
accessRoutes.put('/api/access/groups/:id', requireSuperAdmin, ctrl.updateGroup)
accessRoutes.delete('/api/access/groups/:id', requireSuperAdmin, ctrl.removeGroup)
