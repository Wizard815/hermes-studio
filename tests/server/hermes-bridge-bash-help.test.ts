import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

// Hermes's terminal description says "use read_file ... instead of grep"; a tool-trained
// model obeys it over the prompt. With Studio's batching block the bridge rewrites that line.
it('flips Hermes\'s terminal hint with Studio\'s shell batching block (docs/bash-help.md)', async () => {
  const { stderr } = await promisify(execFile)(process.platform === 'win32' ? 'python' : 'python3', ['-B', resolve('tests/server/fixtures/hermes-bridge-bash-help.py')], {
    cwd: resolve('.'), timeout: 25_000, maxBuffer: 1024 * 1024, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  })
  expect(stderr).toMatch(/Ran 3 tests[\s\S]*OK/)
}, 30_000)
