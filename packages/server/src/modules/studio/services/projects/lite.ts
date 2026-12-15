/**
 * Lite coordinators (docs/lite-coordinators.md): a coordinator that runs no
 * model. It reads what the person wrote, matches its words against the open
 * threads (or the projects, for the overall coordinator), and passes it on or
 * starts a thread. Everything here is plain word logic, cheap enough to stay
 * on all the time. An optional ranker model in Argos can do the matching
 * instead (rankWithArgos); when it fails, the word scores are used.
 */

export type CoordinatorMode = 'full' | 'lite' | 'auto'
export const COORDINATOR_MODES: CoordinatorMode[] = ['full', 'lite', 'auto']

export function coordinatorMode(value: unknown): CoordinatorMode {
  return value === 'lite' || value === 'auto' ? value : 'full'
}

/** Words that say nothing about which thread a message is for. */
const STOP = new Set(('a an and are as at be but by can could do does for from had has have he her his how i if in into is it its '
  + 'just me my no not of on or our please she so that the their them then there these they this to too up us was we were what '
  + 'when where which who why will with would you your yours also about again all any some more now get got make let lets need '
  + 'want like look see one two thing things work stuff ok okay hey hi thanks thank yes yeah').split(' '))

/** Lower-case words of 3+ letters, stop words out, with a light stem (plurals, -ing, -ed). */
export function words(text: string): string[] {
  const out: string[] = []
  for (const raw of String(text || '').toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOP.has(raw)) continue
    let word = raw
    if (word.length > 5 && word.endsWith('ing')) word = word.slice(0, -3)
    else if (word.length > 4 && word.endsWith('ed')) word = word.slice(0, -2)
    else if (word.length > 3 && word.endsWith('es') && !word.endsWith('ses')) word = word.slice(0, -2)
    else if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) word = word.slice(0, -1)
    out.push(word)
  }
  return out
}

export interface LiteDoc {
  id: string
  /** Counts twice: the name says most about what a thread or project is for. */
  title: string
  /** Brief, last message, instructions, task titles. */
  text: string
}

export interface LiteScore { id: string; score: number }

/**
 * BM25-style scores of each doc for the query: words the docs share count
 * little, a word only one doc has counts a lot. Sorted best first; docs with
 * no shared word are left out.
 */
export function scoreDocs(query: string, docs: LiteDoc[]): LiteScore[] {
  const q = [...new Set(words(query))]
  if (!q.length || !docs.length) return []
  const bags = docs.map(doc => {
    const list = [...words(doc.title), ...words(doc.title), ...words(doc.text)]
    const counts = new Map<string, number>()
    for (const word of list) counts.set(word, (counts.get(word) || 0) + 1)
    return { id: doc.id, counts, length: list.length || 1 }
  })
  const average = bags.reduce((sum, bag) => sum + bag.length, 0) / bags.length
  const n = bags.length
  const scores: LiteScore[] = []
  for (const bag of bags) {
    let score = 0
    for (const word of q) {
      const tf = bag.counts.get(word) || 0
      if (!tf) continue
      const df = bags.filter(other => other.counts.has(word)).length
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5))
      score += idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * bag.length / average))
    }
    if (score > 0) scores.push({ id: bag.id, score: Math.round(score * 1000) / 1000 })
  }
  return scores.sort((a, b) => b.score - a.score)
}

/** How sure a pick must be: a clear winner, or none. */
export interface PickRule { min: number; margin: number }
export const WORD_RULE: PickRule = { min: 0.6, margin: 1.5 }

export type Pick =
  | { kind: 'one'; id: string; score: number }
  | { kind: 'unsure'; ids: string[] }
  | { kind: 'none' }

/**
 * The best doc when it is clearly best: its score is at least `min` and
 * `margin` times the runner-up's. Two close ones are unsure; nothing above
 * `min` is none.
 */
export function pick(scores: LiteScore[], rule: PickRule = WORD_RULE): Pick {
  const [best, second] = scores
  if (!best || best.score < rule.min) return { kind: 'none' }
  if (second && second.score * rule.margin > best.score) return { kind: 'unsure', ids: scores.filter(item => item.score * rule.margin > best.score).slice(0, 4).map(item => item.id) }
  return { kind: 'one', id: best.id, score: best.score }
}

