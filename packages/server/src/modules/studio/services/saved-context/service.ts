import { getFirstSessionMessageByRole, getSession } from '../../public/sessions'

/**
 * Saved contexts (docs/saved-context.md): a chat's prompt cache in llama-server,
 * kept under a name through Argos and loaded back later, so the chat's next
 * turn starts where it stopped instead of reading the whole conversation again.
 *
 * Argos does the work (GET /api/ctx, POST /api/ctx/save|restore,
 * DELETE /api/ctx/{name}): it finds the slot the chat is in from its first
 * user message, and points the chat back at the slot it restores into.
 * Studio only checks the chat is the caller's and passes that message along.
 *
 * Used by the agents' tool (ekko_studio_use_context) and `/ctx` in any chat.
 */

export const CONTEXT_ACTIONS = ['list', 'save', 'restore', 'delete'] as const
export type ContextAction = typeof CONTEXT_ACTIONS[number]

export interface ContextCaller { id?: string | number | null; role?: string | null }
export interface ContextChat { id: string; user_id?: string | number | null; studio_user_id?: string | number | null; model?: string | null; source?: string | null; agent?: string | null; parent_session_id?: string | null; title?: string | null }

export interface SavedContextDeps {
  env?: NodeJS.ProcessEnv
  fetch?: typeof fetch
  getChat?: (id: string) => ContextChat | null
  /** The chat's first message from the person, as sent to the model. */
  firstUserMessage?: (id: string) => string
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void } | unknown
  clearTimer?: (timer: any) => void
}

/** Automatic saves and loads: on when Argos is set, unless STUDIO_CONTEXT_AUTO=off. */
export function autoSettings(env: NodeJS.ProcessEnv = process.env) {
  const off = /^(0|off|false|no)$/i.test(String(env.STUDIO_CONTEXT_AUTO || '').trim())
  const num = (value: unknown, fallback: number) => {
    const n = Number(value)
    return Number.isFinite(n) && n >= 0 ? n : fallback
  }
  return {
    on: !off && !!argosApi(env),
    idleMs: num(env.STUDIO_CONTEXT_AUTO_IDLE_MIN, 5) * 60_000,
    minTokens: num(env.STUDIO_CONTEXT_AUTO_MIN_TOKENS, 8000),
  }
}

/** Chats whose model Studio's own agents call (Hermes, Ekko), not a coding agent's own. */
const modelChat = (chat: ContextChat) => chat.source !== 'coding_agent' && (!chat.agent || chat.agent === 'hermes' || chat.agent === 'ekko-agent')

/** The name a chat's automatic save goes under. */
export const autoName = (chatId: string) => `auto-${chatId.replace(/[^A-Za-z0-9._-]+/g, '_')}`.slice(0, 64)
const WARM_TIMEOUT_MS = 90_000

export interface SavedContextRow {
  name: string
  model: string
  tokens: number
  bytes?: number
  saved_at: string
  first?: string
  chat?: string
  fits?: boolean
  reason?: string
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const MATCH_MAX = 2000

function fail(message: string, status: number): never {
  throw Object.assign(new Error(message), { status })
}

/** Argos's own address: ARGOS_URL is its OpenAI API (…/v1), the ctx API sits beside it. */
export function argosApi(env: NodeJS.ProcessEnv = process.env): { url: string; apiKey: string } | null {
  let url = String(env.STUDIO_CONTEXT_ARGOS_URL || env.ARGOS_URL || '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\/[^\s]+$/i.test(url)) return null
  url = url.replace(/\/v1$/i, '')
  return { url, apiKey: String(env.ARGOS_API_KEY || '').trim() }
}

const megabytes = (bytes?: number) => bytes ? `${Math.max(1, Math.round(bytes / 1048576))} MB` : ''
const thousands = (n: number) => n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n)

export class SavedContexts {
  private readonly timers = new Map<string, any>()
  private readonly warming = new Map<string, Promise<unknown>>()

  constructor(private readonly deps: SavedContextDeps = {}) {}

  private env() { return this.deps.env ?? process.env }

