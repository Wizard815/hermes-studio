import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  WORKSHOP_NODE_CONTAINER,
  WORKSHOP_NODE_SOURCE,
  WorkshopNode,
  normalizeWorkshopNodeSettings,
  workshopNodeRunArgs,
  type DockerRunner,
  type KeyBox,
} from '../../packages/desktop/src/main/workshop-node'

const KEY = 'k'.repeat(30) + 'secret'
const box = (available = true): KeyBox => ({
  available: () => available,
  seal: plain => Buffer.from(`sealed:${plain}`).toString('base64'),
  open: sealed => Buffer.from(sealed, 'base64').toString().replace(/^sealed:/, ''),
})
const settings = { hubUrl: 'http://192.168.20.5:8175/', nodeName: 'Codebox', cpus: 4, memoryMb: 8192, image: '', gpu: '' }

function fakeDocker(opts: { image?: boolean; running?: boolean } = {}) {
  const calls: Array<{ args: string[]; env?: Record<string, string> }> = []
  const docker: DockerRunner = async (args, env) => {
    calls.push({ args, env })
    if (args[0] === 'image') return { code: opts.image === false ? 1 : 0, stdout: 'sha256:x', stderr: '' }
    if (args[0] === 'inspect') return opts.running ? { code: 0, stdout: 'running|2026-12-20T00:00:00Z', stderr: '' } : { code: 1, stdout: '', stderr: 'No such object' }
    if (args[0] === 'logs') return { code: 0, stdout: 'node: connected to the hub at http://hub as codebox\n', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { docker, calls }
}

it('checks the address and the hive name', () => {
  expect(normalizeWorkshopNodeSettings(settings)).toMatchObject({ hubUrl: 'http://192.168.20.5:8175', nodeName: 'codebox', image: 'workshop:latest' })
  expect(() => normalizeWorkshopNodeSettings({ ...settings, hubUrl: 'ftp://hub' })).toThrow('http://')
  expect(() => normalizeWorkshopNodeSettings({ ...settings, hubUrl: 'http://user:pw@hub:8175' })).toThrow('no login')
  expect(() => normalizeWorkshopNodeSettings({ ...settings, nodeName: 'here' })).toThrow('hive name')
  expect(() => normalizeWorkshopNodeSettings({ ...settings, nodeName: 'a b' })).toThrow('hive name')
  expect(() => normalizeWorkshopNodeSettings({ ...settings, image: '--privileged' })).toThrow('image name')
})

it('never puts the node key on the docker command line', () => {
  const args = workshopNodeRunArgs(normalizeWorkshopNodeSettings(settings), 'win32')
  expect(args).toContain('WORKSHOP_NODE_KEY')
  expect(args.join(' ')).not.toContain(KEY)
  expect(args).toEqual(expect.arrayContaining(['--name', WORKSHOP_NODE_CONTAINER, '--restart', 'unless-stopped', 'WORKSHOP_NODE_NAME=codebox']))
  expect(args.at(-1)).toBe('workshop:latest')
  expect(args).not.toContain('/dev/dri')
  expect(workshopNodeRunArgs(normalizeWorkshopNodeSettings({ ...settings, gpu: 'dri' }), 'linux')).toContain('/dev/dri')
})

it('keeps the key only in the keychain-sealed file and refuses without a keychain', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wsnode-'))
  const file = join(dir, 'node.json')
  expect(() => new WorkshopNode(file, box(false), fakeDocker().docker).save(settings, KEY)).toThrow('no keychain')
  const node = new WorkshopNode(file, box(), fakeDocker().docker)
  expect(() => node.save(settings, 'short')).toThrow('24 characters')
  node.save(settings, KEY)
  expect(readFileSync(file, 'utf8')).not.toContain(KEY)
  expect(node.settings()).toMatchObject({ hasKey: true, nodeName: 'codebox' })
  node.save({ ...settings, cpus: 2 }, '')
  expect(node.settings()).toMatchObject({ hasKey: true, cpus: 2 })
})

it('builds the image from the Workshop repo when missing, then starts with the key in the env only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wsnode-'))
  const fake = fakeDocker({ image: false })
  const node = new WorkshopNode(join(dir, 'node.json'), box(), fake.docker)
  await expect(node.start()).rejects.toThrow('setup below')
  node.save(settings, KEY)
  await node.start()
  expect(fake.calls.some(call => call.args[0] === 'build' && call.args.includes(WORKSHOP_NODE_SOURCE))).toBe(true)
  const run = fake.calls.find(call => call.args[0] === 'run')
  expect(run?.env).toEqual({ WORKSHOP_NODE_KEY: KEY })
  for (const call of fake.calls) expect(call.args.join(' ')).not.toContain(KEY)
})

it('reports a connected node and says when Docker is down', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wsnode-'))
  const up = new WorkshopNode(join(dir, 'node.json'), box(), fakeDocker({ running: true }).docker)
  expect(await up.status()).toMatchObject({ state: 'running' })
  const off = new WorkshopNode(join(dir, 'node.json'), box(), fakeDocker().docker)
  expect(await off.status()).toEqual({ state: 'off' })
  const down = new WorkshopNode(join(dir, 'node.json'), box(), async () => ({ code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' }))
  expect(await down.status()).toMatchObject({ state: 'no-docker' })
  await expect(down.start()).rejects.toThrow()
})
