/**
 * The house board's data: Argos's scheduler and GPUs (read key), and one read-only op per app
 * through the run gateway (docs/gateway.md in A.U.T.O, T.I.T.A.N and Overseer). Keys are read
 * from env vars here and never leave the server; nothing here can change anything.
 */

const httpUrl = value => /^https?:\/\/[^\s]+$/.test(value)
const clean = value => String(value || '').trim().replace(/\/+$/, '')

/** Run gateway callers, each with the one op the board reads. `fix` never appears here. */
export const APPS = [
  { id: 'titan', name: 'T.I.T.A.N', op: 'board', env: 'TITAN' },
  { id: 'auto', name: 'A.U.T.O', op: 'problems', env: 'AUTO' },
  { id: 'overseer', name: 'Overseer', op: 'status', env: 'OVERSEER' },
]

export function houseConfig(env = process.env) {
  const argosUrl = clean(env.STUDIO_ARGOS_URL || env.ARGOS_URL).replace(/\/v1$/, '')
  const argosKey = String(env.STUDIO_ARGOS_KEY || env.ARGOS_API_KEY || '').trim()
  return {
    argos: httpUrl(argosUrl) ? { url: argosUrl, key: argosKey } : null,
    apps: APPS.map(app => {
      const url = clean(env[`STUDIO_${app.env}_URL`]), key = String(env[`STUDIO_${app.env}_KEY`] || '').trim()
      return { ...app, url: httpUrl(url) && key ? url : '', key: httpUrl(url) && key ? key : '' }
    }),
  }
}

async function getJson(doFetch, url, key, options = {}) {
  const reply = await doFetch(url, {
    method: options.method || 'GET',
    headers: { Accept: 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(options.timeout || 10_000),
  })
  const text = await reply.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = null }
  if (reply.status >= 300) {
    const message = data?.error?.message || data?.error || text.slice(0, 200) || `HTTP ${reply.status}`
    throw Object.assign(new Error(String(message)), { status: reply.status })
  }
  return data
}

const num = value => Number.isFinite(Number(value)) ? Number(value) : null

export async function argosStatus(config, doFetch = globalThis.fetch) {
  if (!config) return { on: false, error: 'Set ARGOS_URL (and ARGOS_API_KEY, a key with scheduler access "read") on the Studio host.' }
  const [schedule, gpus] = await Promise.allSettled([
    getJson(doFetch, `${config.url}/api/schedule/status?minutes=10`, config.key),
    getJson(doFetch, `${config.url}/api/gpu/latest`, config.key),
  ])
  if (schedule.status === 'rejected' && gpus.status === 'rejected') return { on: true, error: `Argos isn't answering at ${config.url}: ${schedule.reason?.message || schedule.reason}` }
  const s = schedule.status === 'fulfilled' ? schedule.value || {} : {}
  const g = gpus.status === 'fulfilled' ? gpus.value || {} : {}
  const names = g.names || {}
  const card = (row, machine = '') => ({
    machine, gpu: num(row.gpu), name: names[String(row.gpu)] && !machine ? names[String(row.gpu)] : String(row.name || `GPU${row.gpu}`),
    util: num(row.util), memUsedMb: num(row.mem_used_mb), memTotalMb: num(row.mem_total_mb), tempC: num(row.temp_c), powerW: num(row.power_w),
  })
  return {
    on: true,
    error: s.connected === false ? `Argos: ${s.error || 'the engine is not running'}` : schedule.status === 'rejected' ? `Scheduler: ${schedule.reason?.message}` : '',
    serving: s.serving !== false,
    models: (s.models || []).map(m => ({ id: String(m.id), state: String(m.state || ''), busy: Number(m.busy) || 0, apps: (m.apps || []).map(String), kept: !!m.kept })),
    queue: (s.queue || []).map(q => ({ model: String(q.model || ''), position: num(q.position), waitedSeconds: num(q.waited_seconds) })),
    loading: (s.loading || []).map(w => ({ model: String(w.model || ''), seconds: num(w.seconds), waiting: Number(w.waiting) || 0 })),
    recent: (s.recent || []).slice(0, 20).map(r => ({ who: String(r.who || ''), model: String(r.model || ''), calls: Number(r.calls) || 0, refused: Number(r.refused) || 0 })),
    gpus: [...(g.latest || []).map(row => card(row)), ...(g.machines || []).flatMap(pc => (pc.gpus || []).map(row => card(row, String(pc.name || ''))))],
  }
}

