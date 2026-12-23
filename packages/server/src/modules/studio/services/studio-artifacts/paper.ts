import MarkdownIt from 'markdown-it'
import {
  ARTIFACT_LIMITS, checkInfo, type ArtifactType, type CheckResult, type PaperStack,
} from '../../../../../../shared/artifacts'
import { DIAGRAM_CLASS } from '../../../../../../shared/artifact-paper'
import type { CheckOutcome } from './checks'

/**
 * Documents, diagrams and slides (docs/artifacts.md): text the server turns
 * into HTML. Raw HTML in the text stays text, links are only http(s), mailto
 * or #sections, and every Mermaid diagram must parse before a save, so the
 * chat hears about a broken one at once instead of after someone opens it.
 */

const md = new MarkdownIt({ html: false, linkify: true, breaks: false })
md.validateLink = url => /^(?:https?:|mailto:|#)/i.test(url.trim()) || /^data:image\/(?:png|jpeg|gif|webp);/i.test(url.trim())
const { escapeHtml } = md.utils

const diagramBox = (source: string) => `<figure class="${DIAGRAM_CLASS}"><pre>${escapeHtml(source)}</pre></figure>\n`
const isMermaid = (info: string) => /^mermaid\b/i.test(info.trim())
const slug = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60)

const plainFence = md.renderer.rules.fence!
md.renderer.rules.fence = (tokens, i, options, env, self) =>
  isMermaid(tokens[i].info) ? diagramBox(tokens[i].content) : plainFence(tokens, i, options, env, self)
md.renderer.rules.heading_open = (tokens, i, options, _env, self) => {
  // Not "studio-...": a heading must never take the id of the page's own buttons.
  const id = slug(tokens[i + 1]?.content || '')
  if (id && !id.startsWith('studio-')) tokens[i].attrSet('id', id)
  return self.renderToken(tokens, i, options)
}
md.renderer.rules.link_open = (tokens, i, options, _env, self) => {
  if (!String(tokens[i].attrGet('href')).startsWith('#')) {
    tokens[i].attrSet('target', '_blank')
    tokens[i].attrSet('rel', 'noopener noreferrer')
  }
  return self.renderToken(tokens, i, options)
}
md.renderer.rules.image = (tokens, i) => {
  const src = String(tokens[i].attrGet('src'))
  const alt = escapeHtml(tokens[i].content)
  return src.startsWith('data:') ? `<img src="${escapeHtml(src)}" alt="${alt}">` : `<em>[picture: ${alt || 'no description'}]</em>`
}
md.renderer.rules.table_open = () => '<div class="table"><table>\n'
md.renderer.rules.table_close = () => '</table></div>\n'
/** "- [ ] a" and "- [x] b" become checklist boxes. */
md.core.ruler.after('inline', 'tasks', state => {
  state.tokens.forEach((token, i) => {
    const first = token.children?.[0]
    if (token.type !== 'inline' || first?.type !== 'text' || state.tokens[i - 2]?.type !== 'list_item_open') return
    const box = /^\[([ xX])\]\s+/.exec(first.content)
    if (!box) return
    first.content = `${box[1] === ' ' ? '\u2610' : '\u2611'} ${first.content.slice(box[0].length)}`
    state.tokens[i - 2].attrJoin('class', 'is-task')
  })
})

/** Models often wrap the whole answer in one code block, or add front matter: neither is part of it. */
export function unwrap(content: string, stack: PaperStack): string {
  let text = content.replace(/^\uFEFF/, '').trim()
  const fence = (stack === 'diagram' ? /^(`{3,})(?:mermaid)?[ \t]*\n([\s\S]*?)\n\1$/i : /^(`{3,})(?:markdown|md)[ \t]*\n([\s\S]*)\n\1$/i).exec(text)
  if (fence) text = fence[2].trim()
  if (stack !== 'diagram') text = text.replace(/^---\n(?:[A-Za-z_][\w-]*:[^\n]*\n)+---\n/, '').trim()
  return `${text}\n`
}

/** The deck's slides: split at a line with only ---, but not inside a code block. */
export function splitSlides(text: string): string[] {
  const slides: string[][] = [[]]
  let fence = ''
  for (const line of text.split('\n')) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (mark && !fence) fence = mark[1]
    else if (mark && fence && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = ''
    if (!fence && /^ {0,3}---+\s*$/.test(line)) slides.push([])
    // A blank line first, or "text\n---" would have been a heading in Markdown; here --- is always a new slide.
    else slides.at(-1)!.push(line)
  }
  return slides.map(lines => lines.join('\n').trim()).filter(Boolean)
}

const diagramsIn = (text: string) => md.parse(text, {}).filter(t => t.type === 'fence' && isMermaid(t.info)).map(t => t.content)

type Mermaid = { parse: (text: string) => Promise<unknown> }
let loading: Promise<Mermaid> | null = null
/** Mermaid's parser alone, loaded on the first diagram. It needs no page: only its label cleaner does, and nothing is drawn here. */
function mermaid(): Promise<Mermaid> {
  return loading ??= (async () => {
    const purify = (await import('dompurify')).default as unknown as Record<string, unknown>
    purify.addHook ??= () => {}
    purify.sanitize ??= (text: unknown) => String(text)
    const found = (await import('mermaid')).default
    found.initialize({ startOnLoad: false, securityLevel: 'strict', maxTextSize: ARTIFACT_LIMITS.content })
    return found
  })().catch(error => { loading = null; throw error })
}

