import Router from '@koa/router'
import { requireSuperAdmin } from '../middleware/auth'
import * as ctrl from '../controllers/mcp-gateway'

/**
 * MCP gateway (docs/mcp-directory.md#gateway). Super admins only: the relayed
 * servers run with the keys stored for the profile, the same people who may
 * add, edit and test servers on the MCP page.
 */
export const mcpGatewayRoutes = new Router()

mcpGatewayRoutes.get('/api/studio/mcp-gateway', requireSuperAdmin, ctrl.list)
mcpGatewayRoutes.get('/api/studio/mcp-gateway/settings', requireSuperAdmin, ctrl.settings)
mcpGatewayRoutes.put('/api/studio/mcp-gateway/settings', requireSuperAdmin, ctrl.saveSettings)
mcpGatewayRoutes.post('/api/studio/mcp-gateway/:name', requireSuperAdmin, ctrl.relay)
mcpGatewayRoutes.get('/api/studio/mcp-gateway/:name', requireSuperAdmin, ctrl.noStream)
