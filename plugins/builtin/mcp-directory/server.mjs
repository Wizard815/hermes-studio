import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CACHE_TTL_MS, MCP_DIRECTORY_SOURCE, MCP_RECOMMENDED, SERVER_NAME_RE,
  mcpDirectoryCategories, parseMcpDirectory, searchMcpDirectory,
} from './directory.mjs'

/**
 * MCP Directory (docs/homelab-plugins.md#mcp-directory). The list is fetched from GitHub,
 * cached for a day in the plugin's data folder and searched here. Nothing is installed
 * from the list without the person's click: Add posts to Studio's own MCP route as the
 * person who clicked, so only a super admin can add.
 */

async function download() {
  const res = await fetch(MCP_DIRECTORY_SOURCE.raw, { signal: AbortSignal.timeout(30_000), headers: { 'User-Agent': 'hermes-studio-mcp-directory' } })
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  const text = await res.text()
  if (!text.includes('Server Implementations')) throw new Error('The list did not look like awesome-mcp-servers')
  return text
}

/** The list, from memory, the day-old cache, or GitHub. A failed download falls back to any cache. */
export function createDirectory({ dataDir, fetcher = download, now = Date.now, log = console }) {
  let memo = null
  const file = join(dataDir, 'awesome-mcp-servers.md')
  return async function load(refresh = false) {
    if (memo && !refresh && now() - memo.at < CACHE_TTL_MS) return memo
    const cached = await stat(file).then(s => s.mtimeMs, () => 0)
    let text = ''
    let fetchedAt = cached ? new Date(cached).toISOString() : ''
    if (!refresh && cached && now() - cached < CACHE_TTL_MS) {
      text = await readFile(file, 'utf8')
    } else {
      try {
        text = await fetcher()
        await mkdir(dataDir, { recursive: true })
        await writeFile(file, text, 'utf8')
        fetchedAt = new Date(now()).toISOString()
      } catch (err) {
        if (!cached) throw new Error(`Could not download the MCP list from GitHub: ${err?.message || err}`)
        log.warn?.(`[mcp-directory] download failed, using the cached list: ${err?.message || err}`)
        text = await readFile(file, 'utf8')
      }
    }
    memo = { at: now(), fetchedAt, entries: parseMcpDirectory(text) }
    return memo
  }
}

const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : ''

export async function directoryPage(load, input = {}) {
  const list = await load(input.refresh === true)
  return {
    source: MCP_DIRECTORY_SOURCE,
    fetchedAt: list.fetchedAt,
    recommended: MCP_RECOMMENDED,
    categories: mcpDirectoryCategories(list.entries),
    ...searchMcpDirectory(list.entries, {
      q: text(input.q, 200), category: text(input.category, 200), scope: ['local', 'cloud', 'embedded'].includes(input.scope) ? input.scope : '',
      official: input.official === true, ready: input.ready === true, offset: Number(input.offset) || 0, limit: Number(input.limit) || 60,
    }),
  }
}

/** Only a config the list or the recommended set gave: a plain command and its argument words. */
export function cleanAddInput(input) {
  const name = String(input?.name || '').trim()
  if (!SERVER_NAME_RE.test(name)) throw new Error('Use lowercase letters, digits, - or _ for the server name (64 at most).')
  const command = String(input?.config?.command || '')
  const args = Array.isArray(input?.config?.args) ? input.config.args.map(String) : null
  if (!['npx', 'uvx', 'tokensave'].includes(command) || !args || args.length > 20 || args.some(arg => arg.length > 200 || /[|&;<>$`\n]/.test(arg))) {
    throw new Error('That server has no ready config. Use "Set up with Hermes" instead.')
  }
  return { name, config: { command, args } }
}

export function apply(ctx) {
  const load = createDirectory({ dataDir: ctx.paths.dataDir, log: ctx.log })

  ctx.extensions.rpc.register('search', input => directoryPage(load, input || {}))

  ctx.extensions.rpc.register('servers', async (_, run) => {
    try {
      const result = await run.host.request('/api/hermes/mcp/servers')
      return { names: (result?.servers || []).map(server => server.name) }
    } catch { return { names: [] } }
  })

  ctx.extensions.rpc.register('add', async (input, run) => {
    const body = cleanAddInput(input)
    const result = await run.host.request('/api/hermes/mcp/servers', { method: 'POST', body })
    if (result?.error || result?.ok === false) throw new Error(result?.error || 'Hermes did not add the server')
    return { ok: true, name: body.name }
  })

  ctx.extensions.tools.register({
    name: 'search',
    description: 'Search the community list of MCP servers (awesome-mcp-servers) and the homelab\'s recommended servers. Read-only: it never installs anything. Returns name, link, category, description and an install line when the list gives one.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Words to look for, e.g. "postgres" or "home assistant"', maxLength: 200 },
        scope: { type: 'string', enum: ['', 'local', 'cloud', 'embedded'], description: 'Only servers that run locally, in the cloud, or on embedded devices' },
        official: { type: 'boolean', description: 'Only servers the list marks as official' },
        limit: { type: 'integer', minimum: 1, maximum: 30, description: 'How many to return (default 10)' },
      },
      additionalProperties: false,
    },
    async execute(input) {
      const page = await directoryPage(load, { ...input, limit: Math.min(30, Number(input?.limit) || 10) })
      const q = String(input?.q || '').toLowerCase()
      const recommended = MCP_RECOMMENDED.filter(item => !q || `${item.title} ${item.description}`.toLowerCase().includes(q))
      const data = {
        total: page.total,
        recommended: recommended.map(({ name, url, description, needs }) => ({ name, url, description, needs })),
        entries: page.entries.map(({ name, url, category, description, install, official }) => ({ name, url, category, description, install, official })),
      }
      return { ok: true, content: JSON.stringify(data), data }
    },
  })
}
