/**
 * Which pull requests a chat opened, read from its tool calls and their output,
 * never from what the agent wrote in prose: a chat that only mentions someone
 * else's pull request must not list it (docs/chat-prs.md).
 */

export interface ToolCallInfo { name: string; arguments: unknown }

/** A pull request page on GitHub, Forgejo/Gitea or GitLab. API addresses don't count. */
const PR_PAGE = /https?:\/\/(?!api\.)[^\s"'<>\\()[\]{}]+?\/(?:pull|pulls|merge_requests)\/\d+/g

/** The command starts a line or follows ; & | ( then do, maybe after VAR=value. */
const AT_COMMAND = String.raw`(?:^|[;&|(\n]|\bthen\b|\bdo\b)\s*(?:[A-Za-z_]\w*=\S*\s+)*`
const GH_CREATE = new RegExp(`${AT_COMMAND}gh\\s+pr\\s+create\\b`)
const FORGE_CREATE = /\bforge\.py['"]?(?:\s+--?[\w-]+(?:[= ](?!pr\b)\S+)?)*\s+pr\s+create\b/
const PULLS_PATH = /repos\/[^\s'"/]+\/[^\s'"/]+\/pulls(?=['"\s?]|$)/
const POSTS = /(?:-X\s*|--method[= ])['"]?POST\b|(?:^|\s)(?:-f|-F|--field|--raw-field|--input|-d|--data(?:-raw|-binary)?|--json)(?=[\s='"]|$)/
const GETS = /(?:-X\s*|--method[= ])['"]?GET\b|\s(?:-G|--get)(?=\s|$)/

/** Argument names agents use for a shell command (terminal, Bash, shell, exec_command). */
const COMMAND_KEYS = ['command', 'cmd', 'script', 'code', 'input']

export function commandText(value: unknown): string {
  let args = value
  if (typeof args === 'string') {
    try { args = JSON.parse(args) } catch { return args as string }
  }
  if (typeof args === 'string') return args
  if (!args || typeof args !== 'object') return ''
  for (const key of COMMAND_KEYS) {
    const found = (args as Record<string, unknown>)[key]
    if (typeof found === 'string') return found
    // ["bash", "-lc", "gh pr create …"]
    if (Array.isArray(found)) return found.map(String).join('\n')
  }
  return ''
}

export function createsPr(call: ToolCallInfo): boolean {
  if (/create_?(?:pull_?request|merge_?request)$/i.test(call.name)) return true
  const command = commandText(call.arguments)
  if (!command) return false
  if (GH_CREATE.test(command) || FORGE_CREATE.test(command)) return true
  return /\b(?:gh\s+api|curl)\b/.test(command) && PULLS_PATH.test(command) && POSTS.test(command) && !GETS.test(command)
}

/** A link without what follows the number (/files, ?query, #comment), host in lower case. */
export function canonicalPr(value: unknown): string {
  const match = /^https?:\/\/[^\s?#"'<>]+?\/(?:pull|pulls|merge_requests)\/\d+/.exec(String(value ?? '').trim())
  if (!match) return ''
  try {
    const url = new URL(match[0])
    if (url.username || url.password) return ''
    return `${url.protocol}//${url.host}${url.pathname}`.slice(0, 600)
  } catch {
    return ''
  }
}

/** The pull request a creating call's output names, else ''. */
export function createdPr(output: string): string {
  const text = output.replace(/\\\//g, '/')
  // An API answer names its own page in html_url; other links in it (the body) aren't ours.
  for (const match of text.matchAll(/\\?"(?:html_url|url)\\?"\s*:\s*\\?"(https?:\/\/[^"\\\s]+)/g)) {
    if (/\/(?:pull|pulls|merge_requests)\/\d+$/.test(match[1]) && !/\/api\/|\/\/api\./.test(match[1])) return canonicalPr(match[1])
  }
  // Plain output (gh pr create) ends with the new link.
  const links = (text.match(PR_PAGE) || []).filter(link => !link.includes('/api/'))
  return canonicalPr(links.at(-1))
}
