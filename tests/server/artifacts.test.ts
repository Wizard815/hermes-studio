import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { BUILT_IN_TYPES, builtInType, sanitizeType, typeBrief } from '../../packages/shared/artifacts'
import { PREVIEW_CSP, previewDocument, scriptSafe } from '../../packages/shared/artifact-preview'
import { checkArtifact } from '../../packages/server/src/modules/studio/services/studio-artifacts/checks'
import { sharedCsp, sharedPage } from '../../packages/server/src/modules/studio/services/studio-artifacts/shared-page'
import { paperDocument } from '../../packages/shared/artifact-paper'
import { ArtifactsFile } from '../../packages/server/src/modules/studio/services/studio-artifacts/store'
import { ArtifactsService } from '../../packages/server/src/modules/studio/services/studio-artifacts/service'

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

async function setup(opts: { feeds?: string[]; links?: Array<{ name: string; about: string }>; feed?: (name: string) => Promise<unknown> } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'artifacts-'))
  dirs.push(dir)
  const path = join(dir, 'artifacts.json')
  const phone: Array<{ userId: number; draft: any }> = []
  const service = new ArtifactsService({
    file: new ArtifactsFile(path),
    feeds: () => opts.feeds ?? [],
    feed: opts.feed,
    links: () => opts.links ?? [],
    addWidget: (userId, draft) => { phone.push({ userId, draft }); return { id: 'w_123456', title: String((draft as any).title) } },
  })
  return { service, path, phone }
}

const type = (id: string) => builtInType(id)!
const failed = async (content: string, id = 'react') => (await checkArtifact(content, type(id))).results.filter(r => !r.ok).map(r => r.id)

describe('Artifacts: built-in types', () => {
  it('ships every built-in type, React the default, each starter passing its own checks', async () => {
    expect(BUILT_IN_TYPES.map(t => t.id)).toEqual(['widget', 'dashboard', 'website', 'react', 'document', 'diagram', 'slides'])
    for (const t of BUILT_IN_TYPES) {
      const outcome = await checkArtifact(t.starter, t, { feeds: [] })
      expect(outcome.passed, t.id).toBe(true)
      expect(outcome.results.filter(r => !r.ok), t.id).toEqual([])
      expect(() => JSON.parse(t.sample), t.id).not.toThrow()
    }
  })

  it('the widget type tells the model the layout language', () => {
    expect(typeBrief(type('widget'), { layoutGuide: 'NODE TYPES HERE' }).rules).toContain('NODE TYPES HERE')
  })

  it('a saved type keeps only checks of its own stack', () => {
    expect(sanitizeType({ id: 'x', name: 'X', stack: 'react', rules: 'r', checks: ['uses-data', 'widget-kept', 'nope'] }).checks).toEqual(['uses-data'])
  })
})

describe('Artifacts: React checks (code, never run on the server)', () => {
  it('passes a plain component and compiles it to CommonJS for the frame', async () => {
    const outcome = await checkArtifact('import React, { useState } from "react";\nexport default function App({ data }) { const [n] = useState(1); return <p>{data.title}{n}</p> }', type('react'))
    expect(outcome.passed).toBe(true)
    expect(outcome.compiled).toContain('require(\'react\')')
    expect(outcome.compiled).not.toContain('<p>')
  })

  it('blocks code that does not compile, has no component, or imports other packages', async () => {
    expect(await failed('export default function App() { return <div> }')).toContain('compiles')
    expect(await failed('const x = 1')).toContain('has-app')
    expect(await failed('import { LineChart } from "recharts";\nexport default function App() { return <LineChart /> }')).toContain('imports')
  })

  it('blocks network, storage, eval and frames, but not the words in a comment', async () => {
    for (const code of [
      'export default function App() { fetch("/api/x"); return null }',
      'export default function App() { localStorage.setItem("a", "b"); return null }',
      'export default function App() { eval("1"); return null }',
      'export default function App() { return <iframe src="x" /> }',
      'export default function App() { new WebSocket("ws://x"); return null }',
      'export default function App() { window.parent.postMessage("x", "*"); return null }',
    ]) expect(await failed(code), code).toContain('sealed')
    expect(await failed('// no fetch() here\nexport default function App() { return null }')).not.toContain('sealed')
  })

  it('a should check only warns: the dashboard type wants the data prop', async () => {
    const outcome = await checkArtifact('export default function App() { return <p>41 GB</p> }', type('dashboard'))
    expect(outcome.passed).toBe(true)
    expect(outcome.results.find(r => r.id === 'uses-data')).toMatchObject({ ok: false, level: 'should' })
  })

  it('warns about lorem ipsum, missing alt text and pictures from the internet', async () => {
    expect(await failed('export default function App() { return <div><img src="https://x.test/a.png" /><p>Lorem ipsum</p></div> }', 'website'))
      .toEqual(expect.arrayContaining(['alt-text', 'no-filler', 'local-files']))
  })
})

