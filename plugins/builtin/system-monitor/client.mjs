/**
 * System page: btop-style CPU, memory, disks, network, processes and Docker on the Studio
 * host, sampled every 2 s while the page is visible. Ending a process or touching a
 * container asks first. Only a super admin gets data; others see why.
 */

const INTERVAL_MS = 2000
const DOCKER_EVERY = 3
const VISIBLE_PROCESSES = 150
const HISTORY = 60
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']

export function formatBytes(bytes, digits = 1) {
  if (bytes == null || !Number.isFinite(bytes)) return '–'
  let value = Math.max(0, bytes), unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) { value /= 1024; unit += 1 }
  return `${value.toFixed(unit === 0 ? 0 : digits)} ${UNITS[unit]}`
}
export const formatRate = value => value == null ? '–' : `${formatBytes(value)}/s`
export function formatUptime(seconds) {
  const d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
}
export function sortProcesses(list, key, descending, filter = '') {
  const needle = filter.trim().toLowerCase()
  const rows = needle
    ? list.filter(p => p.name.toLowerCase().includes(needle) || p.command.toLowerCase().includes(needle) || String(p.pid) === needle || p.user.toLowerCase() === needle)
    : [...list]
  const sign = descending ? -1 : 1
  return rows.sort((a, b) => ((key === 'name' ? a.name.localeCompare(b.name) : a[key] - b[key]) * sign) || a.pid - b.pid)
}

const STYLE = `
  .sys { display:flex; flex-direction:column; gap:12px; padding:8px; color:var(--text-primary); font-size:13px; }
  .sys h2,.sys h3,.sys p { margin:0; } .sys h2,.sys h3 { font-size:14px; font-weight:600; }
  .sys .card { display:flex; flex-direction:column; gap:8px; min-width:0; padding:12px; border:1px solid var(--border-color); border-radius:8px; }
  .sys .bar { flex-direction:row; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
  .sys .head { display:flex; align-items:center; gap:8px; flex-wrap:wrap; } .sys .head h3 { flex:1; }
  .sys .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:12px; }
  .sys .muted { color:var(--text-secondary); font-size:12px; } .sys .value { font-size:18px; font-variant-numeric:tabular-nums; }
  .sys .row { display:flex; justify-content:space-between; gap:8px; } .sys .name { font-weight:600; overflow-wrap:anywhere; }
  .sys ul { list-style:none; margin:0; padding:0; display:grid; gap:6px; }
  .sys .cores { grid-template-columns:repeat(auto-fill,minmax(110px,1fr)); }
  .sys .cores li { display:grid; grid-template-columns:22px 1fr 26px; gap:6px; align-items:center; font-size:11px; font-variant-numeric:tabular-nums; }
  .sys .meter { width:100%; height:6px; } .sys .track { fill:var(--border-color); } .sys .fill { fill:var(--accent-primary); }
  .sys .spark { width:100%; height:36px; } .sys .spark polyline { fill:none; stroke:var(--accent-primary); stroke-width:1.5; vector-effect:non-scaling-stroke; }
  .sys .table-wrap { overflow:auto; max-height:420px; }
  .sys table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
  .sys th,.sys td { text-align:left; padding:3px 6px; border-bottom:1px solid var(--border-color); white-space:nowrap; }
  .sys th { position:sticky; top:0; background:var(--theme-card-bg, var(--bg-card, transparent)); }
  .sys .num { text-align:right; } .sys th button { all:unset; cursor:pointer; font-weight:600; }
  .sys button { min-height:28px; padding:2px 10px; border-radius:6px; cursor:pointer; }
  .sys button:disabled { opacity:.45; cursor:not-allowed; }
  .sys :is(button,input):focus-visible, .sys th button:focus-visible { outline:2px solid var(--accent-primary); outline-offset:2px; }
  .sys input[type=search] { min-height:32px; padding:0 8px; border-radius:6px; }
  .sys .container { display:grid; gap:4px; padding:6px 0; border-bottom:1px solid var(--border-color); }
  .sys .state { font-size:11px; padding:0 6px; border:1px solid var(--border-color); border-radius:999px; }
  .sys .state[data-state=running] { border-color:var(--accent-primary); color:var(--accent-primary); }
  .sys pre { margin:0; max-height:260px; overflow:auto; font-size:11px; white-space:pre-wrap; padding:8px; border:1px solid var(--border-color); border-radius:6px; }
  .sys .error { color:var(--error-color, #c0392b); }
`

