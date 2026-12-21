// Forgejo runner on this computer: one switch in the desktop app that makes
// this PC a runner for Wizard's Forgejo, through this PC's own Docker
// (Docker Desktop on Windows and macOS). See docs/desktop-house.md.
//
// Workflows never get this PC's Docker. The runner talks to a separate
// rootless Docker in its own container (`hermes-forgejo-runner-docker`) on a
// private network, and job containers get no Docker socket (docker_host "-").
//
// Rules kept here (same as the Workshop node):
// - Docker is always called with argument arrays, never a shell on this PC.
// - The registration token never goes on this PC's command lines: it reaches
//   the one-off register container through that child's environment.
// - The token is kept encrypted with the OS keychain only until it is used;
//   after registering it is deleted (the runner keeps its own .runner file).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { runDocker, scrub, type DockerRunner, type KeyBox } from './workshop-node'

export const FORGEJO_RUNNER_CONTAINER = 'hermes-forgejo-runner'
export const FORGEJO_RUNNER_DOCKER = 'hermes-forgejo-runner-docker'
export const FORGEJO_RUNNER_NETWORK = 'hermes-forgejo-runner'
export const FORGEJO_RUNNER_DATA = 'hermes-forgejo-runner-data'
export const FORGEJO_RUNNER_DOCKER_DATA = 'hermes-forgejo-runner-docker-data'
export const FORGEJO_RUNNER_DEFAULT_IMAGE = 'data.forgejo.org/forgejo/runner:13'
export const FORGEJO_RUNNER_DEFAULT_DOCKER_IMAGE = 'docker:dind-rootless'
export const FORGEJO_RUNNER_DEFAULT_LABELS = 'desktop:docker://node:22-bookworm'

const NAME = /^[a-z0-9][a-z0-9_.-]{0,63}$/i
const IMAGE = /^[a-z0-9][a-z0-9._/:@-]{0,199}$/i
const LABEL = /^[a-z0-9][a-z0-9_.-]{0,63}(:docker:\/\/[a-z0-9][a-z0-9._/:@-]{0,199})?$/i

export type ForgejoRunnerSettings = {
  instanceUrl: string
  runnerName: string
  labels: string[]
  capacity: number
  cpus: number
  memoryMb: number
  runnerImage: string
  dockerImage: string
}

export type ForgejoRunnerStatus =
  | { state: 'no-docker'; detail: string }
  | { state: 'off' }
  | { state: 'running' | 'starting' | 'stopped'; detail: string }

export const DEFAULT_FORGEJO_RUNNER_SETTINGS: ForgejoRunnerSettings = {
  instanceUrl: '',
  runnerName: '',
  labels: [FORGEJO_RUNNER_DEFAULT_LABELS],
  capacity: 1,
  cpus: 4,
  memoryMb: 8192,
  runnerImage: FORGEJO_RUNNER_DEFAULT_IMAGE,
  dockerImage: FORGEJO_RUNNER_DEFAULT_DOCKER_IMAGE,
}