  private async argos(method: string, path: string, body?: unknown): Promise<any> {
    const api = argosApi(this.env())
    if (!api) fail('Saved contexts need Argos: set ARGOS_URL on the Studio host (e.g. http://argos:8080/v1).', 503)
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (api.apiKey) headers.Authorization = `Bearer ${api.apiKey}`
    let response: Response
    try {
      response = await (this.deps.fetch ?? fetch)(`${api.url}${path}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        // a long context is hundreds of MB to write or read
        signal: AbortSignal.timeout(4 * 60_000),
      })
    } catch {
      fail(`Argos isn't answering at ${api.url}. Check that it is running and ARGOS_URL is right.`, 502)
    }
    const data = await response.json().catch(() => null) as any
    if (response.status === 404 && !data) fail('This Argos has no saved contexts yet. Update Argos.', 501)
    if (!response.ok || data?.ok === false) fail(String(data?.error || `Argos answered ${response.status}`), response.status >= 400 ? response.status : 502)
    return data
  }

  private chat(id: unknown, caller: ContextCaller | null): ContextChat {
    const sid = String(id ?? '').trim()
    if (!sid) fail('Name the chat', 400)
    const row = (this.deps.getChat ?? (value => getSession(value) as ContextChat | null))(sid)
    if (!row) fail(`No chat ${sid}`, 404)
    if (caller?.role !== 'super_admin') {
      const me = String(caller?.id ?? '')
      const owner = String(row.studio_user_id ?? row.user_id ?? '')
      if (!me || (owner && owner !== me)) fail('That chat is not yours', 403)
    }
    return row
  }

  private name(value: unknown): string {
    const name = String(value ?? '').trim()
    if (!NAME.test(name)) fail('A context name is 1-64 letters, digits, dots, dashes or underscores, e.g. projectX', 400)
    return name
  }

  async list(): Promise<{ contexts: SavedContextRow[]; kept: boolean }> {
    const data = await this.argos('GET', '/api/ctx')
    return { contexts: Array.isArray(data?.contexts) ? data.contexts : [], kept: data?.kept !== false }
  }

  /** Saves the cache of the chat `sessionId` as `name`. */
  async save(input: { sessionId: unknown; name: unknown; model?: unknown }, caller: ContextCaller | null) {
    const name = this.name(input.name)
    const chat = this.chat(input.sessionId, caller)
    const first = (this.deps.firstUserMessage ?? (id => getFirstSessionMessageByRole(id, 'user')?.content || ''))(chat.id)
    const match = String(first || '').trim().slice(0, MATCH_MAX)
    if (!match) fail('This chat has no message yet, so there is nothing to save.', 400)
    const model = String(input.model ?? '').trim()
    return this.argos('POST', '/api/ctx/save', { name, match, chat: chat.id, ...(model ? { model } : {}) })
  }

  private firstOf(id: string): string {
    return String((this.deps.firstUserMessage ?? (value => getFirstSessionMessageByRole(value, 'user')?.content || ''))(id) || '').trim().slice(0, MATCH_MAX)
  }

  private row(id: string): ContextChat | null {
    return (this.deps.getChat ?? (value => getSession(value) as ContextChat | null))(id)
  }

  /**
   * A chat's turn ended (run.completed): save its context once it has been
   * quiet for a while, so reopening it later is fast. A new turn first
   * cancels the wait. Short or unchanged chats are skipped by Argos.
   */
  observeEvent(sessionId: string, event: string) {
    const auto = autoSettings(this.env())
    if (!auto.on || !sessionId) return
    if (event === 'run.started') {
      this.cancelAutoSave(sessionId)
      return
    }
    if (event !== 'run.completed') return
    this.cancelAutoSave(sessionId)
    const timer = (this.deps.setTimer ?? setTimeout)(() => {
      this.timers.delete(sessionId)
      void this.autoSave(sessionId).catch(() => { /* best effort: a failed save only means a slower reopen */ })
    }, auto.idleMs) as any
    timer?.unref?.()
    this.timers.set(sessionId, timer)
  }

  private cancelAutoSave(sessionId: string) {
    const timer = this.timers.get(sessionId)
    if (timer !== undefined) (this.deps.clearTimer ?? clearTimeout)(timer)
    this.timers.delete(sessionId)
  }

  async autoSave(sessionId: string): Promise<any> {
    const auto = autoSettings(this.env())
    const chat = this.row(sessionId)
    if (!auto.on || !chat || !modelChat(chat)) return null
    const match = this.firstOf(chat.id)
    if (!match) return null
    return this.argos('POST', '/api/ctx/save', { name: autoName(chat.id), match, chat: chat.id, min_tokens: auto.minTokens })
  }

  /**
   * Before a chat's turn, and when it is opened: load its saved context back
   * when no slot holds it any more (its own automatic or named save, else the
   * chat it was branched from). Quick when nothing is needed; never throws.
   */
  warm(sessionId: string): Promise<unknown> {
    const running = this.warming.get(sessionId)
    if (running) return running
    const work = this.warmNow(sessionId).catch(error => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    const capped = Promise.race([work, new Promise(resolve => setTimeout(() => resolve({ ok: false, error: 'timed out' }), WARM_TIMEOUT_MS).unref?.())])
      .finally(() => this.warming.delete(sessionId))
    this.warming.set(sessionId, capped)
    return capped
  }

  private async warmNow(sessionId: string): Promise<unknown> {
    if (!autoSettings(this.env()).on) return { ok: true, skipped: 'off' }
    const chat = this.row(sessionId)
    if (!chat || !modelChat(chat)) return { ok: true, skipped: 'not a model chat' }
    const match = this.firstOf(chat.id)
    if (!match) return { ok: true, skipped: 'empty chat' }
    const { contexts } = await this.list()
    const pick = pickContext(contexts, chat.id, id => this.row(id)?.parent_session_id || null)
    if (!pick) return { ok: true, skipped: 'nothing saved' }
    return this.argos('POST', '/api/ctx/restore', { name: pick.name, if_needed: true, match })
  }

  async restore(input: { name: unknown }) {
    return this.argos('POST', '/api/ctx/restore', { name: this.name(input.name) })
  }

  async remove(input: { name: unknown }) {
    return this.argos('DELETE', `/api/ctx/${encodeURIComponent(this.name(input.name))}`)
  }

  /**
   * `/ctx` alone: this chat's save is loaded back when it has one (skipped
   * while a slot still holds it); a chat with none gets one now.
   */
  private async sync(sessionId: string, caller: ContextCaller | null): Promise<{ ok: boolean; message: string }> {
    const chat = this.chat(sessionId, caller)
    const match = this.firstOf(chat.id)
    if (!match) return { ok: false, message: 'This chat has no message yet, so there is nothing to save or load.' }
    const { contexts } = await this.list()
    const own = pickContext(contexts, chat.id, () => null)
    if (own) {
      const data = await this.argos('POST', '/api/ctx/restore', { name: own.name, if_needed: true, match })
      if (data?.skipped) return { ok: true, message: `This chat's context (${own.name}) is already loaded, so it carries on as is.` }
      if (data?.queued) return { ok: true, message: `${own.model} isn't loaded, so ${own.name} loads as it starts, before this chat's next message.` }
      return { ok: true, message: `Loaded this chat's context (${own.name}, ${thousands(Number(data?.tokens) || 0)} tokens) back into ${own.model}.` }
    }
    const name = autoName(chat.id)
    const data = await this.argos('POST', '/api/ctx/save', { name, match, chat: chat.id })
    return { ok: true, message: `Saved this chat's context as ${name}: ${thousands(Number(data?.context?.tokens) || 0)} tokens of ${data?.context?.model}. /ctx in this chat loads it back.` }
  }

  /** The chat a saved context came from, for /ctx new NAME. */
  async sourceChat(name: unknown): Promise<string> {
    const wanted = this.name(name)
    const { contexts } = await this.list()
    const row = contexts.find(item => item.name === wanted)
    if (!row) fail(`No saved context named ${wanted}. /ctx list shows them.`, 404)
    if (!row.chat) fail(`${wanted} was not saved from a Studio chat, so there are no messages to copy. Use /ctx restore ${wanted} in the chat it came from.`, 409)
    if (!this.row(row.chat)) fail(`The chat ${wanted} was saved from is gone.`, 404)
    return row.chat
  }

  /** One action, for the agents' tool and the HTTP route. */
  async run(action: string, input: Record<string, any>, caller: ContextCaller | null): Promise<any> {
    switch (action) {
      case 'list': return this.list()
      case 'save': return this.save({ sessionId: input.sessionId, name: input.name, model: input.model }, caller)
      case 'restore': return this.restore({ name: input.name })
      case 'warm': {
        this.chat(input.sessionId, caller)
        return this.warm(String(input.sessionId))
      }
      case 'delete': return this.remove({ name: input.name })
      default: fail(`Unknown action ${action}: use ${CONTEXT_ACTIONS.join(', ')}`, 400)
    }
  }

  /**
   * `/ctx` in a chat:
   *   /ctx  or  /ctx list         what is saved
   *   /ctx save NAME              save this chat's context
   *   /ctx restore NAME           load it back
   *   /ctx delete NAME            forget the name
   */
  async command(sessionId: string, args: string, caller: ContextCaller | null): Promise<{ ok: boolean; message: string }> {
    const [verb = '', name = ''] = args.trim().split(/\s+/).filter(Boolean)
    const action = ({ ls: 'list', load: 'restore', rm: 'delete', forget: 'delete' } as Record<string, string>)[verb.toLowerCase()] || verb.toLowerCase()
    try {
      if (!action) return await this.sync(sessionId, caller)
      if (action === 'help' || !(CONTEXT_ACTIONS as readonly string[]).includes(action)) return { ok: action === 'help', message: COMMAND_HELP }
      if (action !== 'list' && !name) return { ok: false, message: `Name it: /ctx ${action} projectX` }
      if (action === 'list') {
        const { contexts, kept } = await this.list()
        if (!contexts.length) return { ok: true, message: 'No saved contexts. /ctx save NAME saves this chat\'s.' }
        const from = (row: SavedContextRow) => {
          const chat = row.chat ? this.row(row.chat) : null
          return chat ? ` [${String(chat.title || '').trim() || chat.id}]` : ''
        }
        const lines = contexts.map(row => `- ${row.name}${row.name.startsWith('auto-') ? ' (saved by itself)' : ''}${from(row)}: ${row.model}, ${thousands(row.tokens)} tokens${row.bytes ? `, ${megabytes(row.bytes)}` : ''}, ${String(row.saved_at).slice(0, 16).replace('T', ' ')}${row.fits === false ? ` (won't load: ${row.reason})` : row.reason ? ` (${row.reason})` : ''}`)
        return { ok: true, message: ['Saved contexts:', ...lines, ...(kept ? [] : ['Argos keeps this list in memory only: set savedContextsFile to keep it across restarts.'])].join('\n') }
      }
      if (action === 'save') {
        const data = await this.save({ sessionId, name }, caller)
        return { ok: true, message: `Saved this chat's context as ${name}: ${thousands(Number(data?.context?.tokens) || 0)} tokens of ${data?.context?.model}. /ctx restore ${name} loads it back.` }
      }
      if (action === 'restore') {
        const data = await this.restore({ name })
        if (data?.queued) return { ok: true, message: `${data?.context?.model} isn't loaded, so ${name} loads as it starts, before this chat's next message.` }
        return { ok: true, message: `Loaded ${name} back into ${data?.context?.model} (${thousands(Number(data?.tokens) || 0)} tokens). This chat's next message carries on from there.` }
      }
      const data = await this.remove({ name })
      return { ok: true, message: `Forgot ${name}.${data?.note ? ` ${data.note}` : ''}` }
    } catch (error) {
      return { ok: false, message: `Context ${action} failed: ${error instanceof Error ? error.message : String(error)}` }
    }
  }
}

/**
 * The saved context to load for a chat: its own (automatic or named, newest
 * first), else the chat it was branched from, up to three steps back. Only
 * ones that still fit their model.
 */
export function pickContext(contexts: SavedContextRow[], chatId: string, parentOf: (id: string) => string | null): SavedContextRow | null {
  const usable = contexts.filter(row => row.fits !== false)
  const newest = (rows: SavedContextRow[]) => rows.sort((a, b) => String(b.saved_at).localeCompare(String(a.saved_at)))[0] || null
  let id: string | null = chatId
  for (let step = 0; id && step < 4; step++) {
    const own = newest(usable.filter(row => row.name === autoName(id!) || row.chat === id))
    if (own) return own
    id = parentOf(id)
  }
  return null
}

const COMMAND_HELP = [
  '/ctx alone loads this chat\'s save, or saves it when it has none.',
  'Usage: /ctx list | /ctx save NAME | /ctx restore NAME | /ctx new [NAME] | /ctx delete NAME',
  'Save keeps this chat\'s prompt cache in Argos under NAME; restore loads it back so the next message does not read the whole chat again.',
  '/ctx new NAME starts a new chat with the messages of the chat NAME was saved from, and its context loaded; /ctx new alone does it for this chat.',
  'Long chats are also saved by themselves when they go quiet, and loaded back when you come back to them.',
].join('\n')

let shared: SavedContexts | null = null
export function savedContexts(): SavedContexts {
  if (!shared) shared = new SavedContexts()
  return shared
}
