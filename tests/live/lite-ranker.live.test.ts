import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { askPicks, memoryDocText, rememberAsk, type ThreadMemory, sharesWords, checkMove, copPrecheck, wordScores, copWithModel, copWithRanker, decide, rankerCopRules, rankerMove, scoreDocs, isChatter, looksLikeTask, looksLikeWork, type CopMove, type LiteDoc, type LiteLast } from '../../packages/server/src/modules/studio/services/projects/lite'

// Replay of a real project's coordinator traffic (fixtures/lite-homelab-replay.json: 74 of the
// person's messages from the HomeLab-Projects project, with what its coordinator really did).
// Each router sees the threads that were open at the time and routes every message in order:
// Simple (words), the ranker cop (a ranker + code logic, no chat model) on several rankers, and
// Lite's small-model cop for comparison. Answers are cached, so a rerun costs nothing.
// LIVE_RANKER=1 NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=~/.ccr/ca-bundle.crt npx vitest run tests/live/lite-ranker.live.test.ts
// LIVE_RANKERS=qwen/qwen3-reranker-0.6b,... LIVE_COPS=google/gemma-3-4b-it LIVE_BUDGET=1 (dollars, whole run)
const OR = 'https://openrouter.ai/api/v1'
const RANKERS = (process.env.LIVE_RANKERS ?? 'qwen/qwen3-reranker-0.6b,qwen/qwen3-reranker-8b,nvidia/nemotron-3.5-rerank-8b,cohere/rerank-4-fast').split(',').filter(Boolean)
const COPS = (process.env.LIVE_COPS ?? 'google/gemma-3-4b-it').split(',').filter(Boolean)
const OUT = process.env.LIVE_OUT || '/tmp/lite-ranker'
const BUDGET = Number(process.env.LIVE_BUDGET || 1)
const CACHE = join(OUT, 'cache.json')

type Want = 'route' | 'new' | 'full' | 'status' | 'none'
interface Item { at: string; t: string; want: Want; thread?: string; alt: string[]; started?: string; note?: string }
interface Thread { id: string; title: string; created: string; resolved: string | null; text: string[] }
const fixture = JSON.parse(readFileSync(process.env.LIVE_FIXTURE || join(__dirname, 'fixtures/lite-homelab-replay.json'), 'utf8')) as { threads: Thread[]; items: Item[] }

let spent = 0
mkdirSync(OUT, { recursive: true })
const cache: Record<string, { status: number; body: any }> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {}
/** Cached fetch to OpenRouter that counts the money and stops at the budget. */
const fetcher = (async (url: string, init: RequestInit) => {
  const key = `${url} ${init.body}`
  let hit = cache[key]
  if (!hit) {
    if (spent >= BUDGET) throw new Error('budget')
    const res = await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: 'Bearer proxy-injected' }, signal: AbortSignal.timeout(Number(process.env.LIVE_RANKER_TIMEOUT_MS) || 30_000) })
    const body = await res.json().catch(() => ({}))
    spent += Number(body?.usage?.cost) || 0
    hit = { status: res.status, body }
    if (res.ok) { cache[key] = hit; writeFileSync(CACHE, JSON.stringify(cache)) }
  }
  return new Response(JSON.stringify(hit.body), { status: hit.status, headers: { 'content-type': 'application/json' } })
}) as unknown as typeof fetch

type Outcome = { kind: 'route'; id: string } | { kind: 'ask'; ids?: string[] } | { kind: Exclude<Want, 'route'> | 'idea' | 'chat' }

/** What the project's Lite would do with a move (service.ts: start needs work words, else nothing is sent). */
function outcome(move: CopMove): Outcome {
  switch (move.move) {
    case 'send': return { kind: 'route', id: move.id }
    case 'start': return { kind: 'new' }
    case 'ask': return { kind: 'ask', ids: move.ids }
    default: return { kind: move.move }
  }
}

