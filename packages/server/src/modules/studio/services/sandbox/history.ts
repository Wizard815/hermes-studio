import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * What happened to each sandbox, kept after the sandbox is gone (docs/sandbox.md#what-a-chat-keeps):
 * made, paused, started again, each command with its exit code, saved, removed and why. Plus one
 * saved copy of /work per chat (`session`), so a chat whose sandbox was removed gets its files back.
 */

export type SandboxEventKind = 'created' | 'resumed' | 'paused' | 'exec' | 'saved' | 'not_saved' | 'restored' | 'removed'

export interface SandboxEvent {
  at: number
  sandbox: string
  event: SandboxEventKind
  /** The chat this sandbox belongs to ('' for one an agent made by hand). */
  session: string
  /** The paired Studio it was lent to ('' for this Studio). */
  owner: string
  kind?: string
  command?: string
  /** What the caller says the command is (the model's own command inside Hermes's wrapper). */
  label?: string
  exitCode?: number
  ms?: number
  reason?: string
  bytes?: number
}

export interface SavedWork { session: string; owner: string; sandbox: string; savedAt: number; bytes: number }

/** What a chat had before its new sandbox: shown to the model so it rebuilds on purpose. */
export interface PreviousSandbox {
  sandbox: string
  createdAt: number
  removedAt: number
  reason: string
  /** Its last commands, oldest first. */
  commands: Array<{ command: string; exitCode?: number }>
  /** /work came back from this copy ('' fields when nothing was saved). */
  restored: { savedAt: number; bytes: number } | null
}

const MAX_LOG_BYTES = 5 * 1024 * 1024
/** Saved /work copies older than this are deleted. */
export const SAVED_DAYS = 30
/** All saved copies together stay under this: the oldest go first. */
export const SAVED_MAX_BYTES = 5 * 1024 ** 3

export class SandboxHistory {
  constructor(private readonly home: () => string, private readonly now: () => number) {}

  private file() { return join(this.home(), 'history.jsonl') }
  private savedDir() { return join(this.home(), 'saved') }
  private key(session: string, owner: string) { return createHash('sha256').update(`${owner}|${session}`).digest('hex').slice(0, 32) }

  add(event: Omit<SandboxEvent, 'at'> & { at?: number }) {
    mkdirSync(this.home(), { recursive: true })
    try {
      if (statSync(this.file()).size > MAX_LOG_BYTES) {
        const kept = readFileSync(this.file(), 'utf8').split('\n').filter(Boolean)
        writeFileSync(this.file(), kept.slice(Math.floor(kept.length / 2)).join('\n') + '\n')
      }
    } catch { /* no log yet */ }
    const clean: SandboxEvent = { ...event, at: event.at ?? this.now(), command: event.command?.slice(0, 2000), label: event.label?.slice(0, 500) }
    if (clean.command === undefined) delete clean.command
    if (clean.label === undefined) delete clean.label
    appendFileSync(this.file(), JSON.stringify(clean) + '\n')
  }

  all(): SandboxEvent[] {
    try {
      return readFileSync(this.file(), 'utf8').split('\n').filter(Boolean).flatMap(line => {
        try { return [JSON.parse(line) as SandboxEvent] } catch { return [] }
      })
    } catch { return [] }
  }

  /** Newest first. `owner` limits a paired Studio to its own sandboxes. */
  list(filter: { owner?: string; sandbox?: string; session?: string; limit?: number }): SandboxEvent[] {
    const limit = Math.min(1000, Math.max(1, filter.limit || 200))
    return this.all()
      .filter(e => (filter.owner === undefined || e.owner === filter.owner)
        && (!filter.sandbox || e.sandbox === filter.sandbox)
        && (!filter.session || e.session === filter.session))
      .reverse().slice(0, limit)
  }

  /** The chat's last removed sandbox other than `current`, with its last commands. */
  previous(session: string, owner: string, current: string): Omit<PreviousSandbox, 'restored'> | null {
    const mine = this.all().filter(e => e.session === session && e.owner === owner && e.sandbox !== current)
    const removed = [...mine].reverse().find(e => e.event === 'removed')
    if (!removed) return null
    const of = mine.filter(e => e.sandbox === removed.sandbox)
    return {
      sandbox: removed.sandbox,
      createdAt: of.find(e => e.event === 'created')?.at || 0,
      removedAt: removed.at,
      reason: removed.reason || 'removed',
      // Setup steps are labelled in brackets, e.g. "(setup)": not the model's own commands.
      commands: of.filter(e => e.event === 'exec' && !(e.label || e.command || '').startsWith('(')).slice(-10).map(e => ({ command: e.label || e.command || '', exitCode: e.exitCode })),
    }
  }

  save(work: Omit<SavedWork, 'savedAt' | 'bytes'>, tar: Buffer): SavedWork {
    mkdirSync(this.savedDir(), { recursive: true })
    const base = join(this.savedDir(), this.key(work.session, work.owner))
    const meta: SavedWork = { ...work, savedAt: this.now(), bytes: tar.length }
    writeFileSync(`${base}.tar`, tar)
    writeFileSync(`${base}.json`, JSON.stringify(meta))
    return meta
  }

  load(session: string, owner: string): { tar: Buffer; meta: SavedWork } | null {
    const base = join(this.savedDir(), this.key(session, owner))
    try {
      const meta = JSON.parse(readFileSync(`${base}.json`, 'utf8')) as SavedWork
      if (meta.session !== session || meta.owner !== owner) return null
      return { tar: readFileSync(`${base}.tar`), meta }
    } catch { return null }
  }

  /** Deletes saved copies older than SAVED_DAYS, then the oldest while all of them pass `maxBytes`. */
  prune(maxBytes = SAVED_MAX_BYTES): number {
    let gone = 0
    let names: string[] = []
    try { names = readdirSync(this.savedDir()) } catch { return 0 }
    const cutoff = this.now() - SAVED_DAYS * 86_400_000
    const kept: Array<{ base: string; savedAt: number; bytes: number }> = []
    const drop = (base: string) => { rmSync(`${base}.json`, { force: true }); rmSync(`${base}.tar`, { force: true }); gone++ }
    for (const name of names.filter(n => n.endsWith('.json'))) {
      const base = join(this.savedDir(), name.slice(0, -5))
      let savedAt = 0
      try { savedAt = Number(JSON.parse(readFileSync(`${base}.json`, 'utf8')).savedAt) || 0 } catch { /* broken: remove */ }
      let bytes = 0
      try { bytes = statSync(`${base}.tar`).size } catch { /* missing tar */ }
      if (savedAt < cutoff || !bytes) drop(base)
      else kept.push({ base, savedAt, bytes })
    }
    let total = kept.reduce((sum, item) => sum + item.bytes, 0)
    for (const item of kept.sort((a, b) => a.savedAt - b.savedAt)) {
      if (total <= maxBytes) break
      drop(item.base)
      total -= item.bytes
    }
    return gone
  }
}