/** Checks and normalizes settings from the window; throws a plain message. */
export function normalizeForgejoRunnerSettings(input: unknown): ForgejoRunnerSettings {
  if (!input || typeof input !== 'object') throw new Error('Settings are missing')
  const value = input as Record<string, unknown>
  const raw = String(value.instanceUrl ?? '').trim().replace(/\/+$/, '')
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('The Forgejo address must look like http://192.168.20.5:3030') }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
    throw new Error('The Forgejo address must be http:// or https:// with no login, query or #')
  }
  const runnerName = String(value.runnerName ?? '').trim()
  if (!NAME.test(runnerName)) throw new Error('The runner name is letters, digits, ., - and _, for example this PC\'s name')
  const list = Array.isArray(value.labels) ? value.labels : String(value.labels ?? '').split(/[,\n]/)
  const labels = [...new Set(list.map(item => String(item).trim()).filter(Boolean))]
  if (!labels.length) labels.push(FORGEJO_RUNNER_DEFAULT_LABELS)
  if (labels.length > 20) throw new Error('Use 20 labels or fewer')
  for (const label of labels) {
    if (!LABEL.test(label)) throw new Error(`Labels look like name or name:docker://image, for example ${FORGEJO_RUNNER_DEFAULT_LABELS} (not ${label})`)
  }
  const capacity = Math.round(Number(value.capacity))
  if (!Number.isFinite(capacity) || capacity < 1 || capacity > 8) throw new Error('Jobs at a time must be between 1 and 8')
  const cpus = Number(value.cpus)
  if (!Number.isFinite(cpus) || cpus < 1 || cpus > 256) throw new Error('CPUs to lend must be between 1 and 256')
  const memoryMb = Math.round(Number(value.memoryMb))
  if (!Number.isFinite(memoryMb) || memoryMb < 1024 || memoryMb > 1024 * 1024) throw new Error('Memory to lend must be between 1024 and 1048576 MB')
  const runnerImage = String(value.runnerImage ?? '').trim() || FORGEJO_RUNNER_DEFAULT_IMAGE
  const dockerImage = String(value.dockerImage ?? '').trim() || FORGEJO_RUNNER_DEFAULT_DOCKER_IMAGE
  for (const image of [runnerImage, dockerImage]) {
    if (!IMAGE.test(image) || image.startsWith('-')) throw new Error(`The image name ${image} is not valid`)
  }
  return { instanceUrl: url.href.replace(/\/+$/, ''), runnerName, labels, capacity, cpus, memoryMb, runnerImage, dockerImage }
}

/** The runner's config.yml. Every value in it was checked above, and labels are quoted. */
export function forgejoRunnerConfig(settings: ForgejoRunnerSettings): string {
  return [
    'log:',
    '  level: info',
    'runner:',
    '  file: /data/.runner',
    `  capacity: ${settings.capacity}`,
    '  timeout: 3h',
    '  labels:',
    ...settings.labels.map(label => `    - ${JSON.stringify(label)}`),
    'container:',
    '  network: ""',
    '  privileged: false',
    // Jobs get no Docker socket, not even the private one.
    '  docker_host: "-"',
    '  valid_volumes: []',
    '',
  ].join('\n')
}

/** The rootless Docker the runner's jobs run in, reachable only on the private network. */
export function forgejoRunnerDockerArgs(settings: ForgejoRunnerSettings): string[] {
  return [
    'run', '--detach',
    '--name', FORGEJO_RUNNER_DOCKER,
    '--restart', 'unless-stopped',
    // Rootless dockerd still needs this to set up its user namespace; it runs as an unprivileged user.
    '--privileged',
    '--network', FORGEJO_RUNNER_NETWORK,
    '--network-alias', 'docker',
    '--label', 'studio.desktop=forgejo-runner',
    '--cpus', String(settings.cpus),
    '--memory', `${settings.memoryMb}m`,
    '--cpu-shares', '256',
    '--oom-score-adj', '500',
    '--env', 'DOCKER_TLS_CERTDIR=',
    '--device', '/dev/net/tun',
    '--volume', `${FORGEJO_RUNNER_DOCKER_DATA}:/home/rootless/.local/share/docker`,
    settings.dockerImage,
    '--host', 'tcp://0.0.0.0:2375', '--tls=false',
  ]
}

// Runs inside the one-off container. Values come in as environment variables, never as text in the script.
const SETUP_SCRIPT = [
  'set -e',
  'cd /data',
  'printf "%s" "$RUNNER_CONFIG" > config.yml',
  'if [ -n "$RUNNER_TOKEN" ]; then',
  '  rm -f .runner',
  '  forgejo-runner register --no-interactive --config config.yml --instance "$RUNNER_INSTANCE" --token "$RUNNER_TOKEN" --name "$RUNNER_NAME" --labels "$RUNNER_LABELS"',
  'fi',
].join('\n')

/** Writes config.yml and, with a token, registers the runner (one-off container). */
export function forgejoRunnerSetupArgs(settings: ForgejoRunnerSettings, register: boolean): string[] {
  return [
    'run', '--rm',
    '--network', FORGEJO_RUNNER_NETWORK,
    '--volume', `${FORGEJO_RUNNER_DATA}:/data`,
    '--env', 'RUNNER_CONFIG',
    '--env', `RUNNER_INSTANCE=${settings.instanceUrl}`,
    '--env', `RUNNER_NAME=${settings.runnerName}`,
    '--env', `RUNNER_LABELS=${settings.labels.join(',')}`,
    ...(register ? ['--env', 'RUNNER_TOKEN'] : []),
    '--entrypoint', 'sh',
    settings.runnerImage,
    '-c', SETUP_SCRIPT,
  ]
}

