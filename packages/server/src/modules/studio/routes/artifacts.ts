import Router from '@koa/router'
import { requireSuperAdmin } from '../middleware/auth'
import * as ctrl from '../controllers/artifacts'

/**
 * Artifacts (docs/artifacts.md). Every signed-in person reads and changes
 * their own artifacts; only super admins change the types. The tool route
 * checks the calling chat is the caller's.
 */
export const artifactRoutes = new Router()

/** Before sign-in: the link itself is the key (docs/artifacts.md#links). */
export const artifactPublicRoutes = new Router()
artifactPublicRoutes.get('/shared/artifacts/:token', ctrl.openShared)

artifactRoutes.get('/api/studio/artifacts', ctrl.list)
artifactRoutes.post('/api/studio/artifacts', ctrl.create)
artifactRoutes.post('/api/studio/artifacts/tool/:action', ctrl.tool)
artifactRoutes.put('/api/studio/artifacts/types/:type', requireSuperAdmin, ctrl.saveType)
artifactRoutes.delete('/api/studio/artifacts/types/:type', requireSuperAdmin, ctrl.removeType)
artifactRoutes.get('/api/studio/artifacts/:id', ctrl.get)
artifactRoutes.put('/api/studio/artifacts/:id', ctrl.update)
artifactRoutes.delete('/api/studio/artifacts/:id', ctrl.remove)
artifactRoutes.get('/api/studio/artifacts/:id/preview', ctrl.preview)
artifactRoutes.post('/api/studio/artifacts/:id/seen', ctrl.seen)
artifactRoutes.post('/api/studio/artifacts/:id/revert', ctrl.revert)
artifactRoutes.post('/api/studio/artifacts/:id/share', ctrl.share)
artifactRoutes.delete('/api/studio/artifacts/:id/share', ctrl.unshare)
artifactRoutes.post('/api/studio/artifacts/:id/phone', requireSuperAdmin, ctrl.toPhone)
