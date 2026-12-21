import Router from '@koa/router'
import { requireSuperAdmin } from '../middleware/auth'
import * as ctrl from '../controllers/artifacts'

/**
 * Artifacts (docs/artifacts.md). Every signed-in person reads and changes
 * their own artifacts; only super admins change the types. The tool route
 * checks the calling chat is the caller's.
 */
export const artifactRoutes = new Router()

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
artifactRoutes.post('/api/studio/artifacts/:id/notes', ctrl.addNote)
artifactRoutes.post('/api/studio/artifacts/:id/notes/send', ctrl.sendNotes)
artifactRoutes.post('/api/studio/artifacts/:id/notes/:cid/reply', ctrl.replyNote)
artifactRoutes.post('/api/studio/artifacts/:id/notes/:cid/done', ctrl.markNote)
artifactRoutes.delete('/api/studio/artifacts/:id/notes/:cid', ctrl.removeNote)
artifactRoutes.post('/api/studio/artifacts/:id/phone', requireSuperAdmin, ctrl.toPhone)
