import Router from '@koa/router'
import * as ctrl from '../controllers/saved-context'

/**
 * Saved contexts (docs/saved-context.md): a chat's prompt cache kept by name in
 * Argos. The service checks a saved chat is the caller's.
 */
export const savedContextRoutes = new Router()

savedContextRoutes.post('/api/studio/context/:action', ctrl.tool)
