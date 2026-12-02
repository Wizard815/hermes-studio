import { execFileSync, spawnSync } from 'child_process'
import { chmodSync, copyFileSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { describe, expect, it } from 'vitest'

// bin/studio-entrypoint.sh (docs/unraid.md). The PUID drop itself needs root and
// is checked by .github/workflows/unraid-image.yml against the real image.

const ENTRYPOINT = resolve(__dirname, '../../bin/studio-entrypoint.sh')

function withFakeStart(): string {
  const dir = mkdtempSync(join(tmpdir(), 'studio-entrypoint-'))
  copyFileSync(ENTRYPOINT, join(dir, 'studio-entrypoint.sh'))
  writeFileSync(join(dir, 'start-studio-all.sh'), '#!/usr/bin/env bash\necho "started as $(id -u) with $*"\n')
  chmodSync(join(dir, 'studio-entrypoint.sh'), 0o755)
  chmodSync(join(dir, 'start-studio-all.sh'), 0o755)
  return dir
}

const isRoot = process.getuid?.() === 0

describe('studio entrypoint', () => {
  it('is valid bash', () => {
    execFileSync('bash', ['-n', ENTRYPOINT])
  })

  it('starts Studio as the current user when PUID is not set', () => {
    const dir = withFakeStart()
    const env = { ...process.env }
    delete env.PUID
    const out = execFileSync(join(dir, 'studio-entrypoint.sh'), ['--x'], { env }).toString()
    expect(out.trim()).toBe(`started as ${process.getuid?.()} with --x`)
  })

  it.runIf(isRoot)('refuses a PUID that is not a number', () => {
    const dir = withFakeStart()
    const run = spawnSync(join(dir, 'studio-entrypoint.sh'), [], { env: { ...process.env, PUID: 'abc' } })
    expect(run.status).toBe(1)
    expect(run.stderr.toString()).toContain('PUID and PGID must be numbers')
  })
})