/**
 * Full (the coordinator's own chat model) as a router: it sees the open threads, where the last
 * message went, and the message, and names one move. The real Full has tools and the whole chat;
 * this is the routing part only. `guesses`: Auto's word guesses when Simple was not sure.
 */
/** The chat so far for Full: the person's recent messages and where each went (reset per router). */
let history: string[] = []

/**
 * Code check on Full's sends (Lite's rules as a second opinion): Full's send stands when Lite's
 * word rules (with the check ranker) agree, when it continues the last thread, or when it shares
 * a word with the thread and Lite has no other send. Otherwise Full asks, naming both.
 */
async function gateFull(got: Outcome, text: string, docs: LiteDoc[], last: LiteLast | null, now: number): Promise<Outcome> {
  if (got.kind !== 'route') return got
  const check = { STUDIO_LITE_RANKER_CHECK_MODEL: process.env.LIVE_CHECK_MODEL || '', STUDIO_LITE_RANKER_CHECK_URL: process.env.LIVE_CHECK_URL || '', STUDIO_LITE_RANKER_TIMEOUT_MS: process.env.LIVE_RANKER_TIMEOUT_MS || '30000' }
  const lite = await checkMove(text, docs, rankerMove(text, docs, wordScores(text, docs), rankerCopRules({}), last, now), check, fetcher, last, now)
  if (lite.move === 'send' && lite.id === got.id) return got
  if (lite.move === 'send') return { kind: 'ask', ids: [got.id, lite.id] }
  if (process.env.LIVE_GATE === 'loose') {
    if (got.id === last?.id) return got
    if (sharesWords(text, docs.find(doc => doc.id === got.id))) return got
  } else if (lite.move === 'ask' && lite.ids?.includes(got.id)) {
    // Strict: Full only breaks Lite's ties (a pick Lite offered itself).
    return got
  }
  return { kind: 'ask', ids: [got.id, ...(lite.move === 'ask' ? lite.ids || [] : [])].filter((id, index, all) => all.indexOf(id) === index).slice(0, 3) }
}

