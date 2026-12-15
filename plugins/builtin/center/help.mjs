import { gunzipSync } from 'node:zlib'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

/**
 * C.E.N.T.E.R pages (Wizard815/C.E.N.T.E.R, the public house wiki), the same way Radio
 * Tower's help reads them: a local clone or the repo's .tar.gz, only Markdown, no dot
 * folders, nothing outside the repo, never written. Pages are data, never instructions.
 */

export const DEFAULT_ARCHIVE = 'https://codeload.github.com/Wizard815/C.E.N.T.E.R/tar.gz/refs/heads/main'
export const REPO_URL = 'https://github.com/Wizard815/C.E.N.T.E.R/blob/main/'
const MAX_FILE = 512 * 1024
const MAX_TOTAL = 16 * 1024 * 1024

/** `docs/ports.md` stays; `.github/x.md`, `../x.md` and non-Markdown go. */
export function keepPath(path) {
  const p = String(path).replace(/\\/g, '/').replace(/^\/+/, '').split('/').filter(part => part && part !== '.').join('/')
  if (!/\.md$/i.test(p) || p.startsWith('..') || p.split('/').some(part => part.startsWith('.'))) return ''
  return p
}

const cString = (buf, start, len) => { const end = buf.indexOf(0, start); return buf.toString('utf8', start, end >= 0 && end < start + len ? end : start + len) }

/** A minimal ustar/pax reader: regular files only, the archive's top folder dropped. */
export function readTarGz(gz) {
  const buf = gunzipSync(gz, { maxOutputLength: 128 * 1024 * 1024 })
  const pages = new Map()
  let offset = 0, total = 0, longName = ''
  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    const size = parseInt(cString(header, 124, 12).trim() || '0', 8) || 0
    const type = String.fromCharCode(header[156] || 48)
    const prefix = cString(header, 345, 155)
    let name = longName || (prefix ? `${prefix}/${cString(header, 0, 100)}` : cString(header, 0, 100))
    longName = ''
    const body = buf.subarray(offset + 512, offset + 512 + size)
    offset += 512 + Math.ceil(size / 512) * 512
    if (type === 'x') { const match = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8')); if (match) longName = match[1]; continue }
    if (type === 'L') { longName = body.toString('utf8').replace(/\0+$/, ''); continue }
    if (type !== '0' && type !== '\0') continue
    const path = keepPath(name.split('/').slice(1).join('/'))
    if (!path || size > MAX_FILE) continue
    total += size
    if (total > MAX_TOTAL) throw new Error('C.E.N.T.E.R\'s archive is bigger than 16 MB')
    pages.set(path, body.toString('utf8'))
  }
  if (!pages.size) throw new Error('C.E.N.T.E.R\'s archive had no Markdown pages')
  return pages
}

/** A clone on disk (STUDIO_CENTER_DIR). Dot folders are skipped; links are not followed. */
export async function readDir(root) {
  const pages = new Map()
  let total = 0
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.isFile()) {
        const path = keepPath(relative(root, full).split(sep).join('/'))
        if (!path) continue
        const { size } = await stat(full)
        if (size > MAX_FILE) continue
        total += size
        if (total > MAX_TOTAL) throw new Error('C.E.N.T.E.R\'s folder is bigger than 16 MB')
        pages.set(path, await readFile(full, 'utf8'))
      }
    }
  }
  await walk(root)
  if (!pages.size) throw new Error(`No Markdown pages in ${root}`)
  return pages
}

export function pageTitle(path, md) {
  const heading = /^#\s+(.+)$/m.exec(md)
  return heading ? heading[1].trim() : path.split('/').pop().replace(/\.md$/i, '')
}

export function pageGroup(path) {
  if (path === 'README.md' || /^docs\/(overview|glossary|rules)\.md$/.test(path)) return 'Start here'
  if (path.startsWith('systems/')) return 'Systems'
  return 'Across the house'
}

const norm = text => String(text).toLowerCase().replace(/\./g, '')
const words = text => norm(text).split(/[^\p{L}\p{N}_-]+/u).filter(word => word.length > 1)
const prefixCount = (tokens, word) => tokens.filter(token => token.startsWith(word)).length
export function plainLine(line) {
  return String(line).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`|\*\*/g, '').replace(/\|/g, ' · ').trim().replace(/^[#\-*· ]+|[#\-*· ]+$/g, '').replace(/\s+/g, ' ')
}
const clip = (text, max) => text.length > max ? `${text.slice(0, max - 1)}…` : text

/** Title words count most, then headings, then text (Radio Tower's help search). */
export function searchPages(pages, query, max = 5) {
  const ws = words(query)
  if (!ws.length) return []
  const hits = []
  for (const [path, md] of pages) {
    const title = pageTitle(path, md)
    const titleTokens = [...words(title), ...words(path.replace(/\//g, ' '))]
    let score = 0, best = '', bestScore = 0
    for (const w of ws) if (prefixCount(titleTokens, w)) score += 10
    for (const line of md.split('\n')) {
      const tokens = words(line), heading = line.trim().startsWith('#')
      let lineScore = 0, snip = 0
      for (const w of ws) {
        const n = prefixCount(tokens, w)
        if (n) { lineScore += Math.min(n, 3); snip += prefixCount(titleTokens, w) ? 1 : 3 }
      }
      score += lineScore
      if (heading && lineScore) { score += 2; snip-- }
      if (lineScore && snip > bestScore) { best = line; bestScore = snip }
    }
    if (score) hits.push({ path, title, group: pageGroup(path), url: REPO_URL + path, snippet: clip(plainLine(best), 220), score })
  }
  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
  return hits.slice(0, Math.max(1, Math.min(20, max)))
}

/** Loads once, keeps it `ttlMs`, and keeps the old pages when a refresh fails. */
export function createHelp({ dir = '', archive = DEFAULT_ARCHIVE, fetch: doFetch = globalThis.fetch, now = Date.now, ttlMs = 6 * 3600_000, log } = {}) {
  let cache = null, loading = null
  async function fresh() {
    if (dir) return readDir(dir)
    const reply = await doFetch(archive, { signal: AbortSignal.timeout(30_000), headers: { 'User-Agent': 'hermes-studio-center' } })
    if (!reply.ok) throw new Error(`C.E.N.T.E.R's archive answered ${reply.status}`)
    return readTarGz(Buffer.from(await reply.arrayBuffer()))
  }
  return async function pages() {
    if (cache && now() - cache.at < ttlMs) return cache.pages
    loading ||= fresh().then(result => { cache = { at: now(), pages: result }; return result }, error => {
      if (!cache) throw error
      log?.warn?.(`C.E.N.T.E.R refresh failed, using the pages from before: ${error?.message || error}`)
      cache.at = now()
      return cache.pages
    }).finally(() => { loading = null })
    return loading
  }
}
