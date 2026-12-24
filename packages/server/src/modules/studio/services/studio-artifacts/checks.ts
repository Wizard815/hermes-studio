import { transform } from 'sucrase'
import {
  ARTIFACT_LIMITS, checkInfo, isPaper, mustChecks, parseJson,
  type ArtifactType, type CheckResult,
} from '../../../../../../shared/artifacts'
import { BINDING_ROOTS, mendBindings, sanitizeCustom } from '../../../../../../shared/widget-layout'
import { sanitizeWidgetDraft } from '../../../../../../shared/widgets'
import { paperChecks } from './paper'

/**
 * The checks an artifact's answer must pass (docs/artifacts.md). They are
 * code, never a model: `must` checks block a save, `should` checks warn.
 * React code is compiled here (sucrase) and never run on the server; the
 * browser runs it in a sealed frame.
 */

export interface CheckOutcome {
  results: CheckResult[]
  /** React: the compiled script the preview runs. Widget: the checked widget JSON. Document, diagram, slides: HTML. */
  compiled: string
  passed: boolean
}

export interface CheckExtras { feeds?: string[]; links?: string[] }

const result = (id: string, ok: boolean, detail = ''): CheckResult => ({ id, level: checkInfo(id)?.level ?? 'should', ok, detail })

/** Comments and string contents blanked, so `// fetch(` in a comment doesn't count but code does. */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
}