describe('Artifacts: widget checks (data, reusing the Studio Own widget check)', () => {
  it('accepts a custom layout and hands back the checked widget', async () => {
    const outcome = await checkArtifact(type('widget').starter, type('widget'))
    expect(outcome.passed).toBe(true)
    expect(JSON.parse(outcome.compiled)).toMatchObject({ kind: 'custom', custom: { counters: { cups: { goal: 8 } } } })
  })

  it('refuses what is not JSON or has no layout', async () => {
    expect(await failed('{ nope', 'widget')).toEqual(['widget-valid'])
    expect(await failed('{"title": "x"}', 'widget')).toEqual(['widget-valid'])
  })

  it('says when pieces were dropped and when a binding reads something that is not there', async () => {
    const content = JSON.stringify({ custom: { layout: { type: 'column', children: [
      { type: 'text', text: '{{feed.argos.gpu}} {{temp.now}}' },
      { type: 'carousel', children: [] },
    ] } } })
    const results = (await checkArtifact(content, type('widget'), { feeds: ['house'] })).results
    expect(results.find(r => r.id === 'widget-kept')).toMatchObject({ ok: false, detail: expect.stringContaining('1 of 3 pieces') })
    const bindings = results.find(r => r.id === 'widget-bindings')!
    expect(bindings.ok).toBe(false)
    expect(bindings.detail).toContain('no house feed "argos"')
    expect(bindings.detail).toContain('{{temp.now}} starts with an unknown name')
  })
})

