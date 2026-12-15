/**
 * MCP Directory: the community list punkpeye/awesome-mcp-servers (MIT), parsed and
 * searched here, plus the servers the homelab uses with a pinned config.
 * Pure functions only, so tests load this file without a plugin host.
 */

export const MCP_DIRECTORY_SOURCE = {
  repo: 'https://github.com/punkpeye/awesome-mcp-servers',
  raw: 'https://raw.githubusercontent.com/punkpeye/awesome-mcp-servers/main/README.md',
  licence: 'MIT',
}
export const CACHE_TTL_MS = 24 * 3600 * 1000

/** Servers the homelab uses, pinned. Their tools are explained by the bundled skills (docs/homelab-skills.md). */
export const MCP_RECOMMENDED = [
  {
    name: 'tokensave',
    title: 'tokensave',
    url: 'https://github.com/aovestdipaperino/tokensave',
    description: 'A local code graph: symbols, callers and impact in one call instead of many file reads. Best for small local models.',
    licence: 'MIT',
    config: { command: 'tokensave', args: ['serve'] },
    needs: 'The tokensave binary on the Hermes host (cargo install tokensave --version 7.16.0), and tokensave init in each repo.',
  },
  {
    name: 'markitdown',
    title: 'MarkItDown',
    url: 'https://github.com/microsoft/markitdown/tree/main/packages/markitdown-mcp',
    description: 'Converts PDF, Office, HTML, EPUB and more to Markdown (tool convert_to_markdown), so text-only models can read them.',
    licence: 'MIT',
    config: { command: 'uvx', args: ['markitdown-mcp==0.0.1a8'] },
    needs: 'uv on the Hermes host (the Hermes image has it).',
  },
  {
    name: 'repomix',
    title: 'Repomix',
    url: 'https://github.com/yamadashy/repomix',
    description: 'Packs a local folder or a GitHub repo into one AI-friendly file the model can read, with tree-sitter compression.',
    licence: 'MIT',
    config: { command: 'npx', args: ['-y', 'repomix@1.19.0', '--mcp'] },
    needs: 'Node.js 18+ on the Hermes host.',
  },
]

const LANGUAGES = [
  ['🐍', 'Python'], ['📇', 'TypeScript'], ['🏎️', 'Go'], ['🦀', 'Rust'], ['#️⃣', 'C#'], ['☕', 'Java'], ['🌊', 'C/C++'], ['💎', 'Ruby'],
]
const SCOPES = [['☁️', 'cloud'], ['🏠', 'local'], ['📟', 'embedded']]
const OS = [['🍎', 'macOS'], ['🪟', 'Windows'], ['🐧', 'Linux']]

const SETUP_WORDS = new Set(['setup', 'install', 'init', 'login', 'auth', 'add', 'configure', 'onboard'])
const ITEM_RE = /^\s*[-*]\s+\[([^\]]+)\]\(([^)\s]+)\)(.*)$/
const BADGE_RE = /\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)|!\[[^\]]*\]\([^)]*\)/g
const LINK_RE = /\[([^\]]+)\]\([^)]*\)/g
const INSTALL_RE = /`((?:npx|uvx|pipx|bunx|docker run|pip install|uv tool install|go install|cargo install|npm install -g|brew install)\s[^`]+)`/

const clean = text => text.replace(BADGE_RE, '').replace(LINK_RE, '$1').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()

/** A plain `npx [-y] pkg [args]` or `uvx pkg [args]` line becomes a stdio config; anything else stays a hint. */
export function configFromInstall(line) {
  const words = String(line).trim().split(/\s+/)
  if (words.some(word => /[|&;<>$`]/.test(word))) return undefined
  // `npx x setup` or `uvx x install` sets something up once; it is not the server.
  if (words.some(word => SETUP_WORDS.has(word.toLowerCase()))) return undefined
  if (words[0] === 'npx' || words[0] === 'uvx') {
    const args = words.slice(1)
    if (words[0] === 'npx' && !args.includes('-y')) args.unshift('-y')
    return args.some(arg => !arg.startsWith('-')) ? { command: words[0], args } : undefined
  }
  return undefined
}

