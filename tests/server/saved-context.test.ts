import { describe, expect, it } from 'vitest'
import { SavedContexts, argosApi } from '../../packages/server/src/modules/studio/services/saved-context/service'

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
  mine: { id: 'mine', studio_user_id: 'u1', model: 'coder' },
  theirs: { id: 'theirs', studio_user_id: 'u2' },
  empty: { id: 'empty', studio_user_id: 'u1' },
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
    expect(argos.calls).toEqual(['POST http://argos:8080/api/ctx/save {"name":"projectX","match":"Plan the projectX garage shelves"} auth'])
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
      if (method === 'GET') return { body: { ok: true, kept: false, contexts: [{ name: 'projectX', model: 'coder', tokens: 900, bytes: 52428800, saved_at: '2026-12-10T01:00:00Z', fits: true }] } }
      return { body: { ok: true, note: 'file stays' } }
    })
    const svc = make(argos.fetcher)
    const restore = await svc.command('mine', 'restore projectX', me)
    expect(restore).toEqual({ ok: false, message: 'Context restore failed: model coder isn\'t loaded. Send it a message first, then restore' })
    const list = await svc.command('mine', '', me)
    expect(list.message).toContain('- projectX: coder, 900 tokens, 50 MB, 2026-12-10 01:00')
    expect(list.message).toContain('savedContextsFile')
    expect((await svc.command('mine', 'delete projectX', me)).message).toBe('Forgot projectX. file stays')
    expect(argos.calls.at(-1)).toBe('DELETE http://argos:8080/api/ctx/projectX auth')
  })

  it('says what to set when Argos is not configured', async () => {
    const out = await make(fakeArgos(() => ({ body: {} })).fetcher, {}).command('mine', 'list', me)
    expect(out.message).toMatch(/set ARGOS_URL/)
  })
})
