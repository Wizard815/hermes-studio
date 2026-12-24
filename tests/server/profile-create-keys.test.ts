import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProfile } from '../../packages/server/src/modules/hermes/services/runtime/cli'

describe.skipIf(process.platform === 'win32')('new profile without the main profile\'s keys', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-keys-'))
  afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }) })

  it('asks Hermes to leave credentials out only when told to', async () => {
    const calls = join(home, 'calls'), bin = join(home, 'hermes')
    writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${calls}"\n`)
    chmodSync(bin, 0o755)
    vi.stubEnv('HERMES_BIN', bin)
    await createProfile('own')
    await createProfile('guest', false, false)
    await createProfile('copy', true, false)
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toEqual([
      'profile create own', 'profile create guest --no-credentials', 'profile create copy --clone',
    ])
  })
})
