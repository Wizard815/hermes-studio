import { describe, expect, it } from 'vitest'
import { SavedContexts, argosApi, autoName, pickContext } from '../../packages/server/src/modules/studio/services/saved-context/service'

/** A fake Argos ctx API that records each call. */
function fakeArgos(reply: (method: string, path: string, body: any) => { status?: number; body: any }) {
  const calls: string[] = []
  const fetcher = (async (url: string, init: any) => {
    const path = new URL(url).pathname
    const body = init?.body ? JSON.parse(init.body) : undefined
    calls.push(`${init?.method} ${url}${body ? ` ${JSON.stringify(body)}` : ''}${init?.headers?.Authorization ? ' auth' : ''}`)
    const r = reply(init?.method, path, body)
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 })
  }) as unknown as typeof fetch
  return { calls, fetcher }
}

const chats: Record<string, any> = {
  mine: { id: 'mine', studio_user_id: 'u1', model: 'coder', title: 'Garage shelves' },
  theirs: { id: 'theirs', studio_user_id: 'u2' },
  empty: { id: 'empty', studio_user_id: 'u1' },
  branch: { id: 'branch', studio_user_id: 'u1', parent_session_id: 'mine' },
  coder: { id: 'coder', studio_user_id: 'u1', agent: 'claude', source: 'coding_agent' },
}
const make = (fetcher: typeof fetch, env: Record<string, string> = { ARGOS_URL: 'http://argos:8080/v1', ARGOS_API_KEY: 'k' }) => new SavedContexts({
  env, fetch: fetcher,
  getChat: id => chats[id] ?? null,
  firstUserMessage: id => (id === 'empty' ? '' : 'Plan the projectX garage shelves'),
})
const me = { id: 'u1', role: 'user' }

