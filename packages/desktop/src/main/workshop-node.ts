// Workshop node on this computer: one switch in the desktop app that runs
// Wizard's workshop-node container through this PC's own Docker (Docker
// Desktop on Windows and macOS). The node dials out to the main Workshop (the
// hub) and runs its jobs here; nothing listens on this PC. See
// docs/desktop-workshop-node.md and the Workshop repo's docs/nodes.md.
//
// Rules kept here:
// - Docker is always called with argument arrays, never a shell.
// - The node key never goes on a command line: it reaches `docker run` through
//   that one child's environment (`-e WORKSHOP_NODE_KEY` without a value).
// - The key is stored encrypted with the OS keychain (safeStorage); if no
//   keychain is available it is not stored at all.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const WORKSHOP_NODE_CONTAINER = 'hermes-workshop-node'
export const WORKSHOP_NODE_DEFAULT_IMAGE = 'workshop:latest'
export const WORKSHOP_NODE_SOURCE = 'https://github.com/Wizard815/workshop.git#main'

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
const IMAGE = /^[a-z0-9][a-z0-9._/:@-]{0,199}$/i

export type WorkshopNodeSettings = {
  hubUrl: string
  nodeName: string
  image: string
  cpus: number
  memoryMb: number
  gpu: '' | 'dri' | 'nvidia'
}

export type WorkshopNodeStatus =
  | { state: 'no-docker'; detail: string }
  | { state: 'off' }
  | { state: 'running' | 'starting' | 'stopped'; detail: string }

export const DEFAULT_WORKSHOP_NODE_SETTINGS: WorkshopNodeSettings = {
  hubUrl: '',
  nodeName: '',
  image: WORKSHOP_NODE_DEFAULT_IMAGE,
  cpus: 4,
  memoryMb: 8192,
  gpu: '',
}

/** Checks and normalizes settings from the window; throws a plain message. */
export function normalizeWorkshopNodeSettings(input: unknown): WorkshopNodeSettings {
  if (!input || typeof input !== 'object') throw new Error('Settings are missing')
  const value = input as Record<string, unknown>
  const hubUrl = String(value.hubUrl ?? '').trim().replace(/\/+$/, '')
  let url: URL
  try { url = new URL(hubUrl) } catch { throw new Error('The Workshop address must look like http://192.168.20.5:8175') }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
    throw new Error('The Workshop address must be http:// or https:// with no login, query or #')
  }
  const nodeName = String(value.nodeName ?? '').trim().toLowerCase()
  if (!NAME.test(nodeName) || nodeName === 'here' || nodeName === 'auto') {
    throw new Error('The node name is letters, digits, - and _ (not "here" or "auto"): use this PC\'s hive name')
  }
  const image = String(value.image ?? '').trim() || WORKSHOP_NODE_DEFAULT_IMAGE
  if (!IMAGE.test(image) || image.startsWith('-')) throw new Error('The image name is not valid')
  const cpus = Number(value.cpus)
  if (!Number.isFinite(cpus) || cpus < 1 || cpus > 256) throw new Error('CPUs to lend must be between 1 and 256')
  const memoryMb = Math.round(Number(value.memoryMb))
  if (!Number.isFinite(memoryMb) || memoryMb < 1024 || memoryMb > 1024 * 1024) throw new Error('Memory to lend must be between 1024 and 1048576 MB')
  const gpu = value.gpu === 'dri' || value.gpu === 'nvidia' ? value.gpu : ''
  return { hubUrl: url.href.replace(/\/+$/, ''), nodeName, image, cpus, memoryMb, gpu }
}

