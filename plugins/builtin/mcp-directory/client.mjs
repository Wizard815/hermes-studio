// The page is mounted from a Blob, so it can't import directory.mjs: these three are copies,
// and tests/server/plugin-mcp-directory.test.ts checks they still match.
export const SERVER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
export function directoryServerName(name) {
  const last = String(name).split('/').filter(Boolean).pop() || String(name)
  return last.toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').replace(/-mcp(-server)?$|^mcp-(server-)?/g, '') || 'server'
}
export function directorySetupPrompt(entry) {
  return [
    `Set up the MCP server "${entry.name}" for me: ${entry.url}`,
    entry.description ? `What it does: ${entry.description}` : '',
    entry.install ? `The list says it installs with: ${entry.install}` : '',
    'Read its README first. Tell me what it needs (API keys, an app running, Docker) and what it can do on my machine, and ask me before you install or run anything.',
    'Then add it to my Hermes MCP servers with `hermes mcp add` (or by editing mcp_servers in config.yaml), with secrets in .env only, and test that its tools load.',
  ].filter(Boolean).join('\n\n')
}

/**
 * MCP Directory page: recommended servers, then the community list with search and filters.
 * Add asks first (it runs code from npm or PyPI on the Hermes host); "Set up with Hermes"
 * opens a new chat with a setup request in the composer, sent only when you press Send.
 */

const STYLE = `
  .mcpd { display:grid; gap:16px; padding:8px; color:var(--text-primary); }
  .mcpd h2,.mcpd h3,.mcpd h4,.mcpd p { margin:0; }
  .mcpd h2 { font-size:22px; } .mcpd h3 { font-size:15px; } .mcpd h4 { font-size:14px; overflow-wrap:anywhere; }
  .mcpd .muted { color:var(--text-secondary); font-size:12px; line-height:1.6; }
  .mcpd .bar { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .mcpd input[type=search],.mcpd select { min-height:36px; padding:0 10px; border-radius:8px; }
  .mcpd input[type=search] { flex:1 1 220px; }
  .mcpd label { display:inline-flex; gap:6px; align-items:center; font-size:13px; min-height:36px; }
  .mcpd button { min-height:32px; padding:4px 12px; border-radius:8px; cursor:pointer; }
  .mcpd button.primary { border-color:var(--accent-primary); color:var(--accent-primary); font-weight:600; }
  .mcpd button:disabled { opacity:.45; cursor:not-allowed; }
  .mcpd :is(button,input,select,a):focus-visible { outline:2px solid var(--accent-primary); outline-offset:2px; }
  .mcpd .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(280px,1fr)); gap:10px; }
  .mcpd .card { display:grid; gap:6px; align-content:start; padding:12px; border:1px solid var(--border-color); border-radius:10px; }
  .mcpd .card.added { border-color:var(--accent-primary); }
  .mcpd .tags { display:flex; flex-wrap:wrap; gap:4px; }
  .mcpd .tag { font-size:11px; padding:1px 8px; border:1px solid var(--border-color); border-radius:999px; color:var(--text-secondary); }
  .mcpd code { font-size:12px; overflow-wrap:anywhere; padding:4px 6px; border-radius:6px; border:1px solid var(--border-color); }
  .mcpd .actions { display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-top:4px; }
  .mcpd .actions .spacer { flex:1; }
  .mcpd a { color:var(--accent-primary); }
  .mcpd .error { color:var(--error-color, #c0392b); }
`

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (key === 'text') node.textContent = value
    else if (value !== undefined && value !== false) node.setAttribute(key, value === true ? '' : String(value))
  }
  node.append(...children.filter(child => child !== null && child !== undefined && child !== false))
  return node
}
const link = (url, text) => el('a', { href: url, target: '_blank', rel: 'noopener', text })
const commandLine = config => [config.command, ...config.args].join(' ')

