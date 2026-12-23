import Router from '@koa/router'
import * as ctrl from '../controllers/sandbox'
import { requireSuperAdmin } from '../public/auth'

/** Sandboxes (docs/sandbox.md): throwaway containers agents run commands in. Managing them is for super admins. */
export const sandboxRoutes = new Router()

sandboxRoutes.get('/api/studio/sandbox', requireSuperAdmin, ctrl.list)
sandboxRoutes.get('/api/studio/sandbox/egress', requireSuperAdmin, ctrl.getEgress)
sandboxRoutes.put('/api/studio/sandbox/egress', requireSuperAdmin, ctrl.setEgress)
sandboxRoutes.get('/api/studio/sandbox/placement', requireSuperAdmin, ctrl.getPlacement)
sandboxRoutes.put('/api/studio/sandbox/placement', requireSuperAdmin, ctrl.setPlacement)
sandboxRoutes.get('/api/studio/sandbox/agents', requireSuperAdmin, ctrl.getAgents)
sandboxRoutes.put('/api/studio/sandbox/agents', requireSuperAdmin, ctrl.setAgents)
sandboxRoutes.get('/api/studio/sandbox/network-log', requireSuperAdmin, ctrl.networkLog)
sandboxRoutes.get('/api/studio/sandbox/history', requireSuperAdmin, ctrl.history)
sandboxRoutes.delete('/api/studio/sandbox/:id', requireSuperAdmin, ctrl.remove)
// Agents of limited accounts reach their own profile's sandboxes here (services/sandbox/limited.ts).
sandboxRoutes.post('/api/studio/sandbox/tool/:action', ctrl.tool)
