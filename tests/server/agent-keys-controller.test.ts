import { describe, expect, it } from 'vitest'
import * as ctrl from '../../packages/server/src/modules/studio/controllers/agent-keys'

function ctx(state: Record<string, unknown>, query: Record<string, string> = {}) {
  return { state: { user: { id: 1, role: 'super_admin' }, ...state }, query, params: {}, request: { body: {} }, status: 200, body: undefined as any } as any
}

describe('agent keys: only the person manages keys or opens a value', () => {
  for (const [what, state] of [
    ['a run credential', { agentRunCredential: true, runBinding: { sessionId: 's1' } }],
    ['a model-run token', { agentRunCredential: true, interactiveLogin: false }],
    ['the server token', { serverTokenAuth: true }],
    ['a share link', { sessionShare: true, interactiveLogin: true }],
  ] as const) {
    it(`refuses ${what}`, async () => {
      for (const handler of [ctrl.list, ctrl.add, ctrl.value, ctrl.grant]) {
        const c = ctx(state as Record<string, unknown>, { name: 'HA_TOKEN' })
        await handler(c)
        expect(c.status).toBe(403)
        expect(c.body.code).toBe('person_only')
      }
    })
  }
})