describe('Artifacts: the service and the chats\' tool', () => {
  it('create runs the checks, keeps a version and tells the model what failed in words', async () => {
    const { service } = await setup()
    const made = await service.run('create', { type: 'dashboard', title: 'GPUs', content: 'export default function App() { return <p>hi</p> }' }, 7, 'chat-1')
    expect(made).toMatchObject({ type: 'dashboard', title: 'GPUs', versions: 1, link: expect.stringMatching(/^\/artifacts\?open=a_/) })
    expect(made.checks.join(' ')).toContain('should uses-data')
    await expect(service.run('create', { type: 'dashboard', content: 'export default function App() { fetch("x"); return null }' }, 7, 'chat-1'))
      .rejects.toMatchObject({ status: 422, message: expect.stringContaining('Not saved') })
    expect(service.list(7)).toHaveLength(1)
  })

  it('no type means the React default; an unknown type lists the real ones', async () => {
    const { service } = await setup()
    expect((await service.run('create', { content: type('react').starter }, 7, 'c')).type).toBe('react')
    await expect(service.run('create', { type: 'poster', content: 'x' }, 7, 'c')).rejects.toMatchObject({ status: 404, message: expect.stringContaining('widget, dashboard, website, react') })
  })

  it('update adds a version; get shows the preview error the page reported; revert brings an old one back', async () => {
    const { service } = await setup()
    const { id } = await service.run('create', { content: type('react').starter }, 7, 'c')
    await service.run('update', { id, content: 'export default function App() { return <p>two</p> }', note: 'Shorter' }, 7, 'c')
    service.reportPreview(7, id, { ok: false, error: 'data.items is undefined' })
    const got = await service.run('get', { id }, 7, 'c')
    expect(got.versions).toBe(2)
    expect(got.preview).toContain('data.items is undefined')
    const back = (await service.revert(7, id, 0)).artifact
    expect(back.versions).toHaveLength(3)
    expect(back.content).toBe(type('react').starter)
    expect(back.preview).toBeNull()
  })

  it('a person sees only their own artifacts, and list is this chat\'s unless all', async () => {
    const { service } = await setup()
    const { id } = await service.run('create', { content: type('react').starter }, 7, 'chat-a')
    await service.run('create', { content: type('react').starter }, 7, 'chat-b')
    expect(() => service.get(8, id)).toThrow(/no artifact/)
    expect((await service.run('list', {}, 7, 'chat-a')).artifacts).toHaveLength(1)
    expect((await service.run('list', { all: true }, 7, 'chat-a')).artifacts).toHaveLength(2)
  })

  it('a feed must exist; the preview reads it live and falls back to the sample when it fails', async () => {
    let up = true
    const { service } = await setup({ feeds: ['argos'], feed: async () => { if (!up) throw new Error('down'); return { gpus: 4 } } })
    await expect(service.run('create', { type: 'dashboard', feed: 'nope', content: type('dashboard').starter }, 7, 'c')).rejects.toMatchObject({ status: 404 })
    const { id } = await service.run('create', { type: 'dashboard', feed: 'argos', content: type('dashboard').starter }, 7, 'c')
    expect((await service.preview(7, id)).data).toEqual({ gpus: 4 })
    up = false
    const fallback = await service.preview(7, id)
    expect(fallback.dataError).toContain('did not answer')
    expect(fallback.data).toMatchObject({ title: 'House at a glance' })
  })

  it('the type action gives rules, sample, starter and every check by name', async () => {
    const { service } = await setup({ feeds: ['argos'] })
    const brief = await service.run('type', { type: 'dashboard' }, 7, 'c')
    expect(brief.checks.map((c: string) => c.split(':')[0])).toEqual(['compiles', 'has-app', 'imports', 'sealed', 'size', 'uses-data', 'alt-text', 'no-filler', 'local-files'])
    expect(brief.feeds).toEqual(['argos'])
    expect((await service.run('types', {}, 7, 'c')).types.find((t: any) => t.default).id).toBe('react')
  })

  it('Add to phone makes a Studio Own widget only from a widget artifact', async () => {
    const { service, phone } = await setup()
    const widget = await service.run('create', { type: 'widget', title: 'Water', content: type('widget').starter }, 7, 'c')
    expect(await service.addToPhone(7, widget.id)).toEqual({ id: 'w_123456', title: 'Water' })
    expect(phone[0]).toMatchObject({ userId: 7, draft: { kind: 'custom', custom: { layout: { type: 'column' } } } })
    const page = await service.run('create', { content: type('react').starter }, 7, 'c')
    await expect(service.addToPhone(7, page.id)).rejects.toThrow(/Only widget/)
  })

  it('types: editing a built-in one keeps your copy, Reset brings Studio\'s back; your own can be removed', async () => {
    const { service, path } = await setup()
    service.saveType({ ...type('dashboard'), rules: 'Only tables.' }, 'dashboard')
    expect(service.type('dashboard')).toMatchObject({ rules: 'Only tables.', edited: true, builtIn: true })
    expect(JSON.parse(await readFile(path, 'utf8')).types.dashboard.rules).toBe('Only tables.')
    expect(service.removeType('dashboard')?.rules).toBe(type('dashboard').rules)
    service.saveType({ name: 'Menu board', stack: 'react', rules: 'A menu.', sample: '{}' }, 'menu-board')
    expect(service.types().map(t => t.id)).toContain('menu-board')
    expect(service.removeType('menu-board')).toBeNull()
    expect(() => service.saveType({ name: 'Bad', rules: 'x' }, 'Bad Id')).toThrow(/lower-case/)
  })
})