/** What the person asked a Lite coordinator for. */
export type LiteIntent =
  | { kind: 'mode'; mode: CoordinatorMode }
  | { kind: 'help' }
  | { kind: 'status' }
  | { kind: 'resolve_done' }
  | { kind: 'new'; text: string }
  | { kind: 'to'; target: string; text: string }
  | { kind: 'route'; text: string }

/**
 * Plain words and a few marks, never a model:
 * `/lite` `/full` `/auto`; `help`; `status` (or "what's going on");
 * `resolve done`; `new: <brief>`; `@<thread id, number or project> <text>`;
 * anything else is routed by its words.
 */
export function parseLite(input: string): LiteIntent {
  const text = String(input || '').trim()
  const mode = /^\/(lite|full|auto)\s*$/i.exec(text)
  if (mode) return { kind: 'mode', mode: mode[1].toLowerCase() as CoordinatorMode }
  const bare = text.toLowerCase().replace(/[?!.\s]+$/, '')
  if (/^(\/?help|what can you do)$/.test(bare)) return { kind: 'help' }
  if (/^(status|overview|summary|what'?s (going on|up|happening|new)|where are we|anything need me)$/.test(bare)) return { kind: 'status' }
  if (/^(resolve done|clean ?up|tidy up)$/.test(bare)) return { kind: 'resolve_done' }
  const fresh = /^(?:new|new thread|start)\s*:\s*([\s\S]+)$/i.exec(text)
  if (fresh) return { kind: 'new', text: fresh[1].trim() }
  const to = /^@("[^"]+"|\S+)\s+([\s\S]+)$/.exec(text)
  if (to) return { kind: 'to', target: to[1].replace(/^"|"$/g, ''), text: to[2].trim() }
  return { kind: 'route', text }
}

/** A short title for a thread Lite starts: the first line, cut at a word. */
export function liteTitle(text: string): string {
  const line = String(text || '').trim().split('\n')[0].replace(/\s+/g, ' ')
  if (line.length <= 60) return line || 'Thread'
  const cut = line.slice(0, 60)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 30 ? cut.lastIndexOf(' ') : 60)}…`
}

export const LITE_HELP = [
  'This is a Lite coordinator: no model, just word matching. It passes what you write to the thread it fits, or starts a new one.',
  '- Write normally: it goes to the open thread whose words match best, or starts a new thread when none fits.',
  '- `@<thread id or number> text` sends it to that thread. `new: text` always starts a new thread.',
  '- `status` lists the threads. `resolve done` puts away the done ones.',
  '- `/full` hands back to the model coordinator, `/auto` uses Lite only while Argos is busy, `/lite` stays Lite.',
].join('\n')

export const OVERALL_HELP = [
  'This is the overall Lite coordinator: no model. It passes what you write to the project it fits, and that project\'s coordinator (Lite or Full) takes it from there.',
  '- `@<project name> text` sends it to that project. `status` lists every project.',
  '- It never starts projects and never runs anything itself.',
].join('\n')

/**
 * Ask a ranker model in Argos to score the docs (llama-server's /v1/rerank).
 * Off unless STUDIO_LITE_RANKER_MODEL is set. Sent as low priority, so it never
 * makes Argos unload anything; null on any failure (the word scores are used).
 */
export async function rankWithArgos(query: string, docs: LiteDoc[], env: NodeJS.ProcessEnv = process.env, fetcher: typeof fetch = fetch): Promise<LiteScore[] | null> {
  const model = String(env.STUDIO_LITE_RANKER_MODEL || '').trim()
  const base = String(env.STUDIO_LITE_RANKER_URL || env.ARGOS_URL || '').trim().replace(/\/+$/, '')
  if (!model || !/^https?:\/\//i.test(base) || !docs.length) return null
  const url = /\/v1$/i.test(base) ? `${base}/rerank` : `${base}/v1/rerank`
  try {
    const key = String(env.STUDIO_LITE_RANKER_API_KEY || env.ARGOS_API_KEY || '').trim()
    const res = await fetcher(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-argos-priority': 'low', 'x-argos-app': 'hermes-studio', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model, query: query.slice(0, 2000), documents: docs.map(doc => `${doc.title}\n${doc.text}`.slice(0, 2000)) }),
      signal: AbortSignal.timeout(Number(env.STUDIO_LITE_RANKER_TIMEOUT_MS) || 4000),
    })
    if (!res.ok) return null
    const body = await res.json() as { results?: Array<{ index?: number; relevance_score?: number; score?: number }> }
    const results = Array.isArray(body?.results) ? body.results : null
    if (!results) return null
    return results
      .map(item => ({ id: docs[Number(item.index)]?.id, score: Number(item.relevance_score ?? item.score) }))
      .filter((item): item is LiteScore => !!item.id && Number.isFinite(item.score))
      .sort((a, b) => b.score - a.score)
  } catch {
    return null
  }
}

/** How sure a ranker's pick must be (scores 0..1 from most rerankers; STUDIO_LITE_RANKER_MIN changes it). */
export function rankerRule(env: NodeJS.ProcessEnv = process.env): PickRule {
  const min = Number(env.STUDIO_LITE_RANKER_MIN)
  return { min: Number.isFinite(min) && env.STUDIO_LITE_RANKER_MIN !== undefined && env.STUDIO_LITE_RANKER_MIN !== '' ? min : 0.5, margin: 1.15 }
}

/** Scores with the ranker when one is set and answers, else the word scores; and the rule that goes with them. */
export async function rank(query: string, docs: LiteDoc[], env: NodeJS.ProcessEnv = process.env, fetcher: typeof fetch = fetch): Promise<{ scores: LiteScore[]; rule: PickRule; by: 'ranker' | 'words' }> {
  const ranked = await rankWithArgos(query, docs, env, fetcher)
  if (ranked && ranked.length) return { scores: ranked, rule: rankerRule(env), by: 'ranker' }
  return { scores: scoreDocs(query, docs), rule: WORD_RULE, by: 'words' }
}

/**
 * Auto mode: should the coordinator be Lite right now? Yes while Argos is
 * busy (requests queued or a model loading) or when the coordinator's model
 * is not loaded (Full would make Argos load it). No when Argos is not set or
 * not answering, since the coordinator may run on another provider.
 */
export function autoWantsLite(status: any, model: string): boolean {
  if (!status || typeof status !== 'object') return false
  if (Array.isArray(status.queue) && status.queue.length) return true
  if (Array.isArray(status.loading) && status.loading.length) return true
  if (status.serving === false) return true
  const id = String(model || '').trim()
  if (!id || !Array.isArray(status.models)) return false
  const short = id.split('/').at(-1)!
  const found = status.models.find((item: any) => item?.id === id || item?.id === short)
  return !found || (found.state !== undefined && found.state !== 'ready')
}

let statusCache: { at: number; value: any } | null = null

/** Argos's scheduler view (GET /api/schedule/status), cached 15 seconds; null when Argos is not set or not answering. */
export async function argosStatus(env: NodeJS.ProcessEnv = process.env, fetcher: typeof fetch = fetch, now = Date.now()): Promise<any> {
  if (statusCache && now - statusCache.at < 15_000) return statusCache.value
  const base = String(env.ARGOS_URL || '').trim().replace(/\/+$/, '').replace(/\/v1$/i, '')
  let value: any = null
  if (/^https?:\/\//i.test(base)) {
    try {
      const key = String(env.ARGOS_API_KEY || '').trim()
      const res = await fetcher(`${base}/api/schedule/status?minutes=1`, { headers: { 'x-argos-app': 'hermes-studio', ...(key ? { authorization: `Bearer ${key}` } : {}) }, signal: AbortSignal.timeout(3000) })
      value = res.ok ? await res.json() : null
    } catch { value = null }
  }
  statusCache = { at: now, value }
  return value
}

export function resetArgosStatusCache(): void {
  statusCache = null
}