export async function mount(root, ctx) {
  const PAGE = 60
  let data = null, entries = [], added = new Set(), seq = 0, alive = true
  ctx.lifecycle.add(() => { alive = false })

  const search = el('input', { type: 'search', placeholder: 'Search servers', 'aria-label': 'Search servers' })
  const category = el('select', { 'aria-label': 'Category' })
  const scope = el('select', { 'aria-label': 'Where it runs' },
    el('option', { value: '', text: 'Runs anywhere' }), el('option', { value: 'local', text: 'Runs locally' }), el('option', { value: 'cloud', text: 'Cloud service' }))
  const official = el('input', { type: 'checkbox' })
  const ready = el('input', { type: 'checkbox' })
  const refresh = el('button', { type: 'button', text: 'Refresh list' })
  const status = el('p', { class: 'muted', role: 'status', 'aria-live': 'polite', text: 'Loading the list…' })
  const errorLine = el('p', { class: 'error', role: 'alert' })
  const recommendedGrid = el('div', { class: 'grid', 'data-testid': 'mcp-directory-recommended' })
  const listGrid = el('div', { class: 'grid' })
  const more = el('button', { type: 'button', text: 'Show more', hidden: true })

  root.append(el('style', { text: STYLE }), el('section', { class: 'mcpd', 'data-testid': 'mcp-directory' },
    el('header', {}, el('h2', { text: 'MCP Directory' }),
      el('p', { class: 'muted' }, 'Servers from the community list ', link('https://github.com/punkpeye/awesome-mcp-servers', 'awesome-mcp-servers'),
        ' and the ones the homelab uses. Add asks before anything is installed; Set up with Hermes asks Hermes to read the README first.')),
    errorLine,
    el('h3', { text: 'Recommended for the homelab' }),
    el('p', { class: 'muted', text: 'Pinned versions the homelab skills already explain.' }),
    recommendedGrid,
    el('h3', { text: 'Community list' }),
    el('div', { class: 'bar' }, search, category, scope,
      el('label', {}, official, 'Official only'), el('label', {}, ready, 'Ready to add'), refresh),
    status, listGrid, more))

  async function loadAdded() {
    try { added = new Set((await ctx.rpc.call('servers')).names || []) } catch { /* the list still works without it */ }
  }

  function addButton(item, label = 'Add') {
    const button = el('button', { type: 'button', class: 'primary', text: added.has(item.name) ? 'Added' : label, disabled: added.has(item.name) })
    button.addEventListener('click', () => void addServer(item, button))
    return button
  }

  async function addServer(item, button) {
    const name = item.name
    if (!SERVER_NAME_RE.test(name)) return ctx.ui.notify('This entry has no usable server name. Use Set up with Hermes.', 'error')
    if (added.has(name)) return ctx.ui.notify(`Hermes already has a server called ${name}.`, 'error')
    const ok = await ctx.ui.confirm([
      `Add "${item.title}" to Hermes as "${name}"?`,
      `It runs on the Hermes host: ${commandLine(item.config)}`,
      item.needs ? `It needs: ${item.needs}` : 'This comes from a community list. Read its source before you add it.',
    ].join('\n\n'))
    if (!ok) return
    button.disabled = true
    try {
      await ctx.rpc.call('add', { name, config: item.config })
      ctx.ui.notify(`Added ${name}. Its tools load in new chats.`, 'success')
      await loadAdded()
      renderRecommended(); renderList()
    } catch (err) {
      button.disabled = false
      ctx.ui.notify(err?.message || 'Hermes did not add the server.', 'error')
    }
  }

  function setUp(entry) {
    const text = directorySetupPrompt(entry)
    ctx.ui.navigate(`/hermes/chat?compose=${encodeURIComponent(text)}`)
  }

  function renderRecommended() {
    const q = search.value.trim().toLowerCase()
    const items = (data?.recommended || []).filter(item => !q || `${item.title} ${item.description}`.toLowerCase().includes(q))
    recommendedGrid.replaceChildren(...items.map(item => el('article', { class: `card${added.has(item.name) ? ' added' : ''}`, 'data-testid': `mcp-recommended-${item.name}` },
      el('h4', { text: item.title }),
      el('div', { class: 'tags' }, added.has(item.name) ? el('span', { class: 'tag', text: 'Added' }) : null, el('span', { class: 'tag', text: item.licence })),
      el('p', { class: 'muted', text: item.description }),
      el('p', { class: 'muted', text: item.needs }),
      el('code', { text: commandLine(item.config) }),
      el('div', { class: 'actions' }, link(item.url, 'Source'), el('span', { class: 'spacer' }), addButton(item)))))
  }

  function renderList() {
    listGrid.replaceChildren(...entries.map(entry => {
      const item = entry.config ? { name: directoryServerName(entry.name), title: entry.name, config: entry.config } : null
      const setUpButton = el('button', { type: 'button', text: 'Set up with Hermes' })
      setUpButton.addEventListener('click', () => setUp(entry))
      return el('article', { class: 'card', 'data-testid': 'mcp-directory-entry' },
        el('h4', { text: entry.name }),
        el('div', { class: 'tags' }, entry.official ? el('span', { class: 'tag', text: 'Official' }) : null,
          ...entry.scopes.map(name => el('span', { class: 'tag', text: name })), ...entry.languages.map(name => el('span', { class: 'tag', text: name }))),
        el('p', { class: 'muted', text: entry.category }),
        el('p', { class: 'muted', text: entry.description }),
        entry.install ? el('code', { text: entry.install }) : null,
        el('div', { class: 'actions' }, link(entry.url, 'Source'), el('span', { class: 'spacer' }), setUpButton, item ? addButton(item) : null))
    }))
    more.hidden = !data || data.total <= entries.length
    status.textContent = data ? `Showing ${entries.length} of ${data.total}${data.fetchedAt ? ` · list from ${new Date(data.fetchedAt).toLocaleString()}` : ''}` : ''
  }

  function renderCategories() {
    const current = category.value
    category.replaceChildren(el('option', { value: '', text: 'All categories' }),
      ...(data?.categories || []).map(item => el('option', { value: item.name, text: `${item.name} (${item.count})` })))
    category.value = current
  }

  async function load(options = {}) {
    const mine = ++seq
    errorLine.textContent = ''
    status.textContent = 'Loading the list…'
    refresh.disabled = true
    try {
      const result = await ctx.rpc.call('search', {
        q: search.value, category: category.value, scope: scope.value, official: official.checked, ready: ready.checked,
        offset: options.append ? entries.length : 0, limit: PAGE, refresh: !!options.refresh,
      })
      if (!alive || mine !== seq) return
      const first = !data
      data = result
      entries = options.append ? [...entries, ...result.entries] : result.entries
      if (first || options.refresh) renderCategories()
      renderRecommended(); renderList()
    } catch (err) {
      if (!alive || mine !== seq) return
      errorLine.textContent = `${err?.message || 'The list did not load.'} Check that Studio can reach github.com, then press Refresh list.`
      status.textContent = ''
    } finally {
      if (mine === seq) refresh.disabled = false
    }
  }

  let timer
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => void load(), 250) })
  for (const control of [category, scope, official, ready]) control.addEventListener('change', () => void load())
  refresh.addEventListener('click', () => void load({ refresh: true }))
  more.addEventListener('click', () => void load({ append: true }))
  ctx.lifecycle.add(() => clearTimeout(timer))

  await loadAdded()
  await load()
}