const SVG = 'http://www.w3.org/2000/svg'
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
function meter(percent) {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('class', 'meter'); svg.setAttribute('viewBox', '0 0 100 6'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('aria-hidden', 'true')
  const track = document.createElementNS(SVG, 'rect'); track.setAttribute('class', 'track'); track.setAttribute('width', '100'); track.setAttribute('height', '6'); track.setAttribute('rx', '3')
  const fill = document.createElementNS(SVG, 'rect'); fill.setAttribute('class', 'fill'); fill.setAttribute('width', String(Math.min(100, Math.max(0, percent || 0)))); fill.setAttribute('height', '6'); fill.setAttribute('rx', '3')
  svg.append(track, fill)
  return svg
}
function spark(values, label, max) {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('class', 'spark'); svg.setAttribute('viewBox', `0 0 ${HISTORY - 1} 36`); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label)
  const top = max || Math.max(1, ...values)
  const line = document.createElementNS(SVG, 'polyline')
  const offset = HISTORY - values.length
  line.setAttribute('points', values.map((v, i) => `${i + offset},${(36 - (v / top) * 34 - 1).toFixed(1)}`).join(' '))
  svg.append(line)
  return svg
}
const percent = value => `${(value || 0).toFixed(1)}%`
const push = (history, value) => [...history, Number.isFinite(value) ? value : 0].slice(-HISTORY)

