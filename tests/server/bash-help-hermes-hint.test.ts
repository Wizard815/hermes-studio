import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { syncHermesTerminalHint, withTerminalHint } from '../../packages/server/src/modules/studio/services/bash-help/hermes-hint'

describe('shell batching help sets Hermes terminal.file_tools_hint', () => {
  it('sets batch, goes back to files, and never writes the default where nothing is set', () => {
    expect(withTerminalHint({ terminal: { backend: 'local' } }, 'batch')).toEqual({ changed: true, config: { terminal: { backend: 'local', file_tools_hint: 'batch' } } })
    expect(withTerminalHint({ terminal: { file_tools_hint: 'batch' } }, 'files')).toEqual({ changed: true, config: { terminal: { file_tools_hint: 'files' } } })
    expect(withTerminalHint({}, 'files').changed).toBe(false)
    expect(withTerminalHint({ terminal: { file_tools_hint: 'batch' } }, 'batch').changed).toBe(false)
  })

  it('leaves a profile set to off by hand alone', () => {
    expect(withTerminalHint({ terminal: { file_tools_hint: 'off' } }, 'batch').changed).toBe(false)
  })

  it('follows each profile\'s switch and skips profiles without a Hermes config', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bash-hint-'))
    const stored: Record<string, any> = { default: {}, quiet: { terminal: { file_tools_hint: 'batch' } } }
    for (const profile of ['default', 'quiet', 'fresh']) {
      mkdirSync(join(root, profile), { recursive: true })
      if (stored[profile]) writeFileSync(join(root, profile, 'config.yaml'), 'x: 1\n')
    }
    const changed = await syncHermesTerminalHint({
      profiles: () => ['default', 'quiet', 'fresh'],
      profileDir: profile => join(root, profile),
      wanted: profile => profile === 'quiet' ? 'files' : 'batch',
      updateConfig: (async (profile: string, updater: any) => {
        const out = await updater(structuredClone(stored[profile] || {}))
        if (out.write) stored[profile] = out.data
        return out.result
      }) as any,
    })
    expect(changed).toEqual(['default', 'quiet'])
    expect(stored.default.terminal.file_tools_hint).toBe('batch')
    expect(stored.quiet.terminal.file_tools_hint).toBe('files')
    expect(stored.fresh).toBeUndefined()
  })
})
