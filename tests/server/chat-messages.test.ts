import { describe, expect, it } from 'vitest'
import { ChatMessenger, MAX_HOPS, PAIR_SENDS_PER_HOUR, type ChatRow, type ChatMessengerDeps } from '../../packages/server/src/modules/studio/services/chat-messages/service'

const me = { id: 7, role: 'user' }

/** Fake chats: each turn's answer comes from `answer`, and every run is recorded. */
function setup(answer: (sessionId: string, input: string, messenger: ChatMessenger) => Promise<string> | string = (id) => `answer from ${id}`) {
  const rows: Record<string, ChatRow> = {
    a: { id: 'a', title: 'Argos fixes', profile: 'default', studio_user_id: '7' },
    b: { id: 'b', title: 'Docs', profile: 'writer', studio_user_id: '7' },
    c: { id: 'c', title: 'Third', profile: 'default', studio_user_id: '7' },
    d: { id: 'd', title: 'D', profile: 'default', studio_user_id: '7' },
    e: { id: 'e', title: 'E', profile: 'default', studio_user_id: '7' },
    f: { id: 'f', title: 'F', profile: 'default', studio_user_id: '7' },
    x: { id: 'x', title: 'Someone else', profile: 'default', studio_user_id: '9' },
  }
  const runs: Array<{ sessionId: string; profile: string; input: string; display: string }> = []
  const busy = new Set<string>()
  let clock = 1_000_000
  const deps: ChatMessengerDeps = {
    getSession: id => rows[id] ?? null,
    list: () => Object.values(rows),
    busy: id => busy.has(id),
    now: () => clock,
    sleep: async () => { await new Promise(resolve => setTimeout(resolve, 1)) },
    run: async input => {
      runs.push(input)
      return { ok: true, output: await answer(input.sessionId, input.input, messenger) }
    },
  }
  // Chat t is a project thread whose agent runs in a herdr pane.
  const panes: Array<{ ref: { project: string; thread: string }; text: string }> = []
  rows.t = { id: 't', title: 'Fix login', profile: 'default', studio_user_id: '7' }
  deps.herdrThread = async id => id === 't' ? { project: 'p1', thread: 'th1', title: 'Fix login' } : null
  deps.messageHerdrThread = async (ref, text) => { panes.push({ ref, text }) }
  const messenger = new ChatMessenger(deps)
  return { messenger, runs, busy, rows, panes, tick: (ms: number) => { clock += ms } }
}