export async function mount(root, ctx) {
  let snapshot = null, docker = null, stopped = false, timer = null, ticks = 0, paused = false
  let cpuHistory = [], rxHistory = [], txHistory = [], sortKey = 'cpuPercent', descending = true, logsFor = '', logs = ''
  ctx.lifecycle.add(() => { stopped = true; clearTimeout(timer) })

  const title = el('span', { class: 'muted' })
  const pause = el('button', { type: 'button', 'data-testid': 'system-pause', text: 'Pause' })
  const errorLine = el('p', { class: 'error', role: 'alert' })
  const loading = el('p', { class: 'muted', role: 'status', text: 'Reading the system…' })
  const stats = el('section', { class: 'grid' })
  const filter = el('input', { type: 'search', placeholder: 'Filter processes', 'aria-label': 'Filter processes', 'data-testid': 'system-filter' })
  const processCount = el('span', { class: 'muted' })
  const processBody = el('tbody')
  const processMore = el('p', { class: 'muted' })
  const sortButtons = {}
  const th = (key, label, numeric, testid) => {
    const button = el('button', { type: 'button', 'data-testid': testid, text: label })
    button.addEventListener('click', () => {
      if (sortKey === key) descending = !descending
      else { sortKey = key; descending = key !== 'name' && key !== 'pid' }
      renderProcesses()
    })
    sortButtons[key] = { button, label }
    return el('th', { class: numeric ? 'num' : '' }, button)
  }
  const processes = el('section', { class: 'card', 'data-testid': 'system-processes', hidden: true },
    el('header', { class: 'head' }, el('h3', { text: 'Processes' }), processCount, filter),
    el('div', { class: 'table-wrap' }, el('table', {},
      el('thead', {}, el('tr', {}, th('pid', 'PID', true), th('name', 'Name', false), el('th', { text: 'User' }), th('cpuPercent', 'CPU', true, 'system-sort-cpu'), th('memRssBytes', 'Memory', true, 'system-sort-mem'), el('th'))),
      processBody)),
    processMore)
  const dockerVersion = el('span', { class: 'muted' })
  const dockerNote = el('p', { class: 'muted' })
  const dockerList = el('ul')
  const dockerCard = el('section', { class: 'card', 'data-testid': 'system-docker', hidden: true },
    el('header', { class: 'head' }, el('h3', { text: 'Docker' }), dockerVersion), dockerNote, dockerList)

  root.append(el('style', { text: STYLE }), el('div', { class: 'sys', 'data-testid': 'system-view' },
    el('header', { class: 'card bar' }, el('div', {}, el('h2', { text: 'System' }), title), pause),
    errorLine, loading, stats, processes, dockerCard))

  pause.addEventListener('click', () => { paused = !paused; pause.textContent = paused ? 'Resume' : 'Pause' })
  filter.addEventListener('input', () => renderProcesses())

  async function act(button, work, done) {
    button.disabled = true
    try { await work(); if (done) ctx.ui.notify(done, 'success') }
    catch (err) { ctx.ui.notify(err?.message || 'That did not work.', 'error') }
    finally { button.disabled = false }
  }

  function renderStats() {
    const s = snapshot
    title.textContent = `${s.host.hostname} · ${s.host.distro} ${s.host.release} · up ${formatUptime(s.host.uptimeSeconds)}`
    const memPercent = s.memory.totalBytes ? s.memory.usedBytes / s.memory.totalBytes * 100 : 0
    const swapPercent = s.memory.swapTotalBytes ? s.memory.swapUsedBytes / s.memory.swapTotalBytes * 100 : 0
    const rx = s.network.reduce((sum, i) => sum + (i.rxBytesPerSec ?? 0), 0), tx = s.network.reduce((sum, i) => sum + (i.txBytesPerSec ?? 0), 0)
    stats.replaceChildren(
      el('article', { class: 'card', 'data-testid': 'system-cpu' },
        el('header', { class: 'head' }, el('h3', { text: 'CPU' }), el('strong', { class: 'value', text: percent(s.cpu.percent) })),
        el('span', { class: 'muted', text: [s.host.cpuModel, s.cpu.loadAverage.length ? `load ${s.cpu.loadAverage.join(' ')}` : ''].filter(Boolean).join(' · ') }),
        spark(cpuHistory, 'CPU over the last two minutes', 100),
        el('ul', { class: 'cores' }, ...s.cpu.cores.map((load, i) => el('li', { title: `Core ${i}: ${percent(load)}` }, el('span', { text: String(i) }), meter(load), el('span', { class: 'num', text: String(Math.round(load)) }))))),
      el('article', { class: 'card', 'data-testid': 'system-memory' },
        el('header', { class: 'head' }, el('h3', { text: 'Memory' }), el('strong', { class: 'value', text: percent(memPercent) })),
        el('span', { class: 'muted', text: `${formatBytes(s.memory.usedBytes)} / ${formatBytes(s.memory.totalBytes)}` }), meter(memPercent),
        s.memory.swapTotalBytes ? el('span', { class: 'muted', text: `Swap ${formatBytes(s.memory.swapUsedBytes)} / ${formatBytes(s.memory.swapTotalBytes)}` }) : null,
        s.memory.swapTotalBytes ? meter(swapPercent) : null,
        el('h3', { text: 'Disks' }),
        el('ul', {}, ...s.disks.map(disk => el('li', {}, el('span', { class: 'row' }, el('span', { class: 'name', text: disk.mount }), el('span', { class: 'muted', text: `${formatBytes(disk.usedBytes)} / ${formatBytes(disk.sizeBytes)}` })), meter(disk.percent))))),
      el('article', { class: 'card', 'data-testid': 'system-network' },
        el('header', { class: 'head' }, el('h3', { text: 'Network' })),
        el('span', { class: 'row' }, el('span', { text: 'Received' }), el('strong', { text: formatRate(rx) })), spark(rxHistory, 'Received over the last two minutes'),
        el('span', { class: 'row' }, el('span', { text: 'Sent' }), el('strong', { text: formatRate(tx) })), spark(txHistory, 'Sent over the last two minutes'),
        el('ul', {}, ...s.network.map(i => el('li', { class: 'row' }, el('span', { class: 'name', text: i.iface }), el('span', { class: 'muted', text: `↓ ${formatRate(i.rxBytesPerSec)} · ↑ ${formatRate(i.txBytesPerSec)}` }))))))
  }

  function renderProcesses() {
    if (!snapshot) return
    for (const [key, item] of Object.entries(sortButtons)) item.button.textContent = item.label + (sortKey === key ? (descending ? ' ↓' : ' ↑') : '')
    const list = sortProcesses(snapshot.processes.list, sortKey, descending, filter.value)
    processCount.textContent = `${snapshot.processes.total} processes, ${snapshot.processes.running} running`
    processBody.replaceChildren(...list.slice(0, VISIBLE_PROCESSES).map(p => {
      const actions = el('td')
      if (p.pid === snapshot.serverPid) actions.append(el('span', { class: 'muted', text: 'Studio' }))
      else for (const [signal, label] of [['SIGTERM', 'End'], ['SIGKILL', 'Kill']]) {
        const button = el('button', { type: 'button', text: label, 'aria-label': `${label} ${p.name} (${p.pid})` })
        button.addEventListener('click', async () => {
          const ok = await ctx.ui.confirm(signal === 'SIGKILL' ? `Kill ${p.name} (${p.pid}) now? It gets no chance to save anything.` : `Ask ${p.name} (${p.pid}) to end?`)
          if (ok) await act(button, async () => { await ctx.rpc.call('signal', { pid: p.pid, signal }); await refresh() }, signal === 'SIGKILL' ? `Killed ${p.name}` : `Asked ${p.name} to end`)
        })
        actions.append(button)
      }
      return el('tr', { title: p.command, 'data-testid': 'system-process' },
        el('td', { class: 'num', text: String(p.pid) }), el('td', {}, el('span', { class: 'name', text: p.name })), el('td', { class: 'muted', text: p.user }),
        el('td', { class: 'num', text: p.cpuPercent.toFixed(1) }), el('td', { class: 'num', text: formatBytes(p.memRssBytes) }), actions)
    }))
    processMore.textContent = list.length > VISIBLE_PROCESSES ? `${list.length - VISIBLE_PROCESSES} more; filter to find them.` : ''
  }

  function renderDocker() {
    dockerCard.hidden = !docker
    if (!docker) return
    dockerVersion.textContent = docker.available ? `Engine ${docker.version}` : ''
    dockerNote.textContent = !docker.available ? (docker.error || 'Docker is not available here.') : docker.containers.length ? '' : 'No containers.'
    dockerList.replaceChildren(...docker.containers.map(c => {
      const buttons = []
      const action = (name, label) => {
        const button = el('button', { type: 'button', text: label, 'aria-label': `${label} ${c.name}` })
        button.addEventListener('click', async () => {
          if (name !== 'start' && !await ctx.ui.confirm(`${label} the container ${c.name}?`)) return
          await act(button, async () => { await ctx.rpc.call('docker-action', { id: c.id, action: name }); await loadDocker() })
        })
        buttons.push(button)
      }
      if (c.state !== 'running') action('start', 'Start'); else action('stop', 'Stop')
      action('restart', 'Restart')
      const logsButton = el('button', { type: 'button', text: logsFor === c.id ? 'Hide logs' : 'Logs', 'aria-expanded': String(logsFor === c.id) })
      logsButton.addEventListener('click', async () => {
        if (logsFor === c.id) { logsFor = ''; renderDocker(); return }
        logsFor = c.id; logs = ''
        await act(logsButton, async () => { logs = (await ctx.rpc.call('docker-logs', { id: c.id })).logs })
        renderDocker()
      })
      buttons.push(logsButton)
      return el('li', { class: 'container', 'data-testid': 'system-container' },
        el('div', { class: 'head' }, el('span', { class: 'name', text: c.name }), el('span', { class: 'state', 'data-state': c.state, text: c.state }), el('span', { class: 'muted', text: c.image })),
        el('span', { class: 'muted', text: c.status + (c.ports.length ? ` · ${c.ports.join(', ')}` : '') }),
        el('div', { class: 'head' }, ...buttons),
        logsFor === c.id ? el('pre', { text: logs || '…' }) : null)
    }))
  }

  async function refresh() {
    snapshot = await ctx.rpc.call('snapshot')
    cpuHistory = push(cpuHistory, snapshot.cpu.percent)
    rxHistory = push(rxHistory, snapshot.network.reduce((sum, i) => sum + (i.rxBytesPerSec ?? 0), 0))
    txHistory = push(txHistory, snapshot.network.reduce((sum, i) => sum + (i.txBytesPerSec ?? 0), 0))
    loading.hidden = true; processes.hidden = false; errorLine.textContent = ''
    renderStats(); renderProcesses()
  }
  async function loadDocker() {
    try { docker = await ctx.rpc.call('docker') } catch (err) { docker = { available: false, error: err?.message, containers: [] } }
    renderDocker()
  }
  async function tick() {
    if (stopped) return
    if (!paused && document.visibilityState !== 'hidden') {
      try {
        await refresh()
        if (ticks % DOCKER_EVERY === 0) await loadDocker()
        ticks += 1
      } catch (err) {
        loading.hidden = true
        errorLine.textContent = err?.message || 'Studio could not read the system.'
        if (/super admin/i.test(errorLine.textContent)) return // no point asking again
      }
    }
    if (!stopped) timer = setTimeout(() => void tick(), INTERVAL_MS)
  }
  await tick()
}