const SEALED: Array<[RegExp, string]> = [
  [/\bfetch\s*\(/, 'fetch()'],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bWebSocket\b/, 'WebSocket'],
  [/\bEventSource\b/, 'EventSource'],
  [/\bsendBeacon\b/, 'navigator.sendBeacon'],
  [/\bimport\s*\(/, 'import()'],
  [/\beval\s*\(/, 'eval()'],
  [/\bnew\s+Function\s*\(/, 'new Function()'],
  [/\b(?:localStorage|sessionStorage|indexedDB)\b/, 'browser storage'],
  [/\bdocument\s*\.\s*cookie\b/, 'document.cookie'],
  [/<\s*(?:script|iframe|frame|object|embed)\b/i, 'a script, iframe or embed tag'],
  [/\bwindow\s*\.\s*(?:parent|top|opener)\b|\bparent\s*\.\s*postMessage\b/, 'reaching outside the frame'],
  [/\bdangerouslySetInnerHTML\b/, 'dangerouslySetInnerHTML'],
]

function reactChecks(code: string, type: ArtifactType): CheckOutcome {
  const results: CheckResult[] = []
  const bytes = Buffer.byteLength(code, 'utf8')
  results.push(result('size', bytes <= ARTIFACT_LIMITS.content, bytes <= ARTIFACT_LIMITS.content ? `${Math.ceil(bytes / 1000)} KB` : `${Math.ceil(bytes / 1000)} KB is too big; keep it under ${ARTIFACT_LIMITS.content / 1000} KB.`))
  let compiled = ''
  try {
    compiled = transform(code, { transforms: ['jsx', 'typescript', 'imports'], production: true, filePath: 'App.tsx' }).code
    results.push(result('compiles', true))
  } catch (error) {
    results.push(result('compiles', false, `It does not compile: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`))
  }
  const plain = codeOnly(code)
  const hasApp = /\bexport\s+default\b/.test(plain) || /\b(?:function|const|let|class)\s+App\b/.test(plain)
  results.push(result('has-app', hasApp, hasApp ? '' : 'Export the component: export default function App({ data }) { ... }'))
  const imports = [...plain.matchAll(/\b(?:import\s+(?:[^'"]*?\s+from\s+)?|require\s*\(\s*)['"]([^'"]+)['"]/g)].map(m => m[1])
  const outside = [...new Set(imports.filter(name => name !== 'react'))]
  results.push(result('imports', !outside.length, outside.length ? `Only "react" can be imported; remove ${outside.map(n => `"${n}"`).join(', ')}.` : ''))
  const found = SEALED.filter(([pattern]) => pattern.test(plain)).map(([, what]) => what)
  results.push(result('sealed', !found.length, found.length ? `The preview has no ${found.join(', ')}; remove it. Keep state in useState and read data from the data prop.` : ''))

  for (const id of type.checks) {
    if (id === 'uses-data') {
      const ok = /\bdata\b/.test(plain)
      results.push(result(id, ok, ok ? '' : 'Read the numbers from the data prop: export default function App({ data }).'))
    } else if (id === 'alt-text') {
      const imgs = [...code.matchAll(/<img\b[^>]*>/gi)].map(m => m[0])
      const missing = imgs.filter(tag => !/\balt\s*=/.test(tag)).length
      results.push(result(id, !missing, missing ? `${missing} <img> without alt text.` : ''))
    } else if (id === 'no-filler') {
      const hit = /lorem ipsum|\bTODO\b|placeholder text|your text here/i.exec(code)
      results.push(result(id, !hit, hit ? `Replace "${hit[0]}" with real words from the data.` : ''))
    } else if (id === 'local-files') {
      const hit = /(?:\bsrc\s*=\s*\{?\s*['"`]|url\(\s*['"]?|@import\s+['"]?)https?:\/\//i.exec(code)
      results.push(result(id, !hit, hit ? 'Pictures and fonts from the internet do not load in the preview; draw them with CSS or SVG, or use a data: URL.' : ''))
    }
  }
  const passed = results.every(r => r.ok || r.level !== 'must')
  return { results, compiled: passed ? compiled : '', passed }
}

function countNodes(node: unknown): number {
  if (!node || typeof node !== 'object') return 0
  const kids = (node as { children?: unknown }).children
  return 1 + (Array.isArray(kids) ? kids.reduce((sum: number, kid) => sum + countNodes(kid), 0) : 0)
}

function rawLayout(value: unknown): unknown {
  const input = (value && typeof value === 'object' ? value : {}) as Record<string, any>
  return input.custom?.layout ?? input.layout
}

/** Read from what the model wrote, not the checked copy: the check already took unknown bindings out. */
function bindingProblems(layout: unknown, feeds: string[], links: string[]): string[] {
  const problems = new Set<string>()
  const walk = (n: Record<string, unknown>) => {
    for (const raw of [n.text, n.value, n.max, n.values, n.to, n.item, n.source]) {
      if (typeof raw !== 'string' || !raw) continue
      // The check mends {{sensor.x.state}} into {{ha.sensor.x.state}}; that is fine.
      const text = mendBindings(raw)
      if ((text.match(/\{\{/g) || []).length !== (text.match(/\}\}/g) || []).length) problems.add(`"${text.slice(0, 40)}" has unmatched {{ }}`)
      for (const m of text.matchAll(/\{\{\s*([^}|\s]+)/g)) {
        const root = m[1].split('.')[0]
        if (!(BINDING_ROOTS as readonly string[]).includes(root)) problems.add(`{{${m[1]}}} starts with an unknown name`)
      }
      for (const m of text.matchAll(/\b(?:feed|history)\.([a-z][a-z0-9_]*)/g)) {
        if (!feeds.includes(m[1])) problems.add(`there is no house feed "${m[1]}"${feeds.length ? ` (feeds: ${feeds.join(', ')})` : ' (no feeds are set up)'}`)
      }
    }
    const action = n.action as { do?: unknown; link?: unknown } | undefined
    if (action?.do === 'link' && !links.includes(String(action.link ?? '').trim().toLowerCase())) {
      problems.add(`there is no link "${String(action.link ?? '').slice(0, 40)}"${links.length ? ` (links: ${links.join(', ')})` : ' (no links are set up)'}`)
    }
    if (Array.isArray(n.children)) n.children.forEach(kid => kid && typeof kid === 'object' && walk(kid as Record<string, unknown>))
  }
  if (layout && typeof layout === 'object') walk(layout as Record<string, unknown>)
  return [...problems].slice(0, 6)
}

function widgetChecks(content: string, type: ArtifactType, extras: CheckExtras): CheckOutcome {
  const results: CheckResult[] = []
  const parsed = parseJson(content)
  if (!parsed.ok) {
    results.push(result('widget-valid', false, `It is not JSON: ${parsed.error}`))
    return { results, compiled: '', passed: false }
  }
  const input = (parsed.value && typeof parsed.value === 'object' ? parsed.value : {}) as Record<string, any>
  const draft = sanitizeWidgetDraft({ ...input, kind: 'custom' })
  const custom = draft.kind === 'custom' ? draft.custom : sanitizeCustom(input)
  if (!custom) {
    results.push(result('widget-valid', false, 'No layout the phone can draw: give {"custom": {"layout": {"type": "column", "children": [...]}}}.'))
    return { results, compiled: '', passed: false }
  }
  results.push(result('widget-valid', true))
  for (const id of type.checks) {
    if (id === 'widget-kept') {
      const before = countNodes(rawLayout(parsed.value))
      const after = countNodes(custom.layout)
      results.push(result(id, before <= after, before > after ? `${before - after} of ${before} pieces were dropped (unknown types, sources or actions). Use only the listed ones.` : ''))
    } else if (id === 'widget-bindings') {
      const problems = bindingProblems(rawLayout(parsed.value), extras.feeds || [], extras.links || [])
      results.push(result(id, !problems.length, problems.join('; ')))
    }
  }
  return { results, compiled: JSON.stringify({ ...draft, kind: 'custom', custom }), passed: true }
}

/** Runs the type's checks on an answer. The order is the must checks, then the type's own. */
export async function checkArtifact(content: string, type: ArtifactType, extras: CheckExtras = {}): Promise<CheckOutcome> {
  const outcome = isPaper(type.stack) ? await paperChecks(content, type)
    : type.stack === 'widget' ? widgetChecks(content, type, extras) : reactChecks(content, type)
  const order = [...mustChecks(type.stack), ...type.checks]
  outcome.results.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  return outcome
}
