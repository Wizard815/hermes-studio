import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const appHome = vi.hoisted(() => require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'bash-help-app-')) as string)
vi.mock('../../packages/server/src/modules/studio/public/config', async (orig) => {
  const real = await orig<any>()
  return { ...real, config: { ...real.config, appHome } }
})

import {
  batchCommand, bashHelpEnabledFor, bashHelpFile, bashHelpGuidance, bashHelpView, batchScriptPath, saveBashHelpSettings,
} from '../../packages/server/src/modules/studio/services/bash-help'
import { getSystemPrompt } from '../../packages/server/src/modules/studio/public/runs/prompt'

const SCRIPT = resolve(__dirname, '../../packages/homelab-skills/bash-batch/scripts/studio-batch')

function batch(input: string, args: string[] = [], cwd?: string) {
  const run = spawnSync('bash', [SCRIPT, ...args], { input, encoding: 'utf8', cwd })
  return { out: run.stdout, code: run.status }
}

beforeEach(() => { rmSync(bashHelpFile(), { force: true }) })
afterEach(() => { delete process.env.STUDIO_BASH_HELP; delete process.env.STUDIO_BATCH_SCRIPT })

describe('shell batching help settings', () => {
  it('is on by default and names the bundled script', () => {
    expect(batchScriptPath({})).toBe(SCRIPT)
    expect(bashHelpEnabledFor('default')).toBe(true)
    const text = bashHelpGuidance('default')
    expect(text).toContain(`bash ${SCRIPT} <<'BATCH'`)
    expect(text).toContain('never your tool names')
    expect(bashHelpView().allowed).toBe(true)
  })

  it('follows the profile switch, then the default again when it is cleared', () => {
    saveBashHelpSettings({ profile: 'small', enabled: false })
    expect(bashHelpGuidance('small')).toBe('')
    expect(bashHelpGuidance('default')).not.toBe('')
    saveBashHelpSettings({ enabled: false })
    expect(bashHelpGuidance('default')).toBe('')
    saveBashHelpSettings({ profile: 'big', enabled: true })
    expect(bashHelpGuidance('big')).not.toBe('')
    saveBashHelpSettings({ profile: 'big', enabled: null })
    expect(bashHelpGuidance('big')).toBe('')
    expect(bashHelpView().profiles).toEqual({ small: false })
  })

  it('refuses bad input and stays off everywhere with STUDIO_BASH_HELP=0', () => {
    expect(() => saveBashHelpSettings({ profile: '../x', enabled: true })).toThrow(/profile/)
    expect(() => saveBashHelpSettings({ enabled: 'yes' })).toThrow(/enabled/)
    saveBashHelpSettings({ profile: 'big', enabled: true })
    process.env.STUDIO_BASH_HELP = '0'
    expect(bashHelpGuidance('big')).toBe('')
    expect(bashHelpView().allowed).toBe(false)
  })

  it('names plain studio-batch when that name on PATH is this script', () => {
    const bin = mkdtempSync(join(tmpdir(), 'studio-batch-bin-'))
    try {
      expect(batchCommand({ PATH: bin })).toBe(`bash ${SCRIPT}`)
      writeFileSync(join(bin, 'studio-batch'), '#!/bin/sh\n')
      expect(batchCommand({ PATH: bin })).toBe(`bash ${SCRIPT}`)
      rmSync(join(bin, 'studio-batch'))
      symlinkSync(SCRIPT, join(bin, 'studio-batch'))
      expect(batchCommand({ PATH: `/nowhere:${bin}` })).toBe('studio-batch')
    } finally { rmSync(bin, { recursive: true, force: true }) }
  })

  it('quotes a script path with spaces, and goes into the shared system prompt', () => {
    process.env.STUDIO_BATCH_SCRIPT = '/opt/my tools/studio-batch'
    expect(bashHelpGuidance('default')).toContain(`bash '/opt/my tools/studio-batch' <<'BATCH'`)
    delete process.env.STUDIO_BATCH_SCRIPT
    expect(getSystemPrompt(undefined, { profile: 'default' })).toContain('Shell batching (Studio)')
    expect(getSystemPrompt(undefined, { bashHelp: false })).not.toContain('Shell batching (Studio)')
    saveBashHelpSettings({ profile: 'small', enabled: false })
    expect(getSystemPrompt(undefined, { profile: 'small' })).not.toContain('Shell batching (Studio)')
  })
})

describe('the studio-batch script', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'studio-batch-'))
    writeFileSync(join(dir, 'a.txt'), 'alpha\nbeta\n')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('runs each line with its label and an exit line, and sums up', () => {
    const { out, code } = batch('# the file\ncat a.txt\n# nothing\ngrep -n zeta a.txt\nls \\\n  a.txt\n', [], dir)
    expect(code).toBe(0)
    expect(out).toContain('=== [1/3] the file\n$ cat a.txt\nalpha\nbeta\n--- ok, 2 lines')
    expect(out).toContain('=== [2/3] nothing')
    expect(out).toContain('--- no matches')
    expect(out).toContain('=== [3/3] $ ls   a.txt\na.txt\n--- ok, 1 line')
    expect(out.trim().endsWith('=== done: 3 commands, all ok')).toBe(true)
  })

  it('takes commands as arguments and runs them together with -p', () => {
    const { out, code } = batch('', ['-p', 'echo one', 'echo two'], dir)
    expect(code).toBe(0)
    expect(out.indexOf('one')).toBeLessThan(out.indexOf('two'))
  })

  it('names tool words typed as commands and skips here-documents before they run', () => {
    const { out, code } = batch('read_file a.txt\ncat <<EOF > b.txt\nfalse\n', [], dir)
    expect(code).toBe(1)
    expect(out).toContain("hint: 'read_file' is your tool's name, not a shell command")
    expect(out).toContain('here-document (<<) cannot work on one batch line')
    expect(existsSync(join(dir, 'b.txt'))).toBe(false)
    expect(out).toContain('=== done: 3 commands, 0 ok, 3 failed: [1 2 3]')
  })

  it('cuts long output in the middle and says how to narrow it', () => {
    const { out } = batch('seq 1 100\n', ['-n', '10'], dir)
    expect(out).toContain('[... 90 of 100 lines cut.')
    expect(out).toContain('\n1\n')
    expect(out).toContain('\n100\n--- ok, 100 lines')
  })

  it('stops a command at the time limit', () => {
    const { out } = batch('sleep 5\n', ['-t', '1'], dir)
    expect(out).toContain('--- FAILED, exit 124')
    expect(out).toContain('stopped after 1s')
  })

  it('prints its help', () => {
    expect(execFileSync('bash', [SCRIPT, '-h'], { encoding: 'utf8' })).toContain('One command per line')
  })
})