/** Start the app's read op, then poll until it ends (read ops finish in seconds). */
export async function gatewayRead(app, { fetch: doFetch = globalThis.fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), waitMs = 15_000, by = 'Studio house board' } = {}) {
  if (!app.url) return { id: app.id, name: app.name, on: false, error: `Set STUDIO_${app.env}_URL and STUDIO_${app.env}_KEY (a run gateway key with the read scope).` }
  try {
    let run = await getJson(doFetch, `${app.url}/v1/runs`, app.key, { method: 'POST', body: { op: app.op, args: {}, note: 'Read for the Studio house board', by } })
    const started = Date.now()
    while (run && !['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status)) {
      if (Date.now() - started > waitMs) return { id: app.id, name: app.name, on: true, error: `${app.name} is still working on "${app.op}"` }
      await sleep(500)
      run = await getJson(doFetch, `${app.url}/v1/runs/${encodeURIComponent(run.run_id)}`, app.key)
    }
    if (run?.status !== 'completed') return { id: app.id, name: app.name, on: true, error: run?.error?.message || `"${app.op}" ended ${run?.status}` }
    return { id: app.id, name: app.name, on: true, op: app.op, text: String(run.output || '').slice(0, 16_000) }
  } catch (error) {
    return { id: app.id, name: app.name, on: true, error: `${app.name}: ${error?.message || error}` }
  }
}

/** Everything, cached `ttlMs` so a page refresh and an agent's look share one read. */
export function createBoard({ env = process.env, fetch: doFetch = globalThis.fetch, now = Date.now, ttlMs = 20_000, sleep } = {}) {
  let cache = null, pending = null
  return async function board(refresh = false) {
    if (!refresh && cache && now() - cache.at < ttlMs) return cache.value
    pending ||= (async () => {
      const config = houseConfig(env)
      const [argos, ...apps] = await Promise.all([argosStatus(config.argos, doFetch), ...config.apps.map(app => gatewayRead(app, { fetch: doFetch, sleep }))])
      const value = { at: now(), argos, apps }
      cache = { at: now(), value }
      return value
    })().finally(() => { pending = null })
    return pending
  }
}

const mb = value => value == null ? '?' : value >= 1024 ? `${(value / 1024).toFixed(1)} GB` : `${Math.round(value)} MB`

/** One Markdown summary for `/house:status` and the agent tool. */
export function boardText(value) {
  const lines = []
  const a = value.argos
  lines.push('**Argos**')
  if (a.error) lines.push(a.error)
  if (a.on && !a.error || a.gpus?.length) {
    if (a.serving === false) lines.push('Serving is OFF (sidebar switch).')
    for (const g of a.gpus || []) lines.push(`- ${g.machine ? `${g.machine} ` : ''}${g.name}: ${g.util ?? '?'}% busy, ${mb(g.memUsedMb)} of ${mb(g.memTotalMb)}${g.tempC != null ? `, ${Math.round(g.tempC)}°C` : ''}`)
    const loaded = (a.models || []).filter(m => m.state && m.state !== 'stopped')
    lines.push(loaded.length ? `Loaded: ${loaded.map(m => `${m.id}${m.busy ? ` (${m.busy} busy: ${m.apps.join(', ')})` : ''}`).join('; ')}` : 'No model loaded.')
    if (a.queue?.length) lines.push(`Waiting: ${a.queue.map(q => q.model).join(', ')}`)
    if (a.loading?.length) lines.push(`Loading: ${a.loading.map(w => w.model).join(', ')}`)
  }
  for (const app of value.apps) {
    lines.push('', `**${app.name}**`)
    lines.push(app.error || app.text || 'Nothing to report.')
  }
  return lines.join('\n')
}