describe('Artifacts: the sealed preview page', () => {
  const runtime = {
    react: 'var React = { Component: function () {}, createElement: function (t, p) { return { t: t, p: p } } };',
    reactDom: 'var ReactDOM = { createRoot: function () { return { render: function (el) { rendered.push(el) } } } };',
  }

  it('has no connect, frame or outside sources, and nothing in the code can close its script tag', () => {
    expect(PREVIEW_CSP).toContain("connect-src 'none'")
    expect(PREVIEW_CSP).toContain("default-src 'none'")
    const doc = previewDocument('exports.default = function App() { return "</script><script>alert(1)</script>" }', { x: '</script>' }, runtime, 'n1')
    expect(doc.match(/<\/script>/gi)).toHaveLength(4)
    expect(scriptSafe('a</SCRIPT>b')).toBe('a<\\/SCRIPT>b')
  })

  it('runs the compiled component with the data and reports back only to its parent', async () => {
    const outcome = await checkArtifact('export default function App({ data }) { return <b>{data.n}</b> }', type('react'))
    const doc = previewDocument(outcome.compiled, { n: 3 }, runtime, 'n2')
    const boot = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n')
    const posted: any[] = []
    const rendered: any[] = []
    const timers: Array<() => void> = []
    const sandbox = {
      rendered, parent: { postMessage: (m: unknown) => posted.push(m) },
      document: { getElementById: () => ({ hidden: true, textContent: '' }) },
      window: { addEventListener: () => {} }, setTimeout: (f: () => void) => timers.push(f),
    }
    runInNewContext(boot, sandbox)
    timers.forEach(f => f())
    expect(rendered).toHaveLength(1)
    expect(posted).toEqual([{ type: 'studio-artifact-preview', nonce: 'n2', ok: true, error: '' }])
  })
})

describe('Artifacts: widget bindings the check mends are fine', () => {
  it('an HA entity without ha. is not an unknown name', async () => {
    const content = JSON.stringify({ custom: { layout: { type: 'column', children: [{ type: 'text', text: 'Out {{sensor.outside.state}}' }] } } })
    expect((await checkArtifact(content, builtInType('widget')!)).results.find(r => r.id === 'widget-bindings')?.ok).toBe(true)
  })
})
describe('Artifacts: pin mode inside the sealed frame', () => {
  async function frame() {
    const outcome = await checkArtifact('export default function App() { return null }', type('react'))
    const doc = previewDocument(outcome.compiled, {}, { react: 'var React = { Component: function () {}, createElement: function () { return {} } };', reactDom: 'var ReactDOM = { createRoot: function () { return { render: function () {} } } };' }, 'n3')
    const pins = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1])[0]
    const listeners: Record<string, Array<(e: any) => void>> = {}
    const posted: any[] = []
    const parent = { postMessage: (m: unknown) => posted.push(m) }
    const el = (tag: string, text: string, attrs: Record<string, string> = {}) => ({
      nodeType: 1, tagName: tag.toUpperCase(), textContent: text, getAttribute: (k: string) => attrs[k] ?? null, closest: () => null, contains: () => false,
    })
    const layer = { textContent: '', appendChild: () => {}, setAttribute: () => {} }
    const sandbox = {
      parent,
      window: { addEventListener: (name: string, f: (e: any) => void) => { (listeners[name] ??= []).push(f) } },
      document: {
        documentElement: { scrollWidth: 400, classList: { toggle: () => {} } },
        body: { appendChild: () => {}, getAttribute: () => null },
        querySelectorAll: () => [],
        createElement: () => ({ ...layer, style: {}, className: '' }),
      },
    }
    runInNewContext(pins, sandbox)
    const fire = (name: string, e: any) => (listeners[name] ?? []).forEach(f => f(e))
    return { fire, posted, parent, el }
  }

  it('reports a click only in pin mode, only for its own nonce, and stops the artifact seeing it', async () => {
    const { fire, posted, parent, el } = await frame()
    let stopped = 0
    const click = (target: any) => ({ type: 'click', target, pageX: 100, pageY: 60, preventDefault: () => {}, stopImmediatePropagation: () => { stopped++ } })
    fire('click', click(el('button', '+ Cup')))
    expect(posted).toEqual([])
    fire('message', { source: {}, data: { type: 'studio-artifact-pins', nonce: 'n3', mode: true } })
    fire('message', { source: parent, data: { type: 'studio-artifact-pins', nonce: 'wrong', mode: true } })
    fire('click', click(el('button', '+ Cup')))
    expect(posted).toEqual([])
    fire('message', { source: parent, data: { type: 'studio-artifact-pins', nonce: 'n3', mode: true, pins: [{ n: 1, x: 10, y: 10 }] } })
    fire('click', click(el('button', '  +   Cup ', { 'aria-label': 'Add a cup' })))
    expect(stopped).toBe(1)
    expect(posted).toEqual([{ type: 'studio-artifact-preview', kind: 'pin', nonce: 'n3', x: 25, y: 60, target: 'button "Add a cup"' }])
  })
})

