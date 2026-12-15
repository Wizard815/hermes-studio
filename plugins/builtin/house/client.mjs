/**
 * House board page: Argos (GPUs, loaded models, queue) and what T.I.T.A.N, A.U.T.O and
 * Overseer report, refreshed every 20 s while the page is visible. Read-only.
 */

const EVERY_MS = 20_000
const STYLE = `
  .house { display:flex; flex-direction:column; gap:12px; padding:8px; color:var(--text-primary); font-size:13px; }
  .house h2,.house h3,.house p { margin:0; } .house h2,.house h3 { font-size:14px; font-weight:600; }
  .house .card { display:flex; flex-direction:column; gap:8px; min-width:0; padding:12px; border:1px solid var(--border-color); border-radius:8px; }
  .house .bar { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
  .house .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(300px,1fr)); gap:12px; }
  .house .muted { color:var(--text-secondary); font-size:12px; }
  .house .error { color:var(--error-color, #c0392b); }
  .house table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
  .house th,.house td { text-align:left; padding:4px 6px; border-bottom:1px solid var(--border-color); }
  .house td.num,.house th.num { text-align:right; }
  .house pre { margin:0; white-space:pre-wrap; word-break:break-word; font-size:12px; max-height:320px; overflow:auto; }
  .house button { min-height:32px; padding:0 12px; border:1px solid var(--border-color); border-radius:6px; background:transparent; color:inherit; cursor:pointer; }
  .house .badge { display:inline-block; padding:0 6px; border-radius:8px; border:1px solid var(--border-color); font-size:11px; }
`

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = value
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (value !== undefined && value !== false) node.setAttribute(key, value === true ? '' : String(value))
  }
  node.append(...children.filter(child => child !== null && child !== undefined && child !== false))
  return node
}
export const memory = value => value == null ? '–' : value >= 1024 ? `${(value / 1024).toFixed(1)} GB` : `${Math.round(value)} MB`
const cell = (text, num) => el('td', { class: num ? 'num' : '', text })

export function argosCard(a) {
  const card = el('section', { class: 'card', 'data-testid': 'house-argos' }, el('h3', { text: 'Argos' }))
  if (a.error) card.append(el('p', { class: 'error', text: a.error }))
  if (a.serving === false) card.append(el('p', { class: 'error', text: 'Serving is off (Argos sidebar switch).' }))
  if (a.gpus?.length) {
    card.append(el('table', {}, el('thead', {}, el('tr', {}, el('th', { text: 'GPU' }), el('th', { class: 'num', text: 'Busy' }), el('th', { class: 'num', text: 'Memory' }), el('th', { class: 'num', text: 'Temp' }), el('th', { class: 'num', text: 'Power' }))),
      el('tbody', {}, ...a.gpus.map(g => el('tr', {}, cell(`${g.machine ? `${g.machine} · ` : ''}${g.name}`), cell(g.util == null ? '–' : `${Math.round(g.util)}%`, true),
        cell(`${memory(g.memUsedMb)} / ${memory(g.memTotalMb)}`, true), cell(g.tempC == null ? '–' : `${Math.round(g.tempC)}°C`, true), cell(g.powerW == null ? '–' : `${Math.round(g.powerW)} W`, true))))))
  }
  const loaded = (a.models || []).filter(m => m.state && m.state !== 'stopped')
  if (a.on && !a.error || loaded.length) {
    card.append(el('h3', { text: 'Models' }))
    card.append(loaded.length
      ? el('table', {}, el('tbody', {}, ...loaded.map(m => el('tr', {}, cell(m.id), cell(m.state), cell(m.busy ? `${m.busy} busy: ${m.apps.join(', ')}` : 'idle'), el('td', {}, m.kept ? el('span', { class: 'badge', text: 'kept loaded' }) : null)))))
      : el('p', { class: 'muted', text: 'No model loaded.' }))
  }
  if (a.queue?.length) card.append(el('p', { text: `Waiting: ${a.queue.map(q => `${q.model}${q.waitedSeconds ? ` (${Math.round(q.waitedSeconds)} s)` : ''}`).join(', ')}` }))
  if (a.loading?.length) card.append(el('p', { text: `Loading: ${a.loading.map(w => w.model).join(', ')}` }))
  if (a.recent?.length) card.append(el('p', { class: 'muted', text: `Last 10 minutes: ${a.recent.slice(0, 6).map(r => `${r.who} → ${r.model} ×${r.calls}${r.refused ? ` (${r.refused} refused)` : ''}`).join('; ')}` }))
  return card
}

export function appCard(app) {
  return el('section', { class: 'card', 'data-testid': `house-${app.id}` },
    el('div', { class: 'bar' }, el('h3', { text: app.name }), app.op ? el('span', { class: 'muted', text: `op: ${app.op}` }) : null),
    app.error ? el('p', { class: app.on ? 'error' : 'muted', text: app.error }) : el('pre', { text: app.text || 'Nothing to report.' }))
}

export async function mount(root, ctx) {
  let stopped = false, timer = null
  ctx.lifecycle.add(() => { stopped = true; clearTimeout(timer) })
  const when = el('span', { class: 'muted', role: 'status', 'aria-live': 'polite', text: 'Reading the house…' })
  const refresh = el('button', { type: 'button', 'data-testid': 'house-refresh', text: 'Refresh' })
  const errorLine = el('p', { class: 'error', role: 'alert' })
  const body = el('div', { class: 'grid' })
  root.append(el('style', { text: STYLE }), el('div', { class: 'house' },
    el('header', { class: 'bar' }, el('h2', { text: 'House board' }), el('span', { class: 'muted', text: 'Read-only. Fixes happen on each app\'s own page.' }), when, refresh), errorLine, body))

  async function load(force = false) {
    clearTimeout(timer)
    try {
      const value = await ctx.rpc.call('board', { refresh: force })
      if (stopped) return
      errorLine.textContent = ''
      body.replaceChildren(argosCard(value.argos), ...value.apps.map(appCard))
      when.textContent = `Updated ${new Date(value.at).toLocaleTimeString()}`
    } catch (err) {
      if (stopped) return
      errorLine.textContent = err?.message || 'The house board could not be read.'
      when.textContent = ''
    }
    if (!stopped) timer = setTimeout(tick, EVERY_MS)
  }
  function tick() { if (document.hidden) { timer = setTimeout(tick, EVERY_MS); return } load() }
  refresh.addEventListener('click', () => load(true))
  await load()
}
