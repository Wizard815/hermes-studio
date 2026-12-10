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
export interface ContextChat { id: string; user_id?: string | number | null; studio_user_id?: string | number | null; model?: string | null }

export interface SavedContextDeps {
  env?: NodeJS.ProcessEnv
  fetch?: typeof fetch
  getChat?: (id: string) => ContextChat | null
  /** The chat's first message from the person, as sent to the model. */
  firstUserMessage?: (id: string) => string
}

export interface SavedContextRow {
  name: string
  model: string
  tokens: number
  bytes?: number
  saved_at: string
  first?: string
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
    return this.argos('POST', '/api/ctx/save', { name, match, ...(model ? { model } : {}) })
  }

  async restore(input: { name: unknown }) {
    return this.argos('POST', '/api/ctx/restore', { name: this.name(input.name) })
  }

  async remove(input: { name: unknown }) {
    return this.argos('DELETE', `/api/ctx/${encodeURIComponent(this.name(input.name))}`)
  }

  /** One action, for the agents' tool and the HTTP route. */
  async run(action: string, input: Record<string, any>, caller: ContextCaller | null): Promise<any> {
    switch (action) {
      case 'list': return this.list()
      case 'save': return this.save({ sessionId: input.sessionId, name: input.name, model: input.model }, caller)
      case 'restore': return this.restore({ name: input.name })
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
    const [verb = 'list', name = ''] = args.trim().split(/\s+/).filter(Boolean)
    const action = ({ ls: 'list', load: 'restore', rm: 'delete', forget: 'delete' } as Record<string, string>)[verb.toLowerCase()] || verb.toLowerCase()
    try {
      if (action === 'help' || !(CONTEXT_ACTIONS as readonly string[]).includes(action)) return { ok: action === 'help', message: COMMAND_HELP }
      if (action !== 'list' && !name) return { ok: false, message: `Name it: /ctx ${action} projectX` }
      if (action === 'list') {
        const { contexts, kept } = await this.list()
        if (!contexts.length) return { ok: true, message: 'No saved contexts. /ctx save NAME saves this chat\'s.' }
        const lines = contexts.map(row => `- ${row.name}: ${row.model}, ${thousands(row.tokens)} tokens${row.bytes ? `, ${megabytes(row.bytes)}` : ''}, ${String(row.saved_at).slice(0, 16).replace('T', ' ')}${row.fits === false ? ` (won't load: ${row.reason})` : row.reason ? ` (${row.reason})` : ''}`)
        return { ok: true, message: ['Saved contexts:', ...lines, ...(kept ? [] : ['Argos keeps this list in memory only: set savedContextsFile to keep it across restarts.'])].join('\n') }
      }
      if (action === 'save') {
        const data = await this.save({ sessionId, name }, caller)
        return { ok: true, message: `Saved this chat's context as ${name}: ${thousands(Number(data?.context?.tokens) || 0)} tokens of ${data?.context?.model}. /ctx restore ${name} loads it back.` }
      }
      if (action === 'restore') {
        const data = await this.restore({ name })
        return { ok: true, message: `Loaded ${name} back into ${data?.context?.model} (${thousands(Number(data?.tokens) || 0)} tokens). This chat's next message carries on from there.` }
      }
      const data = await this.remove({ name })
      return { ok: true, message: `Forgot ${name}.${data?.note ? ` ${data.note}` : ''}` }
    } catch (error) {
      return { ok: false, message: `Context ${action} failed: ${error instanceof Error ? error.message : String(error)}` }
    }
  }
}

const COMMAND_HELP = [
  'Usage: /ctx [list] | /ctx save NAME | /ctx restore NAME | /ctx delete NAME',
  'Save keeps this chat\'s prompt cache in Argos under NAME; restore loads it back so the next message does not read the whole chat again.',
].join('\n')

let shared: SavedContexts | null = null
export function savedContexts(): SavedContexts {
  if (!shared) shared = new SavedContexts()
  return shared
}