/** The `docker run` arguments for the node. The key is passed by name only. */
export function workshopNodeRunArgs(settings: WorkshopNodeSettings, platform = process.platform): string[] {
  const args = [
    'run', '--detach',
    '--name', WORKSHOP_NODE_CONTAINER,
    '--restart', 'unless-stopped',
    // Rootless dockerd inside the node still needs this to set up its user
    // namespace (same as deploy/node/docker-compose.yml in Workshop).
    '--privileged',
    '--label', 'studio.desktop=workshop-node',
    '--cpus', String(settings.cpus),
    '--memory', `${settings.memoryMb + 2048}m`,
    '--cpu-shares', '256',
    '--oom-score-adj', '500',
    '--env', `WORKSHOP_HUB_URL=${settings.hubUrl}`,
    '--env', `WORKSHOP_NODE_NAME=${settings.nodeName}`,
    '--env', 'WORKSHOP_NODE_KEY',
    '--env', `WORKSHOP_TOTAL_CPUS=${settings.cpus}`,
    '--env', `WORKSHOP_TOTAL_MEMORY_MB=${settings.memoryMb}`,
    '--volume', `${WORKSHOP_NODE_CONTAINER}-data:/data`,
    '--volume', `${WORKSHOP_NODE_CONTAINER}-docker:/home/rootless/.local/share/docker`,
  ]
  // Docker Desktop's Linux VM has /dev/net/tun; on Linux hosts it is a host device.
  args.push('--device', '/dev/net/tun')
  if (settings.gpu === 'dri' && platform === 'linux') args.push('--device', '/dev/dri')
  if (settings.gpu === 'nvidia') args.push('--gpus', 'all')
  args.push(settings.image)
  return args
}

export type DockerResult = { code: number; stdout: string; stderr: string }
export type DockerRunner = (args: string[], env?: Record<string, string>) => Promise<DockerResult>

