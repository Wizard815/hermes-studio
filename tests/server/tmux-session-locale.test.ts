import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  ensureTmuxSession,
  listChatSessions,
  tmuxAvailable,
  tmuxSessionName,
} from '../../packages/server/src/modules/hermes/services/terminal/tmux-sessions'

// The Docker image runs without a UTF-8 locale, and on a real tmux that broke
// both listing and reopening a chat's terminal.
describe.skipIf(!tmuxAvailable())('tmux sessions without a UTF-8 locale', () => {
  let dir = ''

  beforeAll(() => {
    // A private tmux server, so the test never touches real sessions.
    dir = mkdtempSync(join(tmpdir(), 'tmux-test-'))
    vi.stubEnv('TMUX_TMPDIR', dir)
    vi.stubEnv('TMUX', undefined)
    vi.stubEnv('LANG', undefined)
    vi.stubEnv('LC_CTYPE', undefined)
    vi.stubEnv('LC_ALL', 'C')
  })

  afterAll(() => {
    try { execFileSync('tmux', ['kill-server']) } catch { /* no server */ }
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  it('lists a session it created, and can ensure it again', () => {
    const name = tmuxSessionName('locale', 1)
    ensureTmuxSession(name, dir)
    expect(() => ensureTmuxSession(name, dir)).not.toThrow()
    expect(listChatSessions('locale').map(session => session.name)).toEqual([name])
  })
})
