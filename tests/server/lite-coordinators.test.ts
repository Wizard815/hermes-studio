import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// In-memory stand-ins for Studio's chat and folder tables.
const db = vi.hoisted(() => ({
  sessions: new Map<string, any>(),
  categories: [] as Array<{ id: number; name: string; parent_id: number | null }>,
  messages: new Map<string, Array<{ role: string; content: string }>>(),
}))

vi.mock('../../packages/server/src/modules/studio/public/sessions', () => ({
  createSession: (row: any) => { db.sessions.set(row.id, { ...row }); return row },
  getSession: (id: string) => db.sessions.get(id) || null,
  updateSession: (id: string, change: any) => { const row = db.sessions.get(id); if (row) Object.assign(row, change) },
  setSessionCategory: () => true,
  findSessionCategoryByName: (name: string) => db.categories.find(item => item.name.toLowerCase() === name.toLowerCase()) || null,
  createSessionCategory: (name: string) => { const row = { id: db.categories.length + 1, name, parent_id: null }; db.categories.push(row); return row },
  getSessionCategory: (id: number) => db.categories.find(item => item.id === id) || null,
  renameSessionCategory: () => null,
  getRecentSessionMessages: (id: string, limit: number) => (db.messages.get(id) || []).slice(-limit).map((row, index) => ({ id: index, session_id: id, ...row })),
}))

import { ProjectStore } from '../../packages/server/src/modules/studio/services/projects/store'
import { ProjectService, projectContextBlock, type ProjectRuntime } from '../../packages/server/src/modules/studio/services/projects/service'
import { autoWantsLite, parseLite, pick, rank, scoreDocs, words } from '../../packages/server/src/modules/studio/services/projects/lite'
import { readCoordination, requireBoards, saveCoordination, setCoordinationPath } from '../../packages/server/src/modules/studio/services/projects/coordination'

function fakeRuntime() {
  const launches: any[] = []
  const messages: any[] = []
  const panes = new Map<string, { status: any }>()
  const runtime: ProjectRuntime = {
    canRun: agent => ['claude-code', 'codex', 'hermes'].includes(agent),
    launch: async input => {
      launches.push(input)
      const paneId = `w${launches.length}:p1`
      panes.set(paneId, { status: 'working' })
      return { paneId }
    },
    sessionForPane: () => null,
    statusForPane: paneId => panes.get(paneId)?.status ?? null,
    message: async input => { messages.push(input) },
  }
  return { runtime, launches, messages, panes }
}

let dir = ''
let store: ProjectStore
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'studio-lite-'))
  store = new ProjectStore(join(dir, 'projects.json'))
  setCoordinationPath(join(dir, 'coordination.json'))
  db.sessions.clear(); db.categories.length = 0; db.messages.clear()
})
afterEach(async () => {
  setCoordinationPath(null)
  await rm(dir, { recursive: true, force: true })
})

/** A service with no ranker (env empty) and a fixed Argos status. */
function service(fake = fakeRuntime(), status: any = null, notes: Array<{ sessionId: string; text: string }> = [], runs: any[] = []) {
  return new ProjectService({
    store, runtime: () => fake.runtime, wakeDelayMs: 60_000, env: {}, argosStatus: async () => status,
    waker: () => ({ busy: () => false, run: async input => { runs.push(input) }, note: (sessionId, text) => { notes.push({ sessionId, text }) } }),
  })
}

