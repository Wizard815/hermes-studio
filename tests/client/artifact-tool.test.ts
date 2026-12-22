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

  it('ignores reads (get, list, types), other tools and results without a link', () => {
    expect(artifactFromTool('ekko_studio_use_artifacts', { action: 'list' }, result(made))).toBeNull()
    expect(artifactFromTool('ekko_studio_use_artifacts', { action: 'get' }, result(made))).toBeNull()
    expect(artifactFromTool('ekko_studio_use_board', { action: 'create' }, result(made))).toBeNull()
    expect(artifactFromTool('ekko_studio_use_artifacts', { action: 'create' }, 'Not saved: it fails a check')).toBeNull()
  })
})