describe('chat messages', () => {
  it('TestChats_askRunsTheOtherChatAndReturnsItsAnswer', async () => {
    const { messenger, runs } = setup()
    const out = await messenger.ask({ from: 'a', to: 'b', text: 'Which port?' }, me)
    expect(out).toEqual({ chat: 'b', title: 'Docs', ok: true, reply: 'answer from b' })
    expect(runs).toHaveLength(1)
    expect(runs[0].sessionId).toBe('b')
    expect(runs[0].profile).toBe('writer')
    expect(runs[0].input).toContain('<studio_chat_message from_chat="Argos fixes" from_id="a" hop="1">')
    expect(runs[0].input).toContain('not from your person')
    expect(runs[0].display).toBe('💬 From “Argos fixes”: Which port?')
  })

  it('TestChats_anOutsideClientCanAskItsOwnChatsOnly', async () => {
    const { messenger, runs, panes } = setup()
    const out = await messenger.ask({ from: 'client:studio-cli@codebox"><x', to: 'b', text: 'Which port?' }, me)
    expect(out).toEqual({ chat: 'b', title: 'Docs', ok: true, reply: 'answer from b' })
    // The name is cleaned before it goes into the message, and the chat is told who is asking.
    expect(runs[0].input).toContain('from_chat="studio-cli@codeboxx (outside Studio)" from_id="client:studio-cli@codeboxx"')
    expect(runs[0].input).toContain('an agent outside Studio')
    expect(runs[0].input).not.toContain('"><x')
    // Someone else's chat is refused; with no caller at all, every chat is.
    await expect(messenger.ask({ from: 'client:cli', to: 'x', text: 'hi' }, me)).rejects.toMatchObject({ status: 403 })
    await expect(messenger.ask({ from: 'client:cli', to: 'b', text: 'hi' }, null)).rejects.toMatchObject({ status: 403 })
    // No chat for an answer to come back to: send is refused, and so is a terminal thread.
    await expect(messenger.send({ from: 'client:cli', to: 'b', text: 'hi' }, me)).rejects.toMatchObject({ status: 400 })
    await expect(messenger.ask({ from: 'client:cli', to: 't', text: 'hi' }, me)).rejects.toMatchObject({ status: 409 })
    expect(panes).toHaveLength(0)
    expect(runs).toHaveLength(1)
    // The hourly limit per pair covers outside senders too.
    for (let i = 1; i < PAIR_SENDS_PER_HOUR; i++) await messenger.ask({ from: 'client:studio-cli@codeboxx', to: 'b', text: 'again' }, me)
    await expect(messenger.ask({ from: 'client:studio-cli@codeboxx', to: 'b', text: 'again' }, me)).rejects.toMatchObject({ status: 429 })
  })

  it('TestChats_sendDeliversTheAnswerBackAsATurn', async () => {
    const { messenger, runs } = setup()
    expect(await messenger.send({ from: 'a', to: 'b', text: 'Write the docs' }, me)).toEqual({ chat: 'b', title: 'Docs', queued: true })
    await messenger.idle()
    expect(runs.map(run => run.sessionId)).toEqual(['b', 'a'])
    expect(runs[1].input).toContain('<studio_chat_reply from_chat="Docs" from_id="b">')
    expect(runs[1].input).toContain('answer from b')
    expect(runs[1].input).toContain('<studio_chat_sent to_chat="Docs">\nWrite the docs\n</studio_chat_sent>')
    expect(runs[1].display).toBe('↩ Reply from “Docs” to “Write the docs”: answer from b')
  })

  it('TestChats_busyChatGetsTheMessageAfterItsTurn', async () => {
    const { messenger, runs, busy } = setup()
    busy.add('b')
    const pending = messenger.ask({ from: 'a', to: 'b', text: 'hi' }, me)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(runs).toHaveLength(0)
    busy.delete('b')
    await expect(pending).resolves.toMatchObject({ ok: true })
    expect(runs).toHaveLength(1)
  })

  it('TestChats_refusesSelfOtherPeopleAndEmptyText', async () => {
    const { messenger } = setup()
    await expect(messenger.ask({ from: 'a', to: 'a', text: 'hi' }, me)).rejects.toMatchObject({ status: 400 })
    await expect(messenger.ask({ from: 'a', to: 'x', text: 'hi' }, me)).rejects.toMatchObject({ status: 403 })
    await expect(messenger.ask({ from: 'a', to: 'b', text: '  ' }, me)).rejects.toMatchObject({ status: 400 })
    await expect(messenger.ask({ from: 'a', to: 'nope', text: 'hi' }, me)).rejects.toMatchObject({ status: 404 })
    // A super admin may connect any chats.
    await expect(messenger.ask({ from: 'a', to: 'x', text: 'hi' }, { id: 1, role: 'super_admin' })).resolves.toMatchObject({ ok: true })
  })

  it('TestChats_listShowsOnlyThisPersonsOtherChats', () => {
    const { messenger } = setup()
    expect(messenger.list({ from: 'a' }, me).chats.map(chat => chat.id)).toEqual(['b', 'c', 'd', 'e', 'f', 't'])
    expect(messenger.list({ from: 'a' }, { id: 1, role: 'super_admin' }).chats.map(chat => chat.id)).toEqual(['b', 'c', 'd', 'e', 'f', 'x', 't'])
  })

  it('TestChats_listShowsFoldersAndNestingAndFiltersUnderAChat', () => {
    const { messenger, rows } = setup()
    const deps = (messenger as any).deps as ChatMessengerDeps
    deps.folders = () => [{ id: 1, name: 'Games', parent_id: null }, { id: 2, name: 'Japan', parent_id: 1 }]
    rows.a.category_id = 2
    rows.b.category_id = 2
    rows.b.nested_under = 'a'
    rows.c.category_id = 2
    rows.c.nested_under = 'a'
    rows.x.nested_under = 'a'
    const all = messenger.list({ from: 'f' }, me).chats
    expect(all.find(chat => chat.id === 'a')).toMatchObject({ folder: 'Games / Japan', nested: 2 })
    expect(all.find(chat => chat.id === 'b')).toMatchObject({ folder: 'Games / Japan', under: { id: 'a', title: 'Argos fixes' } })
    expect(all.find(chat => chat.id === 'd')?.folder).toBeUndefined()
    // "this" is the calling chat; someone else's chat under it is never listed.
    const under = messenger.list({ from: 'a', under: 'this' }, me)
    expect(under.under).toEqual({ id: 'a', title: 'Argos fixes' })
    expect(under.chats.map(chat => chat.id)).toEqual(['b', 'c'])
    expect(messenger.list({ from: 'f', folder: 'games' }, me).chats.map(chat => chat.id)).toEqual(['a', 'b', 'c'])
    expect(() => messenger.list({ from: 'a', under: 'x' }, me)).toThrow(/No chat x/)
  })

  it('TestChats_readShowsOtherChatsWithoutRunningThem', () => {
    const { messenger, rows, runs, busy } = setup()
    const deps = (messenger as any).deps as ChatMessengerDeps
    const long = 'y'.repeat(2500)
    deps.recent = (id, limit) => [
      { role: 'user', content: `question in ${id}`, timestamp: 1_700_000_000 },
      { role: 'assistant', content: id === 'b' ? long : `answer in ${id}`, display_content: null, timestamp: 1_700_000_100 },
    ].slice(-limit)
    deps.notes = id => id === 'b' ? [{ label: 'rules', value: 'British English' }] : []
    rows.b.nested_under = 'a'
    rows.c.nested_under = 'a'
    rows.x.nested_under = 'a'
    busy.add('c')
    const out = messenger.read({ from: 'a', under: 'this', last: 5 }, me)
    expect(runs).toHaveLength(0)
    expect(out.chats.map(chat => chat.chat)).toEqual(['b', 'c'])
    const b = out.chats[0] as any
    expect(b).toMatchObject({ title: 'Docs', busy: false, under: { id: 'a' }, notes: [{ label: 'rules', value: 'British English' }] })
    expect(b.messages[0]).toEqual({ role: 'user', text: 'question in b', at: '2023-11-14T22:13:20.000Z' })
    expect(b.messages[1].text.length).toBeLessThan(2100)
    expect(b.messages[1].text).toMatch(/…\(cut\)$/)
    expect((out.chats[1] as any).busy).toBe(true)
    // One chat by id; someone else's chat and this chat are never read.
    expect(messenger.read({ from: 'a', to: 'd', last: 1 }, me).chats[0]).toMatchObject({ chat: 'd', messages: [{ text: 'answer in d' }] })
    expect(messenger.read({ from: 'a', to: 'x' }, me).chats[0]).toEqual({ chat: 'x', error: 'No chat x' })
    expect(messenger.read({ from: 'a', to: ['a', 'b'] }, me).chats.map(chat => chat.chat)).toEqual(['b'])
    expect(() => messenger.read({ from: 'a' }, me)).toThrow(/Name the chats/)
  })

  it('TestChats_askManyAsksEveryChatUnderThisOneAtOnce', async () => {
    const { messenger, rows, runs } = setup()
    rows.b.nested_under = 'a'
    rows.c.nested_under = 'a'
    rows.x.nested_under = 'a'
    const out = await messenger.askMany({ from: 'a', under: 'this', text: 'Update your lane' }, me)
    expect(out.asked).toBe(2)
    expect(out.answered).toBe(2)
    expect(out.results.map(result => [result.chat, result.reply])).toEqual([['b', 'answer from b'], ['c', 'answer from c']])
    expect(runs.map(run => run.sessionId).sort()).toEqual(['b', 'c'])
    // One chat that can't be asked fails alone; someone else's chat is refused.
    const mixed = await messenger.askMany({ from: 'a', to: ['d', 'x'], text: 'Hi' }, me)
    expect(mixed.results.find(result => result.chat === 'x')?.error).toMatch(/same person/)
    expect(mixed.results.find(result => result.chat === 'd')?.ok).toBe(true)
    await expect(messenger.askMany({ from: 'a', text: 'Hi' }, me)).rejects.toThrow(/Name the chats/)
  })

  it('TestChats_sendManyQueuesEachAndAnswersComeBackAsTurns', async () => {
    const { messenger, runs } = setup()
    const out = await messenger.sendMany({ from: 'a', to: ['b', 'c', 'a'], text: 'Check your lane' }, me)
    expect(out.sent).toBe(2)
    await messenger.idle()
    expect(runs.filter(run => run.sessionId === 'a')).toHaveLength(2)
  })

  it('TestChats_chainsStopAtTheHopLimit', async () => {
    // Each chat asks the next one while answering: a → b → c → d → e → f.
    const order = ['a', 'b', 'c', 'd', 'e', 'f']
    const errors: string[] = []
    const { messenger, runs } = setup(async (id, _input, m) => {
      const next = order[order.indexOf(id) + 1]
      if (!next) return 'end'
      try { return (await m.ask({ from: id, to: next, text: 'pass it on' }, me)).reply } catch (error) { errors.push((error as Error).message); return 'stopped' }
    })
    await messenger.ask({ from: 'a', to: 'b', text: 'start' }, me)
    expect(runs.map(run => run.sessionId)).toEqual(['b', 'c', 'd', 'e'])
    expect(errors).toEqual([expect.stringContaining(`chains stop at ${MAX_HOPS}`)])
  })

  it('TestChats_aLoopOfAsksIsRefusedInsteadOfDeadlocking', async () => {
    // a asks b, b asks c, c asks a: a is still waiting on b, so c is refused.
    const order = ['a', 'b', 'c']
    const errors: string[] = []
    const { messenger } = setup(async (id, _input, m) => {
      const next = order[(order.indexOf(id) + 1) % order.length]
      try { return (await m.ask({ from: id, to: next, text: 'pass it on' }, me)).reply } catch (error) { errors.push((error as Error).message); return 'stopped' }
    })
    await expect(messenger.ask({ from: 'a', to: 'b', text: 'start' }, me)).resolves.toMatchObject({ ok: true, reply: 'stopped' })
    expect(errors).toEqual([expect.stringContaining('is waiting for your answer')])
  })

  it('TestChats_waitingChatCannotBeAskedBack', async () => {
    let refused = ''
    const { messenger } = setup(async (id, _input, m) => {
      if (id === 'b') { try { await m.ask({ from: 'b', to: 'a', text: 'and you?' }, me) } catch (error) { refused = (error as Error).message } }
      return 'done'
    })
    await messenger.ask({ from: 'a', to: 'b', text: 'hi' }, me)
    expect(refused).toContain('is waiting for your answer')
  })

  it('TestChats_eachPairIsRateLimited', async () => {
    const { messenger, tick } = setup()
    for (let i = 0; i < PAIR_SENDS_PER_HOUR; i++) await messenger.ask({ from: 'a', to: 'b', text: `m${i}` }, me)
    await expect(messenger.ask({ from: 'a', to: 'b', text: 'one more' }, me)).rejects.toMatchObject({ status: 429 })
    // Another pair is not limited, and the hour passes.
    await expect(messenger.ask({ from: 'a', to: 'c', text: 'hi' }, me)).resolves.toMatchObject({ ok: true })
    tick(61 * 60_000)
    await expect(messenger.ask({ from: 'a', to: 'b', text: 'later' }, me)).resolves.toMatchObject({ ok: true })
  })

  it('TestChats_projectThreadsInHerdrGetMessagesInTheirPane', async () => {
    const { messenger, runs, panes } = setup()
    // Asking a herdr thread can't wait for it: the message goes into its pane and it answers later.
    const out = await messenger.ask({ from: 'a', to: 't', text: 'Is the login test fixed?' }, me)
    expect(out).toMatchObject({ chat: 't', ok: true, queued: true })
    expect(runs).toHaveLength(0)
    expect(panes[0].ref).toMatchObject({ project: 'p1', thread: 'th1' })
    expect(panes[0].text).toContain('Is the login test fixed?')
    expect(panes[0].text).toContain('{"from": "t", "chat": "a"')
    expect(panes[0].text).toContain('"answer": true')
    // The thread answers (even if it forgets answer: true): that lands as a turn in chat a, and nothing goes back into the pane.
    await messenger.send({ from: 't', to: 'a', text: 'Yes, fixed and pushed.' }, me)
    await messenger.idle()
    expect(runs.map(run => run.sessionId)).toEqual(['a'])
    expect(runs[0].display).toBe('↩ Reply from “Fix login”: Yes, fixed and pushed.')
    expect(panes).toHaveLength(1)
    // A plain send from the thread does get a's answer back, into its pane.
    await messenger.send({ from: 't', to: 'a', text: 'Which branch?' }, me)
    await messenger.idle()
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(panes).toHaveLength(2)
    expect(panes[1].text).toContain('<studio_chat_reply from_chat="Argos fixes"')
  })
})
