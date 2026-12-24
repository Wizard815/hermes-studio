import { beforeEach, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({ chat: vi.fn((id: string) => ({ id, studio_user_id: 7 })), run: vi.fn(() => ({ ok: true })), context: vi.fn((id: string) => (id === 'turn-1' ? 'hermes-chat' : '')) }))
vi.mock('../../packages/server/src/modules/studio/services/studio-artifacts', () => ({ ArtifactAsk: class {}, getArtifacts: () => ({ run: seen.run }) }))
vi.mock('../../packages/server/src/modules/studio/services/chat-notes/service', () => ({ chatNotes: () => ({ chat: seen.chat }) }))
vi.mock('../../packages/server/src/modules/studio/public/chat-run', () => ({ getChatRunServer: () => ({ chatForTurnContext: seen.context }) }))

import { tool } from '../../packages/server/src/modules/studio/controllers/artifacts'

const call = async (body: object, state: object = {}) => {
  const ctx = { params: { action: 'list' }, request: { body }, state: { user: { id: 7, role: 'user' }, ...state } }
  await tool(ctx as any)
  return ctx
}
beforeEach(() => vi.clearAllMocks())

it("a run credential's chat wins over any chat the call names", async () => {
  await call({ sessionId: 'someone-else', contextId: 'turn-1' }, { runBinding: { sessionId: 'my-chat' } })
  expect(seen.chat).toHaveBeenCalledWith('my-chat', expect.objectContaining({ id: 7 }))
})

it("a Hermes agent's turn names its chat by context id; without one the claimed chat is checked", async () => {
  await call({ contextId: 'turn-1' })
  expect(seen.chat).toHaveBeenLastCalledWith('hermes-chat', expect.anything())
  expect(seen.run).toHaveBeenLastCalledWith('list', {}, 7, 'hermes-chat')
  await call({ contextId: 'ended', sessionId: 'claimed' })
  expect(seen.chat).toHaveBeenLastCalledWith('claimed', expect.anything())
})
