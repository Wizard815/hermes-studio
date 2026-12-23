import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ArtifactAsk, asksForArtifact, JUST_ANSWER, MAKE_IT } from '../../packages/server/src/modules/studio/services/studio-artifacts/ask'
import { ClarificationRuns } from '../../packages/server/src/modules/studio/services/clarification-runs'

const seen = vi.hoisted(() => ({
  text: '', id: '1', existing: [] as unknown[],
  run: vi.fn(async (..._: unknown[]) => ({ id: 'a_1' })),
  card: vi.fn(async (..._: unknown[]): Promise<string | null> => 'Make it'),
}))
vi.mock('../../packages/server/src/modules/studio/services/studio-artifacts', async () => ({
  ...await vi.importActual<object>('../../packages/server/src/modules/studio/services/studio-artifacts/ask'),
  getArtifacts: () => ({ run: seen.run, list: () => seen.existing, type: () => ({ name: 'Document' }) }),
}))
vi.mock('../../packages/server/src/modules/studio/services/chat-notes/service', () => ({ chatNotes: () => ({ chat: (id: string) => ({ id, studio_user_id: 7 }) }) }))
vi.mock('../../packages/server/src/modules/studio/public/chat-run', () => ({ getChatRunServer: () => ({ askInChat: seen.card, chatForTurnContext: () => '' }) }))
vi.mock('../../packages/server/src/modules/studio/services/session-tasks', () => ({ lastPersonMessage: () => ({ id: seen.id, text: seen.text }) }))
import { tool } from '../../packages/server/src/modules/studio/controllers/artifacts'

describe('whether the person asked for an artifact', () => {
  it.each([
    'Make an artifact of the wall tablet guide', 'make it an artifact', 'Make this an artifact please', 'turn this into an artifact',
    'Can you build me a dashboard as an artifact?', 'Write a guide.\nArtifact please', 'use artifacts for this', 'Faites-en un artefact', 'Mach daraus ein Artefakt',
    'What is Plex? Then make an artifact about it.',
  ])('yes: %s', text => expect(asksForArtifact(text)).toBe(true))
  it.each([
    'Write a short guide for Madi on using the wall tablet', 'make slides about the truck', 'Don\'t make an artifact, just answer', 'don’t make an artifact',
    'no artifact, a .md file', 'a guide, not an artifact', 'what is an artifact?', 'how will it know to use an artifact here?', 'write a guide instead of an artifact',
    'the artifact looks good, now write me a poem', 'In that last artifact the title is wrong', '',
  ])('no, so they get the card: %s', text => expect(asksForArtifact(text)).toBe(false))
})

