import Router from '@koa/router'
import * as ctrl from '../controllers/agent-keys'

/**
 * Agent keys (docs/agent-keys.md). The person's routes refuse agents' tokens
 * in the controller; the tool routes never return a value.
 */
export const agentKeyRoutes = new Router()

agentKeyRoutes.get('/api/studio/agent-keys', ctrl.list)
agentKeyRoutes.post('/api/studio/agent-keys', ctrl.add)
agentKeyRoutes.get('/api/studio/agent-keys/value', ctrl.value)
agentKeyRoutes.post('/api/studio/agent-keys/tool/:action', ctrl.tool)
agentKeyRoutes.post('/api/studio/agent-keys/requests/:id/fill', ctrl.fill)
agentKeyRoutes.post('/api/studio/agent-keys/requests/:id/decline', ctrl.decline)
agentKeyRoutes.patch('/api/studio/agent-keys/:id', ctrl.update)
agentKeyRoutes.delete('/api/studio/agent-keys/:id', ctrl.remove)
agentKeyRoutes.post('/api/studio/agent-keys/:id/grants', ctrl.grant)
agentKeyRoutes.delete('/api/studio/agent-keys/:id/grants', ctrl.revoke)