/** Why a diagram doesn't parse, in words, or ''. */
async function diagramProblem(source: string): Promise<string> {
  try { await (await mermaid()).parse(source); return '' } catch (error) {
    const why = (error instanceof Error ? error.message : String(error)).replace(/\s*\n\s*/g, ' ').replace(/-{4,}\^/g, '').slice(0, 260)
    const brackets = /[[({|][^"\]\n]*[()][^"\]\n]*[\])}|]/.test(source) || /subgraph [^"\n[]*\(/.test(source)
    return `${why}${brackets ? ' Put labels with brackets in double quotes: id["Argos (:8081)"], subgraph pi["Pi (Atlas)"].' : ''}`
  }
}

const words = (text: string) => text.replace(/(`{3,})[\s\S]*?\1/g, ' ').replace(/[#*_>|`-]+/g, ' ').split(/\s+/).filter(Boolean).length

/** React or HTML outside its code blocks: what a model writes when it made a dashboard before and skips this type's rules. */
function looksLikeCode(text: string): boolean {
  const plain = text.replace(/^( {0,3})(`{3,}|~{3,})[\s\S]*?^ {0,3}\2[^\S\n]*$/gm, '')
  return /^\s*(?:import\s[^\n]*\bfrom\s*['"]|export\s+default\b)/m.test(plain) || /^\s*<(?:!doctype|html|body|section|div|main)\b/i.test(plain)
}
const SHAPE: Record<PaperStack, string> = {
  doc: '# Title\n\nOne paragraph.\n\n## A section\n\n- a point',
  slides: '# Title\n\nOne line under it\n\n---\n\n## What this slide says\n\n- a point\n\n---\n\n## The next one\n\n```mermaid\nflowchart LR\n  a["Phone"] --> b["House AI"]\n```',
  diagram: 'flowchart TD\n  a["Phone"] -->|"asks"| b["House AI"]',
}

export async function paperChecks(content: string, type: ArtifactType): Promise<CheckOutcome> {
  const stack = type.stack as PaperStack
  const text = unwrap(content, stack)
  const results: CheckResult[] = []
  const add = (id: string, ok: boolean, detail = '') => results.push({ id, level: checkInfo(id)?.level ?? 'should', ok, detail: ok ? '' : detail })

  const kb = Math.ceil(Buffer.byteLength(text, 'utf8') / 1000)
  add('size', kb <= ARTIFACT_LIMITS.content / 1000, `${kb} KB is too big; keep it under ${ARTIFACT_LIMITS.content / 1000} KB.`)
  const slides = stack === 'slides' ? splitSlides(text) : []
  if (stack !== 'diagram') add('has-text', !!(stack === 'slides' ? slides.length : text.trim()), 'It is empty: write the text in Markdown.')
  if (stack !== 'diagram') add('is-text', !looksLikeCode(text), `This is React or HTML, but ${type.id} is plain Markdown and Studio draws it. Write it like this:\n\n${SHAPE[stack]}\n\n`)
  if (stack === 'slides') add('slide-count', slides.length <= ARTIFACT_LIMITS.slides, `${slides.length} slides; keep it to ${ARTIFACT_LIMITS.slides}.`)

  const diagrams = stack === 'diagram' ? [text] : stack === 'slides' ? slides.flatMap(diagramsIn) : diagramsIn(text)
  const problems: string[] = []
  for (const [i, source] of diagrams.entries()) {
    const why = await diagramProblem(source)
    if (why) problems.push(`${stack === 'diagram' ? 'The diagram' : `Diagram ${i + 1}`} does not parse: ${why}`)
  }
  add('diagrams', !problems.length, problems.slice(0, 3).join(' '))

  for (const id of type.checks) {
    if (id === 'title') add(id, /^#\s+\S/.test(text), 'Start with # and the title.')
    else if (id === 'no-filler') {
      const hit = /lorem ipsum|placeholder text|your text here/i.exec(text)
      add(id, !hit, `Replace "${hit?.[0]}" with real words.`)
    } else if (id === 'local-files') add(id, !/!\[[^\]]*\]\(\s*<?https?:/i.test(text), 'Pictures from the internet do not load: link to them, or draw a diagram.')
    else if (id === 'slide-titles') {
      const bare = slides.flatMap((slide, i) => /^#{1,3}\s+\S/m.test(slide) ? [] : [i + 1])
      add(id, !bare.length, `No heading on slide ${bare.join(', ')}.`)
    } else if (id === 'slide-length') {
      const long = slides.flatMap((slide, i) => words(slide) > ARTIFACT_LIMITS.slideWords ? [`${i + 1} (${words(slide)} words)`] : [])
      add(id, !long.length, `Too much text on slide ${long.join(', ')}; split it.`)
    }
  }
  const passed = results.every(r => r.ok || r.level !== 'must')
  const compiled = !passed ? '' : stack === 'diagram' ? diagramBox(text)
    : stack === 'slides' ? slides.map((slide, i) => `<section class="slide" aria-label="Slide ${i + 1}">\n${md.render(slide)}</section>`).join('\n')
      : md.render(text)
  return { results, compiled, passed }
}