describe('Artifacts: widget links', () => {
  const widget = (link: string) => JSON.stringify({ title: 'Go', custom: { layout: { type: 'column', children: [{ type: 'button', text: 'Open', action: { do: 'link', link } }] } } })

  it('tells the model and the editor which links exist, and warns about one that does not', async () => {
    const { service } = await setup({ links: [{ name: 'argos', about: 'Models and GPUs' }] })
    expect((await service.run('type', { type: 'widget' }, 7, 'c') as any).links).toEqual([{ name: 'argos', about: 'Models and GPUs' }])
    expect((await service.run('type', { type: 'dashboard' }, 7, 'c') as any).links).toBeUndefined()
    const good = (await service.create(7, { type: 'widget', title: 'Go', content: widget('argos') }, 'agent', 'c')).artifact
    expect(good.checks.every(c => c.ok)).toBe(true)
    expect((await service.preview(7, good.id) as any).links).toHaveLength(1)
    const bad = (await service.create(7, { type: 'widget', title: 'Go', content: widget('plex') }, 'agent', 'c')).artifact
    expect(bad.checks.find(c => !c.ok)?.detail).toContain('there is no link "plex" (links: argos)')
  })
})

describe('Artifacts: hand edits survive the chat', () => {
  const app = (text: string) => `export default function App() { return <p>${text}</p> }`

  it('refuses a chat\'s update from memory after a hand edit, hands it that version, and takes the next one', async () => {
    const { service } = await setup()
    const { artifact } = await service.create(7, { type: 'react', title: 'A', content: app('one') }, 'agent', 'c')
    await service.update(7, artifact.id, { content: app('mine') }, 'person')
    await expect(service.run('update', { id: artifact.id, content: app('two') }, 7, 'c')).rejects.toThrow(/changed this by hand \(version 2\)[\s\S]*mine/)
    expect(service.get(7, artifact.id).content).toContain('mine')
    await service.run('update', { id: artifact.id, content: app('mine and two') }, 7, 'c')
    expect(service.get(7, artifact.id).content).toContain('mine and two')
  })

  it('a chat that read the hand edit first may change it; another chat may not yet; a new title needs no reading', async () => {
    const { service } = await setup()
    const { artifact } = await service.create(7, { type: 'react', title: 'A', content: app('one') }, 'agent', 'c')
    await service.update(7, artifact.id, { content: app('mine') }, 'person')
    await service.run('get', { id: artifact.id }, 7, 'c')
    await service.run('update', { id: artifact.id, title: 'B' }, 7, 'other')
    await service.update(7, artifact.id, { content: app('mine again') }, 'person')
    await expect(service.run('update', { id: artifact.id, content: app('x') }, 7, 'other')).rejects.toThrow(/by hand/)
    await expect(service.run('update', { id: artifact.id, content: app('x') }, 7, 'c')).rejects.toThrow(/by hand/)
  })

  it('a chat that read the newest hand edit is not refused', async () => {
    const { service } = await setup()
    const { artifact } = await service.create(7, { type: 'react', title: 'A', content: app('one') }, 'agent', 'c')
    await service.update(7, artifact.id, { content: app('mine') }, 'person')
    await service.run('get', { id: artifact.id }, 7, 'c')
    await service.run('update', { id: artifact.id, content: app('mine, bigger') }, 7, 'c')
    expect(service.get(7, artifact.id).content).toContain('mine, bigger')
  })
})