describe('TestLite_words', () => {
  it('drops stop words and stems plurals', () => {
    expect(words('Fix the login tests, please')).toEqual(['fix', 'login', 'test'])
  })

  it('scores the thread that shares the rare words highest and picks only a clear winner', () => {
    const docs = [
      { id: 'a', title: 'Fix the login test', text: 'The login page test fails on Safari' },
      { id: 'b', title: 'Upgrade herdr', text: 'Bump herdr to the new release and check panes' },
    ]
    const scores = scoreDocs('the login test still fails', docs)
    expect(scores[0].id).toBe('a')
    expect(pick(scores)).toMatchObject({ kind: 'one', id: 'a' })
    expect(pick(scoreDocs('make coffee', docs))).toEqual({ kind: 'none' })
    expect(pick([{ id: 'a', score: 2 }, { id: 'b', score: 1.9 }])).toEqual({ kind: 'unsure', ids: ['a', 'b'] })
  })

  it('reads the plain commands', () => {
    expect(parseLite('/full')).toEqual({ kind: 'mode', mode: 'full' })
    expect(parseLite("What's going on?")).toEqual({ kind: 'status' })
    expect(parseLite('new: write the docs')).toEqual({ kind: 'new', text: 'write the docs' })
    expect(parseLite('@2 carry on')).toEqual({ kind: 'to', target: '2', text: 'carry on' })
    expect(parseLite('@"Fix login" carry on')).toEqual({ kind: 'to', target: 'Fix login', text: 'carry on' })
    expect(parseLite('resolve done')).toEqual({ kind: 'resolve_done' })
    expect(parseLite('the login test is red')).toEqual({ kind: 'route', text: 'the login test is red' })
  })

  it('uses a ranker in Argos when one is set, at low priority, and words when it fails', async () => {
    const docs = [{ id: 'a', title: 'A', text: '' }, { id: 'b', title: 'B', text: '' }]
    const calls: any[] = []
    const fetcher = (async (url: string, init: any) => {
      calls.push({ url, init })
      return new Response(JSON.stringify({ results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.1 }] }), { status: 200 })
    }) as unknown as typeof fetch
    const env = { ARGOS_URL: 'http://argos:8080/v1', STUDIO_LITE_RANKER_MODEL: 'rerank-small' }
    const ranked = await rank('anything', docs, env, fetcher)
    expect(ranked.by).toBe('ranker')
    expect(pick(ranked.scores, ranked.rule)).toMatchObject({ kind: 'one', id: 'b' })
    expect(calls[0].url).toBe('http://argos:8080/v1/rerank')
    expect(calls[0].init.headers['x-argos-priority']).toBe('low')
    const failing = (async () => { throw new Error('down') }) as unknown as typeof fetch
    expect((await rank('a', docs, env, failing)).by).toBe('words')
  })
})

describe('TestLite_auto', () => {
  it('is Lite while Argos is busy or the coordinator model is not loaded', () => {
    expect(autoWantsLite(null, 'chat')).toBe(false)
    expect(autoWantsLite({ models: [{ id: 'chat', state: 'ready' }], queue: [] }, 'chat')).toBe(false)
    expect(autoWantsLite({ models: [{ id: 'chat', state: 'ready' }], queue: [{ model: 'coder' }] }, 'chat')).toBe(true)
    expect(autoWantsLite({ models: [{ id: 'chat', state: 'ready' }], loading: [{ model: 'big' }] }, 'chat')).toBe(true)
    expect(autoWantsLite({ models: [{ id: 'other', state: 'ready' }] }, 'chat')).toBe(true)
    expect(autoWantsLite({ models: [] }, '')).toBe(false)
  })

  it('switches a project in auto mode by what Argos says', async () => {
    const lite = service(fakeRuntime(), { models: [], queue: [{ model: 'x' }] })
    const project = await lite.create({ name: 'Homelab', folder: '/srv/homelab', coordinatorMode: 'auto' })
    expect(project.coordinatorMode).toBe('auto')
    expect(await lite.effectiveMode(project)).toBe('lite')
    const full = service(fakeRuntime(), null)
    expect(await full.effectiveMode(project)).toBe('full')
  })
})

