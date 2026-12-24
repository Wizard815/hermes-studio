import { describe, expect, it } from 'vitest'
import { artifactFromTool } from '../../packages/client/src/utils/artifact-tool'

const result = (fields: Record<string, unknown>) => JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(fields) }] })
const made = { id: 'a_1b2c3d4e5f6a', type: 'widget', title: 'Water "cups"', link: '/artifacts?open=a_1b2c3d4e5f6a', versions: 2 }

describe('artifactFromTool: which chat tool calls open an artifact beside the chat', () => {
  it('reads create and update results, also as JSON inside MCP text, whatever the server prefix', () => {
    expect(artifactFromTool('mcp_ekko_studio_ekko_studio_use_artifacts', { action: 'create' }, result(made)))
      .toEqual({ id: 'a_1b2c3d4e5f6a', title: 'Water "cups"', type: 'widget', versions: 2 })
    expect(artifactFromTool('ekko_studio_use_artifacts', '{"action":"update"}', made)?.id).toBe('a_1b2c3d4e5f6a')
  })

  it('reads calls made through the lazy ekko_studio_use_toolset, the way most chats reach the tool', () => {
    const call = (tool: string, args: unknown) => ({ action: 'call', tool, arguments: args })
    const name = 'mcp_ekko_studio_use_ekko_studio_use_toolset'
    expect(artifactFromTool(name, call('ekko_studio_use_artifacts', { action: 'update', arguments: {} }), result(made))?.id).toBe('a_1b2c3d4e5f6a')
    expect(artifactFromTool(name, JSON.stringify(call('ekko_studio_use_artifacts', '{"action":"create"}')), result(made))?.id).toBe('a_1b2c3d4e5f6a')
    expect(artifactFromTool(name, call('ekko_studio_use_artifacts', { action: 'get' }), result(made))).toBeNull()
    expect(artifactFromTool(name, call('ekko_studio_use_board', { action: 'update' }), result(made))).toBeNull()
    // Gemma 4 26B's shape: tool inside arguments, no action.
    expect(artifactFromTool(name, { action: 'call', arguments: { tool: 'ekko_studio_use_artifacts', arguments: { id: 'a_1', content: 'x' } } }, result(made))?.id).toBe('a_1b2c3d4e5f6a')
    expect(artifactFromTool(name, { action: 'describe', tool: 'ekko_studio_use_artifacts' }, result(made))).toBeNull()
  })

  it('ignores reads (get, list, types), other tools and results without a link', () => {
    expect(artifactFromTool('ekko_studio_use_artifacts', { action: 'list' }, result(made))).toBeNull()
    expect(artifactFromTool('ekko_studio_use_artifacts', { action: 'get' }, result(made))).toBeNull()
    expect(artifactFromTool('ekko_studio_use_board', { action: 'create' }, result(made))).toBeNull()
    expect(artifactFromTool('ekko_studio_use_artifacts', { action: 'create' }, 'Not saved: it fails a check')).toBeNull()
  })
})
