import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { ChatTools } from '../../packages/server/src/modules/studio/services/chat-tools/service'

// Connectors switches in the composer (docs/chat-tools.md): MCP servers and Hermes tools off for one chat.
describe('chat tools off list', () => {
  const setup = (chats: Record<string, { user_id?: string; profile?: string }> = { c1: { user_id: '7', profile: 'work' } }) => {
    const rows = new Map<string, string | null>()
    const tools = new ChatTools({
      getChat: id => chats[id] ? { id, ...chats[id] } : null,
      read: id => rows.get(id) ?? null,
      write: (id, json) => rows.set(id, json),
    })
    return { tools, rows }
  }
  const me = { id: '7', role: 'user' }

  it('saves the switches per chat, sorted and deduplicated, and gives the bridge mcp-<server> names', () => {
    const { tools, rows } = setup()
    expect(tools.get('c1', me)).toEqual({ toolsets: [], mcp: [], profile: 'work' })
    expect(tools.set('c1', { toolsets: ['web', 'browser', 'web'], mcp: ['unraid'] }, me)).toEqual({ toolsets: ['browser', 'web'], mcp: ['unraid'] })
    expect(tools.get('c1', me)).toEqual({ toolsets: ['browser', 'web'], mcp: ['unraid'], profile: 'work' })
    expect(tools.bridgeNames('c1')).toEqual(['browser', 'mcp-unraid', 'web'])
    tools.set('c1', { toolsets: [], mcp: [] }, me)
    expect(rows.get('c1')).toBeNull()
    expect(tools.bridgeNames('c1')).toEqual([])
  })

  it('only the chat owner or a super admin can see or change it', () => {
    const { tools } = setup()
    expect(() => tools.get('c1', { id: '8', role: 'user' })).toThrow('That chat is not yours')
    expect(() => tools.set('c1', { mcp: ['x'] }, undefined)).toThrow('That chat is not yours')
    expect(tools.set('c1', { mcp: ['x'] }, { id: '1', role: 'super_admin' }).mcp).toEqual(['x'])
    expect(() => tools.get('nope', me)).toThrow('No chat nope')
  })

  it('refuses names that are not toolset or server names, and too many', () => {
    const { tools } = setup()
    expect(() => tools.set('c1', { mcp: ['bad name'] }, me)).toThrow('is not a toolset or server name')
    expect(() => tools.set('c1', { toolsets: 'web' }, me)).toThrow('toolsets must be a list of names')
    expect(() => tools.set('c1', { toolsets: Array.from({ length: 201 }, (_, i) => `t${i}`) }, me)).toThrow('at most 200')
  })

  it('a broken row reads as nothing off', () => {
    const { tools, rows } = setup()
    rows.set('c1', '{not json')
    expect(tools.bridgeNames('c1')).toEqual([])
    rows.set('c1', JSON.stringify({ toolsets: ['ok', '../bad'], mcp: 'x' }))
    expect(tools.bridgeNames('c1')).toEqual(['ok'])
  })

  it('the bridge rebuilds an idle chat\'s tools when the switches change, and lists what the profile has on', async () => {
    const { stdout } = await promisify(execFile)(process.platform === 'win32' ? 'python' : 'python3', ['-B', resolve('tests/server/fixtures/hermes-bridge-chat-tools.py')], {
      cwd: resolve('.'), timeout: 25_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    })
    expect(stdout).toContain('Hermes bridge chat tools verified')
  }, 30_000)
})