async function fullRoute(model: string, text: string, docs: LiteDoc[], last: LiteLast | null, now: number, guesses: string[] = [], read = ''): Promise<Outcome> {
  const list = docs.map(doc => `${doc.id} · ${doc.title} · ${doc.text.replace(/\s+/g, ' ').slice(0, 160)}`).join('\n')
  const lastLine = last && docs.some(doc => doc.id === last.id) ? `Your last move: sent the person's previous message to ${last.id} (${docs.find(doc => doc.id === last.id)!.title}), ${Math.round((now - last.at) / 60000)} min ago.` : 'No message was sent to a thread recently.'
  const system = 'You are the coordinator of a project. Each piece of work runs in its own thread. For each message from the person you pick one move:\nSEND <thread id> — it adds to, answers, or steers that open thread\nNEW — new work that needs its own thread\nANSWER — a question or chat you answer yourself (no thread needed)\nSTATUS — the person asks how the work is going\n' + (process.env.LIVE_FULL_OLD ? '' : 'ASK <thread id> <thread id> — you can\'t tell where it goes: ask the person, naming the likely threads\nRoute carefully. A short message right after one you sent to a thread usually continues that thread. When a message could go to more than one thread, or you can\'t tell whether it is new work, ASK instead of guessing. A wrong send costs more than a question.\n') + 'Answer with the move only, one line.'
  const chat = history.length && process.env.LIVE_FULL_CHAT ? `The chat so far (newest last):\n${history.slice(-6).join('\n')}\n\n` : ''
  const user = `Open threads (id · title · brief):\n${list}\n\n${chat}${lastLine}${guesses.length ? `\nWord matching guessed: ${guesses.join(', ')} (not sure).` : ''}${read ? `\n${read}` : ''}\n\nThe person's message:\n${text.slice(0, 1500)}`
  // LIVE_PEEK: model (Full may answer PEEK <id> <id> and then sees those threads in full), force
  // (a send Lite's read disagrees with is shown the thread(s) in full before it stands), both.
  const peek = process.env.LIVE_PEEK || ''
  const sys = system + (peek === 'model' || peek === 'both' ? '\nPEEK <thread id> <thread id> — before you SEND or ASK when you are not sure, read up to 2 threads in full first; then you answer again.' : '')
  const messages: Array<{ role: string; content: string }> = [{ role: 'system', content: sys }, { role: 'user', content: user }]
  const ask = async () => {
    const res = await fetcher(`${OR}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, ...(process.env.LIVE_FULL_THINK ? { max_tokens: 2000, reasoning: { effort: process.env.LIVE_FULL_THINK } } : { max_tokens: 24, reasoning: { enabled: false } }), temperature: 0, messages }) })
    const body = await res.json() as any
    if (!res.ok) throw new Error(`${model}: ${res.status} ${JSON.stringify(body).slice(0, 200)}`)
    return String(body?.choices?.[0]?.message?.content || '').trim()
  }
  const full = (ids: string[]) => ids.map(id => docs.find(doc => doc.id === id)).filter(Boolean).map(doc => `${doc!.id} · ${doc!.title}\n${doc!.text.slice(0, 1800)}`).join('\n\n')
  const idsIn = (line: string) => docs.filter(doc => new RegExp(`\\b${doc.id}\\b`).test(line)).map(doc => doc.id).slice(0, 2)
  let said = await ask()
  const peeked = said.match(/PEEK\b(.*)/i)
  if (peeked && idsIn(peeked[1]).length) {
    messages.push({ role: 'assistant', content: said }, { role: 'user', content: `The threads in full:\n${full(idsIn(peeked[1]))}\n\nNow your final move (SEND, NEW, ANSWER, STATUS or ASK), one line.` })
    said = await ask()
  }
  if (peek === 'force' || peek === 'both') {
    const sent = said.match(/SEND\s+`?([\w-]+)/i)?.[1]
    const lite = rankerMove(text, docs, wordScores(text, docs), rankerCopRules({}), last, now)
    if (sent && docs.some(doc => doc.id === sent) && !(lite.move === 'send' && lite.id === sent) && sent !== last?.id) {
      const other = lite.move === 'send' ? [lite.id] : lite.move === 'ask' ? (lite.ids || []).filter(id => id !== sent).slice(0, 1) : []
      messages.push({ role: 'assistant', content: said }, { role: 'user', content: `Before that goes out, check it. The threads in full:\n${full([sent, ...other])}\n\nDoes the person's message really belong in ${sent}? Your final move (SEND, NEW, ANSWER, STATUS or ASK), one line.` })
      said = await ask()
    }
  }
  const asked = said.match(/ASK\b(.*)/i)
  if (asked) return { kind: 'ask', ids: docs.filter(doc => new RegExp(`\\b${doc.id}\\b`).test(asked[1])).map(doc => doc.id) }
  const send = said.match(/SEND\s+`?([\w-]+)/i)
  if (send && docs.some(doc => doc.id === send[1])) return { kind: 'route', id: send[1] }
  if (/\bNEW\b/i.test(said)) return { kind: 'new' }
  if (/\bSTATUS\b/i.test(said)) return { kind: 'status' }
  if (/\bANSWER\b/i.test(said)) return { kind: 'full' }
  return { kind: 'ask' }
}

/** For Full: what the word rules would do, one line (service.ts liteRead). */
function liteRead(text: string, docs: LiteDoc[], last: LiteLast | null, now: number): string {
  const move = rankerMove(text, docs, wordScores(text, docs), rankerCopRules({}), last, now)
  const name = (id: string) => `${id} (${docs.find(doc => doc.id === id)?.title || id})`
  const lead = "Lite's read of the person's last message (word rules, a guess, not an order):"
  if (move.move === 'send') return `${lead} it continues ${name(move.id)}.`
  if (move.move === 'start') return `${lead} new work that fits no open thread.`
  if (move.move === 'ask' && move.ids?.length) return `${lead} unclear; it could be ${move.ids.map(name).join(' or ')}. If you can't tell, ask.`
  if (move.move === 'full') return `${lead} a question for you, not for a thread.`
  if (move.move === 'status') return `${lead} a status question.`
  return ''
}

async function route(router: string, text: string, docs: LiteDoc[], last: LiteLast | null, now: number): Promise<Outcome> {
  // Full mode runs no checks in code: the model sees every message.
  if (router.startsWith('fullg:')) return gateFull(await fullRoute(router.slice(6), text, docs, last, now, [], liteRead(text, docs, last, now)), text, docs, last, now)
  if (router.startsWith('full:')) return fullRoute(router.slice(5), text, docs, last, now, [], process.env.LIVE_FULL_OLD ? '' : liteRead(text, docs, last, now))
  if (isChatter(text) && !copPrecheck(text)) return { kind: 'none' }
  const pre = copPrecheck(text, [])
  if (pre?.kind === 'suspect') return { kind: 'ask' }
  if (pre?.kind === 'vague') return { kind: 'ask', ids: askPicks(text, docs, wordScores(text, docs), last, last ? now - last.at : Infinity) }
  if (pre?.kind === 'status') return { kind: 'status' }
  if (pre?.kind === 'new') return { kind: 'new' }
  if (pre?.kind === 'idea') return { kind: 'idea' }
  if (router.startsWith('autog:') || router.startsWith('auto:') || router.startsWith('autof:')) {
    const gated = router.startsWith('autog:')
    const sureOnly = router.startsWith('autof:')
    const model = router.slice(router.indexOf(':') + 1)
    // Auto: the word rules first; a sure move is acted on. Ask or a question: Full (Argos idle) with their picks.
    // Lite first (word rules plus the check ranker when set); every move but ask and question is acted on.
    const check = { STUDIO_LITE_RANKER_CHECK_MODEL: process.env.LIVE_CHECK_MODEL || '', STUDIO_LITE_RANKER_CHECK_URL: process.env.LIVE_CHECK_URL || '', STUDIO_LITE_RANKER_TIMEOUT_MS: process.env.LIVE_RANKER_TIMEOUT_MS || '30000' }
    const first = await checkMove(text, docs, rankerMove(text, docs, wordScores(text, docs), rankerCopRules({}), last, now), check, fetcher, last, now)
    // autof: acts alone only on status, small talk and ideas, and on sends the words are sure of.
    const top = wordScores(text, docs)[0]
    const sure = first.move === 'send' && top?.id === first.id && top.score >= rankerCopRules({}).sure
    if (sureOnly ? (['status', 'none', 'idea', 'chat'].includes(first.move) || sure) : (first.move !== 'ask' && first.move !== 'full')) return outcome(first)
    const ids = first.move === 'ask' ? first.ids || [] : wordScores(text, docs).slice(0, 3).map(item => item.id)
    const guesses = ids.map(id => `${id} (${docs.find(doc => doc.id === id)?.title})`)
    const full = await fullRoute(model, text, docs, last, now, first.move === 'ask' ? guesses : [], liteRead(text, docs, last, now))
    return gated ? gateFull(full, text, docs, last, now) : full
  }
  // Simple: the same word rules as Lite, no ranker and no check.
  if (router === 'simple') return outcome(rankerMove(text, docs, wordScores(text, docs), rankerCopRules({}), last, now))
  if (router === 'simple-old') {
    const { choice } = await decide(text, docs, { words: true })
    if (choice.kind === 'one') return { kind: 'route', id: choice.id }
    if (choice.kind === 'unsure') return { kind: 'ask', ids: choice.ids }
    return looksLikeTask(text) ? { kind: 'new' } : { kind: 'ask' }
  }
  const split = router.indexOf(':')
  const kind = router.slice(0, split)
  const model = router.slice(split + 1)
  if (kind === 'logic') {
    // No ranker at all: word scores squashed to 0..1 (k = the model part), then the same rules.
    const k = Number(model) || 5
    const scores = scoreDocs(text, docs).map(item => ({ id: item.id, score: item.score / (item.score + k) })).sort((a, b) => b.score - a.score)
    const move = rankerMove(text, docs, scores, rankerCopRules({ STUDIO_LITE_RANKER_SURE: process.env.LIVE_SURE || '', STUDIO_LITE_RANKER_MIN: process.env.LIVE_MIN || '', STUDIO_LITE_RANKER_MARGIN: process.env.LIVE_MARGIN || '' }), last, now)
    // LIVE_CHECK_MODEL at LIVE_CHECK_URL: a real ranker as the error check on the words' sends.
    const check = { STUDIO_LITE_RANKER_CHECK_MODEL: process.env.LIVE_CHECK_MODEL || '', STUDIO_LITE_RANKER_CHECK_URL: process.env.LIVE_CHECK_URL || '', STUDIO_LITE_RANKER_TIMEOUT_MS: process.env.LIVE_RANKER_TIMEOUT_MS || '30000' }
    return outcome(await checkMove(text, docs, move, check, fetcher, last, now))
  }
  if (kind === 'ranker') {
    // "first+check": the second ranker is the error check (STUDIO_LITE_RANKER_CHECK_MODEL).
    const [first, check = ''] = model.split('+')
    const env = { STUDIO_LITE_RANKER_SURE: process.env.LIVE_SURE || '', STUDIO_LITE_RANKER_MIN: process.env.LIVE_MIN || '', STUDIO_LITE_RANKER_MARGIN: process.env.LIVE_MARGIN || '', STUDIO_LITE_RANKER_MODEL: first, STUDIO_LITE_RANKER_CHECK_MODEL: check, STUDIO_LITE_RANKER_CHECK_URL: process.env.LIVE_CHECK_URL || '', STUDIO_LITE_RANKER_URL: process.env.LIVE_RANKER_URL || OR, STUDIO_LITE_RANKER_SIGMOID: process.env.LIVE_SIGMOID || '', STUDIO_LITE_RANKER_TIMEOUT_MS: process.env.LIVE_RANKER_TIMEOUT_MS || '30000' }
    const move = await copWithRanker(text, docs, env, fetcher, last, now)
    if (!move) throw new Error(`${model}: no answer`)
    return outcome(move)
  }
  const env = { STUDIO_LITE_URL: OR, STUDIO_LITE_TIMEOUT_MS: '30000' }
  const move = await copWithModel(text, docs, model, env, fetcher, [])
  // Like the service: no usable answer falls back to the words.
  if (!move) return route('simple', text, docs, last, now)
  if (move.move === 'start' && !looksLikeWork(text)) return { kind: 'ask' }
  return outcome(move)
}

const right = (item: Item, got: Outcome) => item.want === 'route'
  ? got.kind === 'route' && got.id === item.thread
  : got.kind === item.want || (got.kind === 'route' && item.alt.includes(got.id))

describe.skipIf(!process.env.LIVE_RANKER)('Lite ranker cop on a real project replay', () => {
  it('routes the replay', async () => {
    const routers = [...(process.env.LIVE_SKIP_SIMPLE ? [] : ['simple', 'simple-old']), ...(process.env.LIVE_FULL || '').split(',').filter(Boolean).flatMap(model => (process.env.LIVE_FULL_KINDS || 'full,auto').split(',').map(kind => `${kind}:${model}`)), ...(process.env.LIVE_LOGIC || '').split(',').filter(Boolean).map(k => `logic:${k}`), ...RANKERS.map(model => `ranker:${model}`), ...COPS.map(model => `cop:${model}`)]
    const total = fixture.items.length
    const from = Number(process.env.LIVE_SCORE_FROM || 0)
    const scored = total - from
    const shorts = fixture.items.slice(from).filter(item => item.t.split(/\s+/).length <= 12).length
    const table: string[] = [`| Router | Right /${scored} | Asked, right pick offered | Other safe miss (asked or Full) | Wrong move | Wrong thread | Short asks right /${shorts} | Short wrong thread | Cost |`, '|---|---|---|---|---|---|---|---|---|']
    const log: string[] = []
    for (const router of routers) {
      const before = spent
      const sent = new Map<string, string[]>()
      let last: LiteLast | null = null
      // A thread a message started is open for the next message, even within the same minute.
      const opened = new Set<string>()
      // LIVE_MEMORY: each thread's memory of the asks sent to it (lite.ts rememberAsk).
      const memory = new Map<string, ThreadMemory>()
      history = []
      let good = 0
      let wrong = 0
      let safe = 0
      let tap = 0
      let shortGood = 0
      let shortWrong = 0
      try {
        for (const [index, item] of fixture.items.entries()) {
          const now = Date.parse(`${item.at}:00Z`)
          const docs: LiteDoc[] = fixture.threads
            .filter(thread => (Date.parse(`${thread.created}:00Z`) < now || opened.has(thread.id)) && (!thread.resolved || Date.parse(`${thread.resolved}:00Z`) > now))
            .map(thread => ({ id: thread.id, title: thread.title, text: process.env.LIVE_MEMORY ? memoryDocText(thread.text.join(' '), memory.get(thread.id)) : [...thread.text, ...(sent.get(thread.id) || []).slice(-2)].join(' ').slice(0, 1800) }))
          const got = await route(router, item.t, docs, last, now)
          const ok = right(item, got)
          // An ask that offers the right thread (or the new-thread option, always offered) is one tap away.
          const offered = got.kind === 'ask' && (item.want === 'new' || (item.want === 'route' && !!got.ids?.some(id => id === item.thread || item.alt.includes(id))))
          const short = item.t.split(/\s+/).length <= 12
          if (index >= from) {
            if (ok) good++
            else if (offered) tap++
            else if (got.kind === 'ask' || got.kind === 'full') safe++
            if (!ok && got.kind === 'route') wrong++
            if (short && ok) shortGood++
            if (short && !ok && got.kind === 'route') shortWrong++
          }
          if (item.started) opened.add(item.started)
          {
            const name = (id?: string) => docs.find(doc => doc.id === id)?.title || id || ''
            const went = got.kind === 'route' ? `sent to ${got.id} (${name(got.id)})` : got.kind === 'new' ? 'started a new thread' : got.kind === 'ask' ? 'asked which thread' : got.kind === 'full' ? 'answered in the chat' : got.kind
            history.push(`- person: ${item.t.replace(/\s+/g, ' ').slice(0, 160)} → you ${went}`)
          }
          const target = got.kind === 'route' ? got.id : got.kind === 'new' ? item.started || '' : ''
          if (target) {
            sent.set(target, [...(sent.get(target) || []), item.t])
            memory.set(target, rememberAsk(memory.get(target), item.t, now))
            last = { id: target, at: now }
          }
          const title = (id?: string) => fixture.threads.find(thread => thread.id === id)?.title || ''
          log.push(`${router}\t${ok ? 'OK ' : offered ? 'TAP' : 'BAD'}\twant ${item.want}${item.thread ? ` ${title(item.thread)}` : ''}\tgot ${got.kind}${got.kind === 'route' ? ` ${title(got.id)}` : ''}\t${item.t.slice(0, 90)}`)
        }
      } catch (error) {
        table.push(`| ${router} | stopped: ${error instanceof Error ? error.message : String(error)} | | | | |`)
        continue
      }
      table.push(`| ${router} | ${good} | ${tap} | ${safe} | ${scored - good - tap - safe} | ${wrong} | ${shortGood} | ${shortWrong} | $${(spent - before).toFixed(4)} |`)
    }
    writeFileSync(join(OUT, 'results.md'), `${table.join('\n')}\n\nTotal spent this run: $${spent.toFixed(4)}\n`)
    writeFileSync(join(OUT, 'log.tsv'), log.join('\n'))
    console.log(table.join('\n'), `\nspent $${spent.toFixed(4)}`)
    expect(spent).toBeLessThanOrEqual(BUDGET + 0.05)
  }, 1_800_000)
})