describe('saved contexts', () => {
  it('Argos\'s ctx API sits beside its /v1', () => {
    expect(argosApi({ ARGOS_URL: 'http://argos:8080/v1/' })?.url).toBe('http://argos:8080')
    expect(argosApi({})).toBeNull()
  })

  it('save sends the chat\'s first message so Argos can find its slot', async () => {
    const argos = fakeArgos(() => ({ body: { ok: true, context: { name: 'projectX', model: 'coder', tokens: 41234 }, slot: 1 } }))
    const out = await make(argos.fetcher).command('mine', ' save projectX', me)
    expect(out.ok).toBe(true)
    expect(out.message).toContain('41.2k tokens of coder')
    expect(argos.calls).toEqual(['POST http://argos:8080/api/ctx/save {"name":"projectX","match":"Plan the projectX garage shelves","chat":"mine"} auth'])
  })

  it('refuses another person\'s chat, bad names and empty chats before calling Argos', async () => {
    const argos = fakeArgos(() => ({ body: { ok: true } }))
    const svc = make(argos.fetcher)
    await expect(svc.save({ sessionId: 'theirs', name: 'x' }, me)).rejects.toMatchObject({ status: 403 })
    await expect(svc.save({ sessionId: 'mine', name: '../x' }, me)).rejects.toMatchObject({ status: 400 })
    await expect(svc.save({ sessionId: 'empty', name: 'x' }, me)).rejects.toMatchObject({ status: 400 })
    expect((await svc.command('mine', 'restore', me)).message).toMatch(/Name it/)
    expect(argos.calls).toEqual([])
  })

  it('restore, list and delete, with Argos\'s errors passed on in plain words', async () => {
    const argos = fakeArgos((method, path) => {
      if (path === '/api/ctx/restore') return { status: 409, body: { ok: false, error: 'model coder isn\'t loaded. Send it a message first, then restore' } }
      if (method === 'GET') return { body: { ok: true, kept: false, contexts: [{ name: 'projectX', model: 'coder', tokens: 900, bytes: 52428800, saved_at: '2026-12-10T01:00:00Z', fits: true, chat: 'mine' }] } }
      return { body: { ok: true, note: 'file stays' } }
    })
    const svc = make(argos.fetcher)
    const restore = await svc.command('mine', 'restore projectX', me)
    expect(restore).toEqual({ ok: false, message: 'Context restore failed: model coder isn\'t loaded. Send it a message first, then restore' })
    const list = await svc.command('mine', 'list', me)
    expect(list.message).toContain('- projectX [Garage shelves]: coder, 900 tokens, 50 MB, 2026-12-10 01:00')
    expect(list.message).toContain('savedContextsFile')
    expect((await svc.command('mine', 'delete projectX', me)).message).toBe('Forgot projectX. file stays')
    expect(argos.calls.at(-1)).toBe('DELETE http://argos:8080/api/ctx/projectX auth')
  })

  it('says what to set when Argos is not configured', async () => {
    const out = await make(fakeArgos(() => ({ body: {} })).fetcher, {}).command('mine', 'list', me)
    expect(out.message).toMatch(/set ARGOS_URL/)
  })

  it('a long chat that goes quiet is saved by itself, and a new turn cancels the wait', async () => {
    const argos = fakeArgos(() => ({ body: { ok: true, skipped: 'only 300 tokens' } }))
    const timers: Array<{ fn: () => void; cleared: boolean }> = []
    const svc = new SavedContexts({
      env: { ARGOS_URL: 'http://argos:8080/v1', STUDIO_CONTEXT_AUTO_IDLE_MIN: '5', STUDIO_CONTEXT_AUTO_MIN_TOKENS: '9000' },
      fetch: argos.fetcher, getChat: id => chats[id] ?? null, firstUserMessage: () => 'Plan the projectX garage shelves',
      setTimer: fn => { const t = { fn, cleared: false }; timers.push(t); return t },
      clearTimer: t => { t.cleared = true },
    })
    svc.observeEvent('mine', 'run.completed')
    svc.observeEvent('mine', 'run.started')
    expect(timers[0].cleared).toBe(true)
    svc.observeEvent('mine', 'run.completed')
    timers[1].fn()
    await new Promise(r => setTimeout(r, 0))
    expect(argos.calls).toEqual(['POST http://argos:8080/api/ctx/save {"name":"auto-mine","match":"Plan the projectX garage shelves","chat":"mine","min_tokens":9000}'])
    // coding agents run their own models: nothing to save
    svc.observeEvent('coder', 'run.completed')
    timers[2].fn()
    await new Promise(r => setTimeout(r, 0))
    expect(argos.calls).toHaveLength(1)
    // off switch
    const off = new SavedContexts({ env: { ARGOS_URL: 'http://argos:8080/v1', STUDIO_CONTEXT_AUTO: 'off' }, setTimer: fn => { timers.push({ fn, cleared: false }); return 0 } })
    off.observeEvent('mine', 'run.completed')
    expect(timers).toHaveLength(3)
  })

  it('opening or sending loads the chat\'s own save, else the one of the chat it was branched from', async () => {
    const rows = [
      { name: autoName('mine'), model: 'coder', tokens: 50000, saved_at: '2026-12-10T01:00:00Z', chat: 'mine', fits: true },
      { name: 'projectX', model: 'coder', tokens: 60000, saved_at: '2026-12-10T02:00:00Z', chat: 'mine', fits: true },
      { name: 'old', model: 'coder', tokens: 1, saved_at: '2026-12-10T03:00:00Z', chat: 'gone', fits: false },
    ]
    const parentOf = (id: string) => chats[id]?.parent_session_id ?? null
    expect(pickContext(rows, 'mine', parentOf)?.name).toBe('projectX')
    expect(pickContext(rows, 'branch', parentOf)?.name).toBe('projectX')
    expect(pickContext(rows, 'gone', parentOf)).toBeNull()

    const argos = fakeArgos((method) => method === 'GET' ? { body: { ok: true, contexts: rows } } : { body: { ok: true, skipped: 'a slot already holds this chat' } })
    const svc = make(argos.fetcher)
    const [a, b] = await Promise.all([svc.warm('branch'), svc.warm('branch')])
    expect(a).toEqual(b)
    expect(argos.calls).toEqual([
      'GET http://argos:8080/api/ctx auth',
      'POST http://argos:8080/api/ctx/restore {"name":"projectX","if_needed":true,"match":"Plan the projectX garage shelves"} auth',
    ])
    expect(await svc.warm('coder')).toMatchObject({ skipped: 'not a model chat' })
  })

  it('/ctx new NAME finds the chat the context came from', async () => {
    const argos = fakeArgos(() => ({ body: { ok: true, contexts: [{ name: 'projectX', model: 'coder', tokens: 1, saved_at: 'x', chat: 'mine' }, { name: 'api', model: 'coder', tokens: 1, saved_at: 'x' }] } }))
    const svc = make(argos.fetcher)
    expect(await svc.sourceChat('projectX')).toBe('mine')
    await expect(svc.sourceChat('api')).rejects.toThrow(/not saved from a Studio chat/)
    await expect(svc.sourceChat('nope')).rejects.toMatchObject({ status: 404 })
  })

  it('/ctx alone loads this chat\'s save, or makes one when there is none', async () => {
    let saved = false
    const argos = fakeArgos((method, path) => {
      if (method === 'GET') return { body: { ok: true, contexts: saved ? [{ name: autoName('mine'), model: 'coder', tokens: 100, saved_at: 'x', chat: 'mine', fits: true }] : [] } }
      if (path === '/api/ctx/save') { saved = true; return { body: { ok: true, context: { model: 'coder', tokens: 41234 } } } }
      return { body: { ok: true, tokens: 41234 } }
    })
    const svc = make(argos.fetcher)
    expect((await svc.command('mine', '', me)).message).toBe('Saved this chat\'s context as auto-mine: 41.2k tokens of coder. /ctx in this chat loads it back.')
    expect((await svc.command('mine', '  ', me)).message).toBe('Loaded this chat\'s context (auto-mine, 41.2k tokens) back into coder.')
    expect(argos.calls.at(-1)).toBe('POST http://argos:8080/api/ctx/restore {"name":"auto-mine","if_needed":true,"match":"Plan the projectX garage shelves"} auth')
    expect((await svc.command('theirs', '', me)).ok).toBe(false)
  })
})