/** Runs the docker CLI found on PATH (Docker Desktop puts it there). */
export const runDocker: DockerRunner = (args, env) => new Promise(resolve => {
  const child = spawn('docker', args, {
    env: { ...process.env, ...(env || {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    shell: false,
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { if (stdout.length < 1 << 20) stdout += chunk })
  child.stderr.on('data', chunk => { if (stderr.length < 1 << 20) stderr += chunk })
  child.on('error', err => resolve({ code: -1, stdout, stderr: err.message }))
  child.on('close', code => resolve({ code: code ?? -1, stdout, stderr }))
})

export function scrub(text: string, key: string): string {
  return key ? text.split(key).join('[key]') : text
}

export type KeyBox = {
  available: () => boolean
  seal: (plain: string) => string
  open: (sealed: string) => string
}

type StoredSettings = WorkshopNodeSettings & { sealedKey?: string }

export class WorkshopNode {
  constructor(
    private readonly file: string,
    private readonly keys: KeyBox,
    private readonly docker: DockerRunner = runDocker,
  ) {}

  settings(): WorkshopNodeSettings & { hasKey: boolean; keychain: boolean } {
    const stored = this.read()
    const { sealedKey, ...settings } = stored
    return { ...settings, hasKey: !!sealedKey, keychain: this.keys.available() }
  }

  /** Saves settings; a blank key keeps the stored one. */
  save(input: unknown, key: unknown): void {
    const settings = normalizeWorkshopNodeSettings(input)
    const stored = this.read()
    let sealedKey = stored.sealedKey
    const newKey = typeof key === 'string' ? key.trim() : ''
    if (newKey) {
      if (newKey.length < 24 || /\s/.test(newKey)) throw new Error('The node key is at least 24 characters with no spaces: the same key as WORKSHOP_NODEKEY_<NAME> on the hub')
      if (!this.keys.available()) throw new Error('This computer has no keychain to keep the node key safe, so it was not saved')
      sealedKey = this.keys.seal(newKey)
    }
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify({ ...settings, sealedKey }, null, 2) + '\n', { mode: 0o600 })
  }

  async status(): Promise<WorkshopNodeStatus> {
    const version = await this.docker(['version', '--format', '{{.Server.Version}}'])
    if (version.code !== 0) {
      return { state: 'no-docker', detail: firstLine(version.stderr) || 'Docker is not running' }
    }
    const inspect = await this.docker(['inspect', '--format', '{{.State.Status}}|{{.State.StartedAt}}', WORKSHOP_NODE_CONTAINER])
    if (inspect.code !== 0) return { state: 'off' }
    const [status = '', started = ''] = inspect.stdout.trim().split('|')
    if (status === 'running') {
      const logs = await this.docker(['logs', '--tail', '40', WORKSHOP_NODE_CONTAINER])
      const text = `${logs.stdout}\n${logs.stderr}`
      const connected = /connected|joined/i.test(lastMatching(text, /connect|reach|joined|hub/i))
      return { state: connected ? 'running' : 'starting', detail: connected ? `Connected since ${started}` : lastMatching(text, /\S/) || 'Starting' }
    }
    return { state: 'stopped', detail: status }
  }

  /** Starts the node: builds the image from Workshop's repo if it is missing. */
  async start(onProgress: (line: string) => void = () => undefined): Promise<void> {
    const stored = this.read()
    if (!stored.hubUrl || !stored.sealedKey) throw new Error('Fill in the setup below with the node key and press Save first')
    const settings = normalizeWorkshopNodeSettings(stored)
    const key = this.keys.open(stored.sealedKey)
    const version = await this.docker(['version', '--format', '{{.Server.Version}}'])
    if (version.code !== 0) throw new Error(`Docker isn't answering. Start Docker Desktop (or the docker service) and try again. ${firstLine(version.stderr)}`)
    const image = await this.docker(['image', 'inspect', '--format', '{{.Id}}', settings.image])
    if (image.code !== 0) {
      if (settings.image !== WORKSHOP_NODE_DEFAULT_IMAGE) throw new Error(`Docker has no image ${settings.image}. Pull it first, or clear the image box to build Workshop from its repo`)
      onProgress('Building the Workshop image from its repo (a few minutes the first time)')
      const build = await this.docker(['build', '--tag', WORKSHOP_NODE_DEFAULT_IMAGE, WORKSHOP_NODE_SOURCE])
      if (build.code !== 0) throw new Error(`Building the Workshop image failed: ${lastMatching(build.stderr, /\S/)}`)
    }
    await this.docker(['rm', '--force', WORKSHOP_NODE_CONTAINER])
    onProgress('Starting the Workshop node')
    const run = await this.docker(workshopNodeRunArgs(settings), { WORKSHOP_NODE_KEY: key })
    if (run.code !== 0) throw new Error(`Docker could not start the node: ${scrub(lastMatching(run.stderr, /\S/), key)}`)
  }

  async stop(): Promise<void> {
    const result = await this.docker(['rm', '--force', WORKSHOP_NODE_CONTAINER])
    if (result.code !== 0 && !/no such container/i.test(result.stderr)) {
      throw new Error(`Docker could not stop the node: ${firstLine(result.stderr)}`)
    }
  }

  async logs(): Promise<string> {
    const stored = this.read()
    const key = stored.sealedKey && this.keys.available() ? safeOpen(this.keys, stored.sealedKey) : ''
    const result = await this.docker(['logs', '--tail', '200', WORKSHOP_NODE_CONTAINER])
    return scrub(`${result.stdout}${result.stderr}`, key)
  }

  private read(): StoredSettings {
    if (!existsSync(this.file)) return { ...DEFAULT_WORKSHOP_NODE_SETTINGS }
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<StoredSettings>
      return { ...DEFAULT_WORKSHOP_NODE_SETTINGS, ...parsed }
    } catch {
      return { ...DEFAULT_WORKSHOP_NODE_SETTINGS }
    }
  }
}

function safeOpen(keys: KeyBox, sealed: string): string {
  try { return keys.open(sealed) } catch { return '' }
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).map(line => line.trim()).find(Boolean) || ''
}

function lastMatching(text: string, pattern: RegExp): string {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => pattern.test(line))
  return lines[lines.length - 1] || ''
}