describe('the chats\' tool asks first', () => {
  const call = async (action: string, body: object = { type: 'document', title: 'Tablet guide' }, chat = 'c1') => {
    const ctx = { params: { action }, request: { body }, res: new EventEmitter(), state: { user: { id: 7, role: 'user' }, runBinding: { sessionId: chat } } } as any
    await tool(ctx)
    return ctx.body
  }
  let turn = 0
  beforeEach(() => { vi.clearAllMocks(); seen.id = `m${++turn}`; seen.text = 'Write a guide'; seen.existing = []; seen.card.mockResolvedValue(MAKE_IT) })

  it('asks once per message: at type, not again at create', async () => {
    await call('type')
    expect(await call('create')).toEqual({ id: 'a_1' })
    expect(seen.card).toHaveBeenCalledTimes(1)
    expect(seen.card).toHaveBeenCalledWith('c1', expect.stringContaining('Tablet guide'), [MAKE_IT, JUST_ANSWER], expect.any(AbortSignal))
    seen.id = `m${++turn}`
    await call('create')
    expect(seen.card).toHaveBeenCalledTimes(2)
  })
  it('No makes nothing, and a second try is refused without another card', async () => {
    seen.card.mockResolvedValue(JUST_ANSWER)
    for (const action of ['type', 'create', 'create']) expect(await call(action)).toMatchObject({ made: false, message: expect.stringContaining('plain answer') })
    expect(seen.run).not.toHaveBeenCalled()
    expect(seen.card).toHaveBeenCalledTimes(1)
  })
  it('two tries at once share one card', async () => {
    await Promise.all([call('create'), call('create')])
    expect(seen.card).toHaveBeenCalledTimes(1)
  })
  it('no answer, or no card to show, makes nothing', async () => {
    for (const answer of ['', null]) {
      seen.id = `m${++turn}`
      seen.card.mockResolvedValue(answer)
      expect(await call('create')).toMatchObject({ made: false, message: expect.stringContaining('make it an artifact') })
    }
    expect(seen.run).not.toHaveBeenCalled()
  })
  it('words typed on the card reach the model first, then it may go on', async () => {
    seen.card.mockResolvedValue('make it slides, and shorter')
    expect(await call('create')).toMatchObject({ made: false, message: expect.stringContaining('make it slides, and shorter') })
    expect(seen.run).not.toHaveBeenCalled()
    expect(await call('create')).toEqual({ id: 'a_1' })
    expect(seen.card).toHaveBeenCalledTimes(1)
  })
  it('a typed yes or no counts as the button', async () => {
    seen.card.mockResolvedValue('Yes')
    expect(await call('create')).toEqual({ id: 'a_1' })
    seen.id = `m${++turn}`
    seen.card.mockResolvedValue('no thanks')
    expect(await call('create')).toMatchObject({ made: false, message: expect.stringContaining('plain answer') })
  })
  it('an ask in the person\'s own words needs no card', async () => {
    seen.text = 'Make an artifact of it'
    await call('type'); await call('create')
    expect(seen.card).not.toHaveBeenCalled()
    expect(seen.run).toHaveBeenCalledTimes(2)
  })
  it('the model saying so does not count as the person asking', async () => {
    seen.card.mockResolvedValue(JUST_ANSWER)
    expect(await call('create', { type: 'document', title: 'Make an artifact', note: 'they asked for an artifact' })).toMatchObject({ made: false })
  })
  it('changing, reading and listing never ask, nor do the rules of a type once the chat has one', async () => {
    seen.existing = [{}]
    for (const action of ['types', 'update', 'get', 'list', 'type']) await call(action)
    expect(seen.card).not.toHaveBeenCalled()
    await call('create')
    expect(seen.card).toHaveBeenCalledTimes(1)
  })
  it('a card cut short by Stop is not remembered as an answer', async () => {
    const card = vi.fn(async (): Promise<string | null> => null)
    const ask = new ArtifactAsk({ message: () => ({ id: '1', text: 'a guide' }), card })
    expect((await ask.allowed('c', { type: 'Document' })).ok).toBe(false)
    card.mockResolvedValue(MAKE_IT)
    expect((await ask.allowed('c', { type: 'Document' })).ok).toBe(true)
  })
})

describe('Studio\'s own card in a live turn', () => {
  it('shows without a context id, takes only that chat\'s answer, and needs a running turn', async () => {
    const events: Array<[string, string, any]> = []
    const runs = new ClarificationRuns((chat, event, payload) => { events.push([chat, event, payload]) })
    const state = { isWorking: true, activeRunMarker: 'r1' }
    const answer = runs.ask('c1', 'default', () => state, { question: 'Make it?', choices: ['Yes', 'No'] })
    const { clarify_id } = events[0][2]
    expect(runs.respond('other', clarify_id, 'Yes').resolved).toBe(false)
    expect(runs.respond('c1', clarify_id, 'Yes').resolved).toBe(true)
    expect(await answer).toMatchObject({ response: 'Yes', reason: 'response' })
    await expect(runs.ask('c1', 'default', () => ({ isWorking: false }), { question: 'Make it?' })).rejects.toThrow('no active turn')
  })
})