describe('TestLite_projectCoordinator', () => {
  it('leaves a Full coordinator alone but takes /lite and /full in its chat', async () => {
    const svc = service()
    const project = await svc.create({ name: 'Homelab', folder: '/srv/homelab' })
    expect(await svc.liteTurn(project.coordinatorSessionId, 'fix the login test')).toBeNull()
    expect(await svc.liteTurn(project.coordinatorSessionId, '/lite')).toContain('Lite coordinator')
    expect((await svc.get(project.id)).coordinatorMode).toBe('lite')
    expect(await svc.liteTurn(project.coordinatorSessionId, '/full')).toContain('Full coordinator')
    expect((await svc.get(project.id)).coordinatorMode).toBe('full')
    // A chat that is not a coordinator is never touched.
    expect(await svc.liteTurn('some-chat', '/lite')).toBeNull()
  })

  it('routes the person to the matching thread, or starts a new one, with no model', async () => {
    const fake = fakeRuntime()
    const runs: any[] = []
    const svc = service(fake, null, [], runs)
    const project = await svc.create({ name: 'Homelab', folder: '/srv/homelab', coordinatorMode: 'lite' })
    const login = await svc.startThread(project.id, { brief: 'Fix the login test on Safari' })
    await svc.startThread(project.id, { brief: 'Upgrade herdr to the new release' })

    expect(await svc.liteTurn(project.coordinatorSessionId, 'the safari login test is still red')).toContain('Sent to “Fix the login test on Safari”')
    expect(fake.messages.at(-1)).toMatchObject({ paneId: login.paneId, text: 'the safari login test is still red' })

    expect(await svc.liteTurn(project.coordinatorSessionId, 'write a backup script for appdata')).toContain('Started a new thread')
    expect(fake.launches).toHaveLength(3)
    expect(fake.launches[2].prompt).toContain('write a backup script for appdata')

    expect(await svc.liteTurn(project.coordinatorSessionId, '@1 carry on')).toContain('Sent to')
    expect(await svc.liteTurn(project.coordinatorSessionId, 'status')).toContain('1. Fix the login test on Safari')
    expect(runs).toHaveLength(0)

    // The Full coordinator sees what Lite did once it is back.
    const block = projectContextBlock(await svc.get(project.id), 'coordinator')
    expect(block).toContain('While the Lite coordinator')
    expect(block).toContain('Started thread')
  })

  it('never types into a thread that waits for the person', async () => {
    const fake = fakeRuntime()
    const svc = service(fake)
    const project = await svc.create({ name: 'Homelab', folder: '/srv/homelab', coordinatorMode: 'lite' })
    const thread = await svc.startThread(project.id, { brief: 'Fix the login test' })
    fake.panes.get(thread.paneId)!.status = 'blocked'
    expect(await svc.liteTurn(project.coordinatorSessionId, `@${thread.id} yes go`)).toContain('waiting for you')
    expect(fake.messages).toHaveLength(0)
  })

  it('turns wake-ups into a note instead of a model run', async () => {
    const fake = fakeRuntime()
    const notes: any[] = []
    const runs: any[] = []
    const svc = service(fake, null, notes, runs)
    const project = await svc.create({ name: 'Homelab', folder: '/srv/homelab', coordinatorMode: 'lite' })
    const one = await svc.startThread(project.id, { brief: 'Fix the login test' })
    const two = await svc.startThread(project.id, { brief: 'Upgrade herdr' })
    db.sessions.set('chat-1', { id: 'chat-1' })
    db.messages.set('chat-1', [{ role: 'user', content: 'brief' }, { role: 'assistant', content: 'Fixed it on the branch.' }])
    fake.panes.get(one.paneId)!.status = 'done'
    await svc.threadStatusChanged({ id: project.id, thread: one.id }, one.paneId, 'done', 'chat-1')
    await svc.messageCoordinator(project.id, two.id, `@${one.id} which branch did you use?`)
    expect(await svc.flushWake(project.id)).toBe(true)
    expect(runs).toHaveLength(0)
    expect(notes).toHaveLength(1)
    expect(notes[0].sessionId).toBe(project.coordinatorSessionId)
    expect(notes[0].text).toContain('“Fix the login test” is done: Fixed it on the branch.')
    expect(notes[0].text).toContain('“Upgrade herdr” → “Fix the login test”: passed on')
    expect(fake.messages.at(-1).text).toContain('which branch did you use?')
  })
})

describe('TestLite_overall', () => {
  it('routes to the project that fits and hands Full projects to their coordinator', async () => {
    const fake = fakeRuntime()
    const runs: any[] = []
    const svc = service(fake, null, [], runs)
    const games = await svc.create({ name: 'Games', folder: '/srv/games', instructions: 'Godot platformer and puzzle games', coordinatorMode: 'lite' })
    await svc.create({ name: 'Homelab', folder: '/srv/homelab', instructions: 'Unraid containers, backups and docker' })
    const { sessionId } = await svc.overallChat()
    expect((await svc.overallChat()).sessionId).toBe(sessionId)

    expect(await svc.liteTurn(sessionId, 'add a new puzzle level to the godot game')).toContain('Games → Started a new thread')
    expect(fake.launches.at(-1).workspace).toBe('/srv/games')

    expect(await svc.liteTurn(sessionId, 'the docker backups on unraid failed')).toContain("Passed to Homelab's coordinator (Full)")
    expect(await svc.liteTurn(sessionId, 'make coffee')).toContain('No project clearly fits')
    expect(await svc.liteTurn(sessionId, 'status')).toContain('- Games (lite)')
    expect(await svc.liteTurn(sessionId, '@Games status')).toContain('Games → Games:')
    expect(games.coordinatorSessionId).toBeTruthy()
  })

  it('can be switched off, and so can Boards', async () => {
    const svc = service()
    expect(readCoordination()).toMatchObject({ overall: true, boards: true })
    const { sessionId } = await svc.overallChat()
    saveCoordination({ overall: false, boards: false })
    expect(await svc.liteTurn(sessionId, 'status')).toBeNull()
    await expect(svc.overallChat()).rejects.toMatchObject({ status: 409 })
    expect(() => requireBoards()).toThrow(/Boards are switched off/)
    expect(() => saveCoordination({ boards: 'no' })).toThrow(/true or false/)
    saveCoordination({ boards: true })
    expect(() => requireBoards()).not.toThrow()
  })
})
