import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  FORGEJO_RUNNER_CONTAINER,
  FORGEJO_RUNNER_DOCKER,
  ForgejoRunner,
  forgejoRunnerConfig,
  forgejoRunnerDaemonArgs,
  forgejoRunnerDockerArgs,
  forgejoRunnerSetupArgs,
  normalizeForgejoRunnerSettings,
} from '../../packages/desktop/src/main/forgejo-runner'
import type { DockerRunner, KeyBox } from '../../packages/desktop/src/main/workshop-node'

const TOKEN = 'regtoken' + 'x'.repeat(32)
const box = (available = true): KeyBox => ({
  available: () => available,
  seal: plain => Buffer.from(`sealed:${plain}`).toString('base64'),
  open: sealed => Buffer.from(sealed, 'base64').toString().replace(/^sealed:/, ''),
})
const settings = { instanceUrl: 'http://192.168.20.5:3030/', runnerName: 'gaming-pc', labels: 'desktop:docker://node:22-bookworm\nwindows-pc', capacity: 2, cpus: 4, memoryMb: 8192, runnerImage: '', dockerImage: '' }

function fakeDocker(opts: { registerFails?: boolean; running?: boolean; imageMissing?: boolean } = {}) {
  const calls: Array<{ args: string[]; env?: Record<string, string> }> = []
  const docker: DockerRunner = async (args, env) => {
    calls.push({ args, env })
    if (args[0] === 'image') return { code: opts.imageMissing ? 1 : 0, stdout: 'sha256:x', stderr: '' }
    if (args[0] === 'network' && args[1] === 'inspect') return { code: 1, stdout: '', stderr: 'not found' }
    if (args[0] === 'inspect') return opts.running ? { code: 0, stdout: 'running|2026-12-20T00:00:00Z', stderr: '' } : { code: 1, stdout: '', stderr: 'No such object' }
    if (args[0] === 'logs') return { code: 0, stdout: 'level=info msg="runner: gaming-pc, with version: v13.0.0, declared successfully"\n', stderr: '' }
    if (args[0] === 'run' && args[1] === '--rm' && opts.registerFails && env?.RUNNER_TOKEN) {
      return { code: 1, stdout: '', stderr: `Error: register failed for token ${env.RUNNER_TOKEN}` }
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { docker, calls }
}

it('checks the address, name, labels and images', () => {
  expect(normalizeForgejoRunnerSettings(settings)).toMatchObject({
    instanceUrl: 'http://192.168.20.5:3030', runnerName: 'gaming-pc', labels: ['desktop:docker://node:22-bookworm', 'windows-pc'],
    runnerImage: 'data.forgejo.org/forgejo/runner:13', dockerImage: 'docker:dind-rootless',
  })
  expect(() => normalizeForgejoRunnerSettings({ ...settings, instanceUrl: 'http://u:p@forge' })).toThrow('no login')
  expect(() => normalizeForgejoRunnerSettings({ ...settings, runnerName: 'a b' })).toThrow('runner name')
  expect(() => normalizeForgejoRunnerSettings({ ...settings, labels: 'x:host' })).toThrow('Labels look like')
  expect(() => normalizeForgejoRunnerSettings({ ...settings, labels: 'a"\n  privileged: true' })).toThrow('Labels look like')
  expect(() => normalizeForgejoRunnerSettings({ ...settings, dockerImage: '--privileged' })).toThrow('image name')
  expect(() => normalizeForgejoRunnerSettings({ ...settings, capacity: 9 })).toThrow('between 1 and 8')
})

it('gives jobs no Docker socket and keeps the runner off this PC\'s Docker', () => {
  const s = normalizeForgejoRunnerSettings(settings)
  const config = forgejoRunnerConfig(s)
  expect(config).toContain('docker_host: "-"')
  expect(config).toContain('privileged: false')
  expect(config).toContain('    - "windows-pc"')
  const all = [forgejoRunnerDockerArgs(s), forgejoRunnerSetupArgs(s, true), forgejoRunnerDaemonArgs(s)].map(args => args.join(' '))
  for (const line of all) {
    expect(line).not.toContain('docker.sock')
    expect(line).not.toContain(TOKEN)
  }
  expect(forgejoRunnerDaemonArgs(s)).toContain('DOCKER_HOST=tcp://docker:2375')
  expect(forgejoRunnerDaemonArgs(s)).not.toContain('--privileged')
  expect(forgejoRunnerDockerArgs(s)).not.toContain('--publish')
  expect(forgejoRunnerSetupArgs(s, true)).toContain('RUNNER_TOKEN')
  expect(forgejoRunnerSetupArgs(s, false)).not.toContain('RUNNER_TOKEN')
})

it('keeps the token sealed, registers once with it in the env only, then deletes it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fjrunner-'))
  const file = join(dir, 'runner.json')
  expect(() => new ForgejoRunner(file, box(false), fakeDocker().docker).save(settings, TOKEN)).toThrow('no keychain')
  const { docker, calls } = fakeDocker({ imageMissing: true })
  const runner = new ForgejoRunner(file, box(), docker)
  expect(() => runner.save(settings, 'short')).toThrow('registration token')
  await expect(runner.start()).rejects.toThrow('Save first')
  runner.save(settings, TOKEN)
  expect(readFileSync(file, 'utf8')).not.toContain(TOKEN)
  expect(runner.settings()).toMatchObject({ hasToken: true, registered: false })

  await runner.start()
  expect(calls.filter(c => c.args[0] === 'pull').map(c => c.args[1])).toEqual(['data.forgejo.org/forgejo/runner:13', 'docker:dind-rootless'])
  const setup = calls.find(c => c.args[0] === 'run' && c.args[1] === '--rm')!
  expect(setup.env).toMatchObject({ RUNNER_TOKEN: TOKEN })
  expect(setup.env!.RUNNER_CONFIG).toContain('capacity: 2')
  for (const call of calls) expect(call.args.join(' ')).not.toContain(TOKEN)
  const runs = calls.filter(c => c.args[0] === 'run').map(c => c.args.includes('--name') ? c.args[c.args.indexOf('--name') + 1] : 'setup')
  expect(runs).toEqual([FORGEJO_RUNNER_DOCKER, 'setup', FORGEJO_RUNNER_CONTAINER])
  expect(readFileSync(file, 'utf8')).not.toContain('sealedToken')
  expect(runner.settings()).toMatchObject({ hasToken: false, registered: true })

  // Next start: no token needed, nothing registered again.
  calls.length = 0
  await runner.start()
  expect(calls.find(c => c.args[1] === '--rm')!.env).not.toHaveProperty('RUNNER_TOKEN')

  // A new address or name needs a new registration.
  runner.save({ ...settings, runnerName: 'other-pc' }, '')
  await expect(runner.start()).rejects.toThrow('registration token')
})

it('reports a refused registration without the token and keeps it for a retry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fjrunner-'))
  const { docker, calls } = fakeDocker({ registerFails: true })
  const runner = new ForgejoRunner(join(dir, 'runner.json'), box(), docker)
  runner.save(settings, TOKEN)
  const error = await runner.start().catch(err => err as Error)
  expect(error.message).toContain('did not accept')
  expect(error.message).not.toContain(TOKEN)
  expect(calls.at(-1)!.args).toEqual(['rm', '--force', FORGEJO_RUNNER_DOCKER])
  expect(runner.settings()).toMatchObject({ hasToken: true, registered: false })
})

it('shows connected once the runner declared itself to Forgejo', async () => {
  const runner = new ForgejoRunner(join(mkdtempSync(join(tmpdir(), 'fjrunner-')), 'r.json'), box(), fakeDocker({ running: true }).docker)
  expect(await runner.status()).toMatchObject({ state: 'running' })
  const off = new ForgejoRunner(join(mkdtempSync(join(tmpdir(), 'fjrunner-')), 'r.json'), box(), fakeDocker().docker)
  expect(await off.status()).toEqual({ state: 'off' })
})
