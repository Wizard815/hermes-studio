import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { agentRunInteractions, respondAgentInteraction } from '../../packages/server/src/modules/studio/services/agents/interactions'
import { requestAcpPermission } from '../../packages/server/src/modules/coding-agents/protocol/acp/permission'
import { CodingAgentRunManager } from '../../packages/server/src/modules/coding-agents/services/runtime/run-manager'

const scope = { ownerUserId: 7, agentId: 'qwen', sessionId: 'scope-test', workspaceDir: '/tmp/a', mode: 'global', profile: 'work' }
const options = [
  { kind: 'allow_once', optionId: 'one' }, { kind: 'allow_always', optionId: 'persistent' }, { kind: 'reject_once', optionId: 'no' },
]
const tool = { kind: 'execute', title: 'shell', rawInput: { command: 'echo sample' } }

describe('single chat tool approvals', () => {
  it('maps only the explicitly selected native option, including CLIs with permanent-only offers', async () => {
    for (const [choice, id] of [['once', 'one'], ['session', 'one'], ['always', 'persistent'], ['deny', 'no']] as const) {
      expect(await requestAcpPermission('CLI', tool, options, async () => choice)).toBe(id)
    }
    expect(await requestAcpPermission('CLI', tool, options.slice(1), async request => {
      expect(request.allowOnce).toBe(false)
      return 'once'
    })).toBeNull()
    expect(await requestAcpPermission('CLI', tool, [options[0]], async () => 'always')).toBeNull()
    expect(await requestAcpPermission('CLI', tool, options)).toBeNull()
    expect(await requestAcpPermission('CLI', tool, [options[0], { ...options[1], optionId: 'one' }], async () => 'once')).toBeNull()
  })

  // Fork: upstream's approval hooks ask through Studio's own card (askApproval): "for this
  // chat" is remembered by kind of action, and the chat's Full Access switch skips the card.
  it('asks through Studio\'s card and remembers "for this chat"', async () => {
    const manager = new CodingAgentRunManager() as any
    const run = { launch: { ...scope, command: 'qwen', args: [], permissionMode: 'ask' }, currentChild: new EventEmitter() }
    const events: any[] = []
    manager.emitToChat = (_: string, type: string, event: unknown) => events.push({ type, ...event as object })
    manager.getBySession = (id: string) => id === scope.sessionId ? run : undefined
    const request = { title: 'Execute', description: 'echo sample', operation: ['shell', 'echo sample'] }
    const first = manager.requestCodingAgentApproval(run, request)
    const id = events[0].approval_id
    expect(events[0].choices).toEqual(['once', 'session', 'deny'])
    expect(manager.resolveApproval(scope.sessionId, id, 'session').resolved).toBe(true)
    expect(await first).toBe('session')
    expect(await manager.requestCodingAgentApproval(run, request)).toBe('session')
    expect(events).toHaveLength(1)
    const full = { ...run, launch: { ...run.launch, sessionId: 'full-access', permissionMode: 'full_access' } }
    expect(await manager.requestCodingAgentApproval(full, { ...request, title: 'Other' })).toBe('once')
    expect(events).toHaveLength(1)
  })

  it('denies timed-out and withdrawn native requests', async () => {
    vi.useFakeTimers()
    try {
      const manager = new CodingAgentRunManager() as any
      const run = { launch: { ...scope, sessionId: 'timeouts', command: 'qwen', args: [], permissionMode: 'ask' }, currentChild: new EventEmitter() }
      const events: any[] = []
      manager.emitToChat = (_: string, type: string, event: object) => events.push({ type, ...event })
      manager.getBySession = () => run
      const late = manager.requestCodingAgentApproval(run, { title: 'Write', description: 'late' })
      vi.advanceTimersByTime(5 * 60 * 1000 + 1)
      expect(await late).toBe('deny')
      expect(events.at(-1)).toMatchObject({ choice: 'deny', resolved: true })
      const ctrl = new AbortController(); ctrl.abort()
      expect(await manager.requestCodingAgentApproval(run, { title: 'Write', description: 'withdrawn', signal: ctrl.signal })).toBe('deny')
    } finally { vi.useRealTimers() }
  })

  it('reuses plugin approval across turns only for an identified operation and honors run cancellation', async () => {
    const events: any[] = []
    const ctrl = new AbortController()
    const make = (runId: string) => agentRunInteractions({ scope, runId, sessionId: scope.sessionId,
      signal: ctrl.signal, deadlineAt: Date.now() + 5000, emit: (type, event) => events.push({ type, ...event }) })
    const input = { title: 'Edit', details: 'Edit file', scopeKey: 'opaque-fingerprint', operationId: 'one' }
    const first = make('first').approve(input)
    const id = events[0].approval_id
    expect(respondAgentInteraction('wrong', id, 'approval', 'session').resolved).toBe(false)
    expect(respondAgentInteraction(scope.sessionId, id, 'approval', 'always').resolved).toBe(false)
    expect(respondAgentInteraction(scope.sessionId, id, 'approval', 'session').resolved).toBe(true)
    await expect(first).resolves.toEqual({ outcome: 'approved' })
    await expect(make('second').approve({ ...input, operationId: 'two' })).resolves.toEqual({ outcome: 'approved' })
    expect(events.filter(e => e.type === 'approval.requested')).toHaveLength(1)
    const legacy = make('third').approve({ ...input, scopeKey: undefined })
    expect(events.at(-1).choices).toEqual(['once', 'deny'])
    ctrl.abort()
    await expect(legacy).resolves.toEqual({ outcome: 'cancelled' })
  })
})