/** The runner daemon. It reaches only the private Docker, never this PC's. */
export function forgejoRunnerDaemonArgs(settings: ForgejoRunnerSettings): string[] {
  return [
    'run', '--detach',
    '--name', FORGEJO_RUNNER_CONTAINER,
    '--restart', 'unless-stopped',
    '--network', FORGEJO_RUNNER_NETWORK,
    '--label', 'studio.desktop=forgejo-runner',
    '--cpus', '1',
    '--memory', '512m',
    '--env', 'DOCKER_HOST=tcp://docker:2375',
    '--volume', `${FORGEJO_RUNNER_DATA}:/data`,
    '--entrypoint', 'forgejo-runner',
    settings.runnerImage,
    'daemon', '--config', '/data/config.yml',
  ]
}

type StoredSettings = ForgejoRunnerSettings & { sealedToken?: string; registeredFor?: string }

const registrationOf = (settings: ForgejoRunnerSettings) => `${settings.instanceUrl}|${settings.runnerName}`

export class ForgejoRunner {
  constructor(
    private readonly file: string,
    private readonly keys: KeyBox,
    private readonly docker: DockerRunner = runDocker,
  ) {}

  settings(): ForgejoRunnerSettings & { hasToken: boolean; registered: boolean; keychain: boolean } {
    const { sealedToken, registeredFor, ...settings } = this.read()
    return {
      ...settings,
      hasToken: !!sealedToken,
      registered: !!registeredFor && registeredFor === registrationOf(settings),
      keychain: this.keys.available(),
    }
  }

  /** Saves settings; a blank token keeps any token not used yet. */
  save(input: unknown, token: unknown): void {
    const settings = normalizeForgejoRunnerSettings(input)
    const stored = this.read()
    let sealedToken = stored.sealedToken
    const newToken = typeof token === 'string' ? token.trim() : ''
    if (newToken) {
      if (newToken.length < 16 || newToken.length > 200 || /\s/.test(newToken)) {
        throw new Error('The registration token is the long code from Forgejo\'s "Create new runner" (Site administration, an organization or a repo → Actions → Runners)')
      }
      if (!this.keys.available()) throw new Error('This computer has no keychain to keep the token safe, so it was not saved')
      sealedToken = this.keys.seal(newToken)
    }
    this.write({ ...settings, sealedToken, registeredFor: stored.registeredFor })
  }

  async status(): Promise<ForgejoRunnerStatus> {
    const version = await this.docker(['version', '--format', '{{.Server.Version}}'])
    if (version.code !== 0) return { state: 'no-docker', detail: firstLine(version.stderr) || 'Docker is not running' }
    const inspect = await this.docker(['inspect', '--format', '{{.State.Status}}|{{.State.StartedAt}}', FORGEJO_RUNNER_CONTAINER])
    if (inspect.code !== 0) return { state: 'off' }
    const [status = '', started = ''] = inspect.stdout.trim().split('|')
    if (status !== 'running') return { state: 'stopped', detail: status }
    const logs = await this.docker(['logs', '--tail', '60', FORGEJO_RUNNER_CONTAINER])
    const text = `${logs.stdout}\n${logs.stderr}`
    const last = lastMatching(text, /declare|cannot|error|fail|unable|ping|task/i)
    const connected = /declare/i.test(last) && !/fail|error|cannot/i.test(last) || /task \d+/i.test(last)
    return { state: connected ? 'running' : 'starting', detail: connected ? `Connected since ${started}` : last || lastMatching(text, /\S/) || 'Starting' }
  }