describe('Artifacts: documents, diagrams and slides (text, never code)', () => {
  const draw = async (id: string, content: string) => (await checkArtifact(content, type(id))).compiled

  it('a document keeps raw HTML as text, drops script links and says what a picture was', async () => {
    const html = await draw('document', '# T\n\n<script>alert(1)</script> <img src=x onerror=alert(1)>\n\n[a](javascript:alert(1)) [b](https://x.test) [c](#t)\n\n![A cat](https://x.test/cat.png)\n\n- [ ] one\n- [x] two\n')
    expect(html).not.toMatch(/<script|<img|href="javascript/i)
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('<a href="https://x.test" target="_blank" rel="noopener noreferrer">b</a>')
    expect(html).toContain('<a href="#t">c</a>')
    expect(html).toContain('[picture: A cat]')
    expect(html).toContain('\u2610 one')
    expect(html).toContain('\u2611 two')
  })

  it('a diagram that does not parse blocks the save and says how to fix the usual mistake', async () => {
    const { service } = await setup()
    await expect(service.run('create', { type: 'diagram', content: 'flowchart LR\n  a[Argos (:8081)] --> b' }, 7, 'c'))
      .rejects.toMatchObject({ status: 422, message: expect.stringMatching(/does not parse[\s\S]*double quotes/) })
    await expect(service.run('create', { type: 'document', content: '# A\n\n```mermaid\nflowchart LR\n a --> b\n```\n\n```mermaid\nnope\n```' }, 7, 'c')).rejects.toThrow(/Diagram 2 does not parse/)
    for (const good of ['flowchart LR\n  a["Argos (:8081)"] --> b', 'sequenceDiagram\n  A->>B: hi', 'mindmap\n  root((x))\n    a', 'gantt\n  title x\n  section a\n  t :a1, 2026-01-01, 3d', 'timeline\n  title x\n  2026 : y'])
      expect(await failed(good, 'diagram'), good).toEqual([])
  })

  it('refuses React or HTML sent as slides or a document, with the shape to write; code in a code block is fine', async () => {
    const { service } = await setup()
    const react = 'import React from "react"\nexport default function App() { return <div><h1>House AI</h1></div> }'
    await expect(service.run('create', { type: 'slides', content: react }, 7, 'c')).rejects.toThrow(/plain Markdown[\s\S]*---[\s\S]*mermaid/)
    expect(await failed('<div>\n<h1>Hi</h1>\n</div>', 'document')).toContain('is-text')
    expect(await failed(`# How\n\n\`\`\`jsx\n${react}\n\`\`\`\n`, 'document')).toEqual([])
  })

  it('knows the names models guess for a type', async () => {
    const { service } = await setup()
    expect((await service.run('create', { type: 'mermaid', content: 'flowchart LR\n a --> b' }, 7, 'c')).type).toBe('diagram')
    expect((await service.run('create', { type: 'presentation', content: '# A' }, 7, 'c')).type).toBe('slides')
  })

  it('takes the text out of the code block or front matter models put around it', async () => {
    expect(await failed('```mermaid\nflowchart LR\n  a --> b\n```', 'diagram')).toEqual([])
    expect(await draw('document', '```markdown\n# Title\n\n```sh\nls\n```\n```')).toMatch(/^<h1 id="title">Title<\/h1>/)
    expect((await draw('slides', '---\nmarp: true\n---\n# One\n\n---\n\n## Two')).match(/class="slide"/g)).toHaveLength(2)
  })

  it('splits slides at ---, not inside a code block, and warns about bare and long ones', async () => {
    const outcome = await checkArtifact(`# One\n\n---\n\n## Two\n\n\`\`\`yaml\na: 1\n---\nb: 2\n\`\`\`\n\n---\n\n${'word '.repeat(120)}`, type('slides'))
    expect(outcome.compiled.match(/class="slide"/g)).toHaveLength(3)
    expect(outcome.passed).toBe(true)
    expect(outcome.results.filter(r => !r.ok).map(r => r.detail)).toEqual(['No heading on slide 3.', 'Too much text on slide 3 (120 words); split it.'])
    expect(await failed(Array(61).fill('# x').join('\n\n---\n\n'), 'slides')).toEqual(['slide-count'])
  })

  it('has no data or feed, and the page carries Mermaid only when it holds a diagram', async () => {
    const { service } = await setup({ feeds: ['argos'] })
    const { artifact } = await service.create(7, { type: 'document', content: '# T', data: '{"a":1}', feed: 'argos' }, 'agent', 'c')
    expect(artifact).toMatchObject({ data: '', feed: '' })
    expect(paperDocument('doc', await draw('document', '# T'), 'MERMAID', 'n')).not.toContain('MERMAID')
    expect(paperDocument('diagram', await draw('diagram', 'pie\n "a" : 3'), 'MERMAID', 'n')).toContain('MERMAID')
  })

  it('a hand edit saved while a chat\'s diagram is being checked is not overwritten', async () => {
    const { service } = await setup()
    const { artifact } = await service.create(7, { type: 'diagram', content: 'flowchart LR\n a --> b' }, 'agent', 'c')
    const chat = service.run('update', { id: artifact.id, content: 'sequenceDiagram\n A->>B: hi' }, 7, 'c')
    ;(service as any).deps.file.update(7, artifact.id, { content: 'flowchart LR\n mine --> b', by: 'person' })
    await expect(chat).rejects.toThrow(/by hand/)
    expect(service.get(7, artifact.id).content).toContain('mine')
  })
})

describe('Artifacts: links that open without a login', () => {
  const app = (text: string) => `export default function App({ data }) { return <p>${text}{data.n}</p> }`
  const tokenOf = (a: { share: { path: string } | null }) => a.share!.path.replace('/shared/artifacts/', '')

  it('shows a copy of the shared version; newer ones stay private until the person updates the link', async () => {
    const { service, path } = await setup()
    const { artifact } = await service.create(7, { content: app('one'), data: '{"n":1}' }, 'agent', 'c')
    expect(artifact.share).toBeNull()
    const token = tokenOf(await service.share(7, artifact.id, 7))
    expect(token).toMatch(/^[\w-]{43}$/)
    await service.update(7, artifact.id, { content: app('two') }, 'person')
    expect(service.shared(token)?.content).toContain('one')
    expect(tokenOf(await service.share(7, artifact.id, 30))).toBe(token)
    expect(service.shared(token)?.content).toContain('two')
    // Still there after a restart, and only its person can change it.
    const again = new ArtifactsService({ file: new ArtifactsFile(path) })
    expect(again.shared(token)?.content).toContain('two')
    expect(again.get(7, artifact.id).share?.path).toContain(token)
    await expect(again.share(8, artifact.id, 7)).rejects.toMatchObject({ status: 404 })
    expect(() => again.unshare(8, artifact.id)).toThrow()
  })

  it('stops with Stop, a removed artifact, the end date, a closed account or the switch', async () => {
    let on = true
    let active = true
    let now = Date.now()
    const dir = await mkdtemp(join(tmpdir(), 'artifacts-'))
    dirs.push(dir)
    const service = new ArtifactsService({ file: new ArtifactsFile(join(dir, 'a.json'), () => now), sharing: () => on, active: () => active })
    const fresh = async () => {
      const { artifact } = await service.create(7, { content: app('x') }, 'agent', 'c')
      return { id: artifact.id, token: tokenOf(await service.share(7, artifact.id, 7)) }
    }
    const a = await fresh()
    expect(service.shared(a.token)).not.toBeNull()
    active = false; expect(service.shared(a.token)).toBeNull(); active = true
    on = false; expect(service.shared(a.token)).toBeNull()
    await expect(service.share(7, a.id, 7)).rejects.toMatchObject({ status: 403 }); on = true
    service.unshare(7, a.id)
    expect(service.shared(a.token)).toBeNull()
    expect(tokenOf(await service.share(7, a.id, 7))).not.toBe(a.token)
    const b = await fresh()
    service.remove(7, b.id)
    expect(service.shared(b.token)).toBeNull()
    now -= 8 * 86_400_000
    const c = await fresh()
    expect(service.shared(c.token)).toBeNull()
    for (const bad of ['', 'x', '../..', 'constructor']) expect(service.shared(bad)).toBeNull()
  })

  it('keeps a feed\'s numbers from that moment, and refuses a silent feed, a widget or an odd length', async () => {
    let answer: unknown = { n: 41 }
    const { service } = await setup({ feeds: ['argos'], feed: async () => { if (!answer) throw new Error('down'); return answer } })
    const { artifact } = await service.create(7, { content: app('GPUs '), feed: 'argos' }, 'agent', 'c')
    const token = tokenOf(await service.share(7, artifact.id, 7))
    answer = null
    expect(JSON.parse(service.shared(token)!.data)).toEqual({ n: 41 })
    await expect(service.share(7, artifact.id, 7)).rejects.toMatchObject({ status: 502 })
    await expect(service.share(7, artifact.id, 3650)).rejects.toMatchObject({ status: 400 })
    const widget = await service.create(7, { type: 'widget', content: type('widget').starter }, 'agent', 'c')
    await expect(service.share(7, widget.artifact.id, 7)).rejects.toThrow(/widget/)
  })

  it('the page is sandboxed off Studio\'s address, titled safely, and has no comment script', async () => {
    const copy = { token: 't', createdAt: 0, expiresAt: 0, versionAt: 0 }
    const page = await sharedPage({ ...copy, stack: 'react', title: '</title><script>x</script>', content: app('hello'), data: '{"n":5}' })
    expect(page).toContain('&lt;/title&gt;')
    expect(page).toContain('"n":5')
    expect(page).not.toContain('studio-artifact-pins')
    expect(await sharedPage({ ...copy, stack: 'diagram', title: 'Map', content: 'flowchart LR\n a --> b', data: '' })).toContain('mermaid')
    expect(await sharedPage({ ...copy, stack: 'react', title: 'x', content: 'fetch("/api")', data: '' })).toBeNull()
    expect(sharedCsp('react')).toMatch(/^sandbox allow-scripts; default-src 'none'/)
    expect(sharedCsp('doc')).not.toContain('allow-same-origin')
  })
})

it('a saved artifact with a warning points the model at update, so it does not make a second copy', async () => {
  const { service } = await setup()
  const warned = await service.run('create', { type: 'slides', title: 'Garage', content: '# One\n\nText\n\n---\n\nNo heading here' }, 7, 'c1') as any
  expect(warned.checks.join(' ')).toContain('slide-titles')
  expect(warned.next).toContain(`update with id ${warned.id}`)
  const clean = await service.run('create', { type: 'slides', title: 'Garage', content: '# One\n\nText\n\n---\n\n# Two\n\nText' }, 7, 'c1') as any
  expect(clean.next).toBeUndefined()
})
