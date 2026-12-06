import { spawn, spawnSync } from 'node:child_process'

/**
 * VM sandboxes (docs/sandbox.md#vm-sandboxes): Docker Sandboxes' `sbx` CLI makes one microVM per
 * sandbox, with its own kernel and its own Docker inside. Studio drives it only through `sbx create`,
 * `sbx exec`, `sbx ls`, `sbx stop` and `sbx rm`, so it works the same when `STUDIO_SBX` is `ssh vm-host sbx`
 * (Studio's container on Unraid can't run sbx itself: sbx needs Ubuntu 24.04+ with KVM).
 * Files go in and out through `sbx exec -i` (stdin), never `sbx cp`, so no host path is involved.
 */

export interface VmExecResult { exitCode: number; output: string }

export interface SandboxVm {
  available(): boolean
  /** Why VMs can't be made here, for the error and the Test Lab card. */
  reason(): string
  create(name: string, opts: { memoryGb: number; cpus: number }): Promise<void>
  exec(name: string, command: string, opts: { workdir?: string; timeoutSeconds: number; stdin?: Buffer }): Promise<VmExecResult>
  /** Names of the sandboxes sbx has, with their status (running, stopped, …). */
  list(prefix: string): Promise<Map<string, string>>
  /** Stops the VM, keeping its disk; the next exec starts it again (`sbx exec` does). */
  stop(name: string): Promise<void>
  remove(name: string): Promise<void>
}

const MAX_CAPTURE = 4 * 1024 * 1024

/** The sbx command: `sbx` by default, or STUDIO_SBX split on spaces (e.g. `ssh -T studio@vm-host sbx`). */
export function sbxCommand(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = String(env.STUDIO_SBX ?? '').trim()
  if (raw === 'off') return []
  return raw ? raw.split(/\s+/) : ['sbx']
}

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

/** Text `sbx ls` prints: a header row, then one row per sandbox (SANDBOX, AGENT, STATUS, ...). */
export function parseSbxList(text: string): Map<string, string> {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean)
  const out = new Map<string, string>()
  const header = lines[0]?.split(/\s{2,}|\t/).map(cell => cell.trim().toUpperCase()) || []
  const statusAt = Math.max(0, header.indexOf('STATUS'))
  for (const line of lines.slice(1)) {
    const cells = line.split(/\s{2,}|\t/).map(cell => cell.trim())
    if (cells[0]) out.set(cells[0], (cells[statusAt] || '').toLowerCase())
  }
  return out
}

export class SbxVm implements SandboxVm {
  private checked: { ok: boolean; reason: string } | null = null

  constructor(private readonly command: string[] = sbxCommand(), private readonly probe = true) {}

  available(): boolean { return this.check().ok }
  reason(): string { return this.check().reason }

  /** Once per process: is the sbx command there at all (`sbx version`)? Cheap after the first call. */
  private check() {
    if (this.checked) return this.checked
    if (!this.command.length) return (this.checked = { ok: false, reason: 'VM sandboxes are off (STUDIO_SBX=off)' })
    if (!this.probe) return (this.checked = { ok: true, reason: '' })
    const [bin, ...args] = this.command
    const res = spawnSync(bin, [...args, 'version'], { timeout: 15_000, encoding: 'utf8' })
    const ok = res.status === 0
    this.checked = ok ? { ok, reason: '' } : {
      ok,
      reason: `VM sandboxes need Docker Sandboxes (sbx) on an Ubuntu 24.04+ machine with KVM: run scripts/install-sbx.sh there, then set STUDIO_SBX (docs/sandbox.md#vm-sandboxes). ${String(res.stderr || res.error?.message || '').trim().split('\n').at(-1) || ''}`.trim(),
    }
    return this.checked
  }

  private run(args: string[], opts: { timeoutSeconds: number; stdin?: Buffer }): Promise<VmExecResult> {
    const [bin, ...pre] = this.command
    // ssh joins its arguments into one line for the far side's shell: quote each one so a script stays one word.
    const viaSsh = /(^|\/)ssh$/.test(bin)
    const argv = viaSsh ? [...pre.slice(0, -1), [pre.at(-1) || 'sbx', ...args].map(quote).join(' ')] : [...pre, ...args]
    return new Promise((resolve, reject) => {
      const child = spawn(bin, argv, { stdio: [opts.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
      const chunks: Buffer[] = []
      let size = 0
      const take = (chunk: Buffer) => {
        size += chunk.length
        chunks.push(chunk)
        // Keep the end: drop old chunks once well past the cap.
        while (size > MAX_CAPTURE && chunks.length > 1) size -= chunks.shift()!.length
      }
      child.stdout!.on('data', take)
      child.stderr!.on('data', take)
      const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutSeconds * 1000)
      child.on('error', error => { clearTimeout(timer); reject(error) })
      child.on('close', (code, signal) => {
        clearTimeout(timer)
        resolve({ exitCode: signal === 'SIGKILL' ? 137 : code ?? 1, output: Buffer.concat(chunks).toString('utf8') })
      })
      if (opts.stdin) child.stdin!.end(opts.stdin)
    })
  }

  async create(name: string, _opts: { memoryGb: number; cpus: number }): Promise<void> {
    // `shell` is sbx's plain agent; no path means no host folder is mounted (sbx 0.42+).
    const made = await this.run(['create', '--name', name, 'shell'], { timeoutSeconds: 300 })
    if (made.exitCode !== 0) throw new Error(`sbx create failed: ${made.output.trim().split('\n').slice(-3).join(' ')}`)
    const ready = await this.exec(name, 'mkdir -p /work', { timeoutSeconds: 120 })
    if (ready.exitCode !== 0) throw new Error(`The VM started but did not answer: ${ready.output.trim().slice(-300)}`)
  }

  exec(name: string, command: string, opts: { workdir?: string; timeoutSeconds: number; stdin?: Buffer }): Promise<VmExecResult> {
    const script = opts.workdir ? `mkdir -p ${quote(opts.workdir)} && cd ${quote(opts.workdir)} && ${command}` : command
    return this.run(['exec', ...(opts.stdin ? ['-i'] : []), name, 'sh', '-c', script], opts)
  }

  async list(prefix: string): Promise<Map<string, string>> {
    const listed = await this.run(['ls'], { timeoutSeconds: 60 })
    if (listed.exitCode !== 0) throw new Error(`sbx ls failed: ${listed.output.trim().slice(-300)}`)
    return new Map([...parseSbxList(listed.output)].filter(([name]) => name.startsWith(prefix)))
  }

  async stop(name: string): Promise<void> {
    const done = await this.run(['stop', name], { timeoutSeconds: 180 })
    if (done.exitCode !== 0 && !/not running|already stopped/i.test(done.output)) throw new Error(`sbx stop failed: ${done.output.trim().slice(-300)}`)
  }

  async remove(name: string): Promise<void> {
    const done = await this.run(['rm', '--force', name], { timeoutSeconds: 180 })
    if (done.exitCode !== 0 && !/not found|no such/i.test(done.output)) throw new Error(`sbx rm failed: ${done.output.trim().slice(-300)}`)
  }
}
