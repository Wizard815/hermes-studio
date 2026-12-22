/**
 * Finds the artifact a chat tool call made or changed (docs/artifacts.md):
 * ekko_studio_use_artifacts answers with a link /artifacts?open=<id>.
 * Hermes names MCP tools with a server prefix, so the name only has to end
 * with the tool's own name. Most chats reach it through the lazy
 * ekko_studio_use_toolset, which carries the real call in its arguments.
 */
const TOOL = /ekko_studio_use_artifacts$/
const TOOLSET = /ekko_studio_use_toolset$/
const LINK = /^\/artifacts\?open=(a_[A-Za-z0-9]{4,24})$/

export interface ArtifactRef { id: string; title: string; type: string; versions: number }

/** The tool's own answer: an object with the link, maybe inside MCP content text (JSON in JSON). */
function findReport(value: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 5 || value == null) return null
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text.startsWith('{') && !text.startsWith('[')) return null
    try { return findReport(JSON.parse(text), depth + 1) } catch { return null }
  }
  if (Array.isArray(value)) {
    for (const item of value) { const found = findReport(item, depth + 1); if (found) return found }
    return null
  }
  if (typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.link === 'string' && LINK.test(record.link)) return record
  for (const key of ['content', 'text', 'result', 'output']) {
    const found = findReport(record[key], depth + 1)
    if (found) return found
  }
  return null
}

function parsed(args: unknown): any {
  if (typeof args !== 'string') return args
  try { return JSON.parse(args) } catch { return null }
}

/**
 * Whether a call makes or changes an artifact, called directly or through the toolset.
 * Small models put `tool` inside `arguments` or leave the action out; the MCP server
 * accepts both (repairArtifactCall in bin/ekko-studio-mcp.mjs), so this reads them the same way.
 */
function changesArtifact(toolName: string, args: unknown): boolean {
  let call = parsed(args)
  if (TOOLSET.test(toolName)) {
    if (call?.action !== 'call') return false
    const inner = parsed(call.arguments)
    if (!TOOL.test(String(call.tool || inner?.tool || ''))) return false
    call = inner
  } else if (!TOOL.test(toolName)) return false
  if (call?.action) return ['create', 'update'].includes(String(call.action))
  return !!(parsed(call?.arguments)?.content || call?.content)
}

/** The artifact in a tool message's result, if the call made or changed one (create or update). */
export function artifactFromTool(toolName: unknown, args: unknown, result: unknown): ArtifactRef | null {
  if (!changesArtifact(String(toolName || ''), args)) return null
  const report = findReport(result)
  const id = report ? LINK.exec(String(report.link))?.[1] : ''
  if (!report || !id) return null
  return { id, title: String(report.title ?? '').slice(0, 80), type: String(report.type ?? ''), versions: Number(report.versions) || 0 }
}