export function parseMcpDirectory(markdown) {
  const entries = []
  let inServers = false
  let category = ''
  for (const line of String(markdown).split(/\r?\n/)) {
    if (/^##\s/.test(line)) { inServers = /Server Implementations/i.test(line); continue }
    if (!inServers) continue
    const heading = line.match(/^###\s+(.*)$/)
    if (heading) {
      category = clean(heading[1]).replace(/^[^\p{L}\p{N}]+/u, '').trim()
      continue
    }
    const item = line.match(ITEM_RE)
    if (!item || item[2].startsWith('#')) continue
    const rest = item[3].replace(BADGE_RE, '')
    const dash = rest.search(/\s[-–—]\s/)
    const marks = dash >= 0 ? rest.slice(0, dash) : ''
    const description = clean(dash >= 0 ? rest.slice(dash + 3) : rest)
    const install = description.match(INSTALL_RE)?.[1] || item[3].match(INSTALL_RE)?.[1]
    const entry = {
      name: clean(item[1]),
      url: item[2],
      category,
      description: description.replace(/`/g, ''),
      official: marks.includes('🎖'),
      languages: LANGUAGES.filter(([mark]) => marks.includes(mark)).map(([, name]) => name),
      scopes: SCOPES.filter(([mark]) => marks.includes(mark.replace('️', ''))).map(([, name]) => name),
      os: OS.filter(([mark]) => marks.includes(mark)).map(([, name]) => name),
    }
    if (install) {
      entry.install = install.trim()
      const parsed = configFromInstall(entry.install)
      if (parsed) entry.config = parsed
    }
    entries.push(entry)
  }
  return entries
}

function rank(entry, terms) {
  const name = entry.name.toLowerCase()
  const text = `${entry.category} ${entry.description}`.toLowerCase()
  let score = 0
  for (const term of terms) {
    const word = new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`)
    const inName = word.test(name) ? 4 : name.includes(term) ? 2 : 0
    const inText = word.test(text) ? 1.5 : text.includes(term) ? 0.5 : 0
    if (!inName && !inText) return 0
    score += inName + inText
  }
  return score + (entry.official ? 0.5 : 0)
}

export function searchMcpDirectory(entries, query = {}) {
  const terms = String(query.q || '').toLowerCase().split(/\s+/).filter(Boolean)
  let hits = entries.filter(entry => (!query.category || entry.category === query.category)
    && (!query.scope || entry.scopes.includes(query.scope))
    && (!query.official || entry.official)
    && (!query.ready || !!entry.config))
  if (terms.length) {
    hits = hits.map(entry => ({ entry, score: rank(entry, terms) }))
      .filter(hit => hit.score > 0)
      .sort((a, b) => b.score - a.score)
      .map(hit => hit.entry)
  }
  const offset = Math.max(0, Number(query.offset) || 0)
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 60))
  return { total: hits.length, entries: hits.slice(offset, offset + limit) }
}

export function mcpDirectoryCategories(entries) {
  const counts = new Map()
  for (const entry of entries) counts.set(entry.category, (counts.get(entry.category) || 0) + 1)
  return [...counts].map(([name, count]) => ({ name, count }))
}

/** A server name Hermes accepts, from a list name like "owner/repo-mcp" or "@scope/pkg". */
export function directoryServerName(name) {
  const last = String(name).split('/').filter(Boolean).pop() || String(name)
  return last.toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').replace(/-mcp(-server)?$|^mcp-(server-)?/g, '') || 'server'
}

export const SERVER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

/**
 * What Hermes is asked when the person picks "Set up with Hermes": read the README, then
 * add the server with its config tools. Nothing is sent until the person presses Send.
 */
export function directorySetupPrompt(entry) {
  return [
    `Set up the MCP server "${entry.name}" for me: ${entry.url}`,
    entry.description ? `What it does: ${entry.description}` : '',
    entry.install ? `The list says it installs with: ${entry.install}` : '',
    'Read its README first. Tell me what it needs (API keys, an app running, Docker) and what it can do on my machine, and ask me before you install or run anything.',
    'Then add it to my Hermes MCP servers with `hermes mcp add` (or by editing mcp_servers in config.yaml), with secrets in .env only, and test that its tools load.',
  ].filter(Boolean).join('\n\n')
}
