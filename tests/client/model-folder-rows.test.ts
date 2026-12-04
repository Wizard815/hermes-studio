import { describe, expect, it } from 'vitest'
import { modelFolderRows } from '@/utils/model-cascader'

describe('modelFolderRows', () => {
  it('shows Argos server/family/model folders as headings and the profile as the row', () => {
    const rows = modelFolderRows([
      'llamacpp-rocm/gemma/gemma-4-e4b/chat',
      'plain-model',
      'llamacpp-cuda/qwen/qwen3-8b/agent',
      'llamacpp-rocm/gemma/gemma-4-e4b/fast',
      'openai/gpt-4o',
    ])
    expect(rows.map(r => [r.folder, r.short || r.model])).toEqual([
      ['', 'plain-model'],
      ['', 'openai/gpt-4o'],
      ['llamacpp-rocm › gemma › gemma-4-e4b', 'chat'],
      ['llamacpp-rocm › gemma › gemma-4-e4b', 'fast'],
      ['llamacpp-cuda › qwen › qwen3-8b', 'agent'],
    ])
  })
})
