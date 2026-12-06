import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const python = ['python3', 'python'].find(bin => spawnSync(bin, ['--version']).status === 0)

describe('studio_sandbox Hermes backend', () => {
  it.skipIf(!python)('keeps a chat\'s sandbox, tells the model what changed, and removes only helpers\' sandboxes', () => {
    const check = resolve(__dirname, 'fixtures', 'studio_sandbox_plugin_check.py')
    const plugins = resolve(__dirname, '..', '..', 'packages', 'server', 'src', 'assets', 'hermes-plugins')
    const run = spawnSync(python!, ['-B', check, plugins], { encoding: 'utf8', cwd: join(__dirname, 'fixtures') })
    expect(run.stdout.trim() || run.stderr).toBe('ok')
  })
})