  /** Turns the runner on: registers first when needed, then starts its Docker and the daemon. */
  async start(onProgress: (line: string) => void = () => undefined): Promise<void> {
    const stored = this.read()
    if (!stored.instanceUrl) throw new Error('Fill in the setup below and press Save first')
    const settings = normalizeForgejoRunnerSettings(stored)
    const register = stored.registeredFor !== registrationOf(settings)
    if (register && !stored.sealedToken) {
      throw new Error('Paste a registration token from Forgejo (Actions → Runners → Create new runner) and press Save: this runner is not registered yet')
    }
    const token = register && stored.sealedToken ? this.keys.open(stored.sealedToken) : ''
    const version = await this.docker(['version', '--format', '{{.Server.Version}}'])
    if (version.code !== 0) throw new Error(`Docker isn't answering. Start Docker Desktop (or the docker service) and try again. ${firstLine(version.stderr)}`)

    for (const image of [settings.runnerImage, settings.dockerImage]) {
      if ((await this.docker(['image', 'inspect', '--format', '{{.Id}}', image])).code === 0) continue
      onProgress(`Downloading ${image}`)
      const pull = await this.docker(['pull', image])
      if (pull.code !== 0) throw new Error(`Docker could not download ${image}: ${lastMatching(pull.stderr, /\S/)}`)
    }
    const network = await this.docker(['network', 'inspect', '--format', '{{.Name}}', FORGEJO_RUNNER_NETWORK])
    if (network.code !== 0) {
      const made = await this.docker(['network', 'create', '--label', 'studio.desktop=forgejo-runner', FORGEJO_RUNNER_NETWORK])
      if (made.code !== 0) throw new Error(`Docker could not make the runner's network: ${firstLine(made.stderr)}`)
    }
    await this.docker(['rm', '--force', FORGEJO_RUNNER_CONTAINER, FORGEJO_RUNNER_DOCKER])

    onProgress('Starting the runner\'s own Docker')
    const dind = await this.docker(forgejoRunnerDockerArgs(settings))
    if (dind.code !== 0) throw new Error(`Docker could not start the runner's own Docker: ${lastMatching(dind.stderr, /\S/)}`)

    onProgress(register ? 'Registering with Forgejo' : 'Writing the runner settings')
    const env: Record<string, string> = { RUNNER_CONFIG: forgejoRunnerConfig(settings) }
    if (register) env.RUNNER_TOKEN = token
    const setup = await this.docker(forgejoRunnerSetupArgs(settings, register), env)
    if (setup.code !== 0) {
      await this.docker(['rm', '--force', FORGEJO_RUNNER_DOCKER])
      const why = scrub(lastMatching(`${setup.stdout}\n${setup.stderr}`, /\S/), token)
      throw new Error(register
        ? `Forgejo did not accept the registration. Check the address and make a new token. ${why}`
        : `Writing the runner settings failed: ${why}`)
    }
    if (register) {
      // The token is used up; the runner keeps its own credentials in /data/.runner.
      this.write({ ...settings, sealedToken: undefined, registeredFor: registrationOf(settings) })
    }

    onProgress('Starting the runner')
    const run = await this.docker(forgejoRunnerDaemonArgs(settings))
    if (run.code !== 0) throw new Error(`Docker could not start the runner: ${lastMatching(run.stderr, /\S/)}`)
  }

  /** Turns the runner off; its registration and its Docker's images stay for next time. */
  async stop(): Promise<void> {
    const result = await this.docker(['rm', '--force', FORGEJO_RUNNER_CONTAINER, FORGEJO_RUNNER_DOCKER])
    if (result.code !== 0 && !/no such container/i.test(result.stderr)) {
      throw new Error(`Docker could not stop the runner: ${firstLine(result.stderr)}`)
    }
  }

  async logs(): Promise<string> {
    const stored = this.read()
    const token = stored.sealedToken && this.keys.available() ? safeOpen(this.keys, stored.sealedToken) : ''
    const result = await this.docker(['logs', '--tail', '200', FORGEJO_RUNNER_CONTAINER])
    return scrub(`${result.stdout}${result.stderr}`, token)
  }

  private read(): StoredSettings {
    if (!existsSync(this.file)) return { ...DEFAULT_FORGEJO_RUNNER_SETTINGS }
    try {
      return { ...DEFAULT_FORGEJO_RUNNER_SETTINGS, ...(JSON.parse(readFileSync(this.file, 'utf8')) as Partial<StoredSettings>) }
    } catch {
      return { ...DEFAULT_FORGEJO_RUNNER_SETTINGS }
    }
  }

  private write(value: StoredSettings): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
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
