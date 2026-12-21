import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { BUILT_IN_TYPES, builtInType, sanitizeType, typeBrief } from '../../packages/shared/artifacts'
import { PREVIEW_CSP, previewDocument, scriptSafe } from '../../packages/shared/artifact-preview'
import { checkArtifact } from '../../packages/server/src/modules/studio/services/studio-artifacts/checks'
import { ArtifactsFile } from '../../packages/server/src/modules/studio/services/studio-artifacts/store'
import { ArtifactsService } from '../../packages/server/src/modules/studio/services/studio-artifacts/service'

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

async function setup(opts: { feeds?: string[]; feed?: (name: string) => Promise<unknown>; busy?: boolean; mine?: string[] } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'artifacts-'))
  dirs.push(dir)
  const path = join(dir, 'artifacts.json')
  const phone: Array<{ userId: number; draft: any }> = []
  const sent: Array<{ chat: string; text: string; display: string }> = []
  const service = new ArtifactsService({
    sendToChat: async ({ chat, text, display }) => { sent.push({ chat, text, display }) },
    chatBusy: () => !!opts.busy,
    ownsChat: chat => (opts.mine ?? []).includes(chat),
    file: new ArtifactsFile(path),
    feeds: () => opts.feeds ?? [],
    feed: opts.feed,
    addWidget: (userId, draft) => { phone.push({ userId, draft }); return { id: 'w_123456', title: String((draft as any).title) } },
  })
  return { service, path, phone, sent }
}

const type = (id: string) => builtInType(id)!
const failed = (content: string, id = 'react') => checkArtifact(content, type(id)).results.filter(r => !r.ok).map(r => r.id)

describe('Artifacts: built-in types', () => {
  it('ships widget, dashboard, website design and React app, React the default, each starter passing its own checks', () => {
    expect(BUILT_IN_TYPES.map(t => t.id)).toEqual(['widget', 'dashboard', 'website', 'react'])
    for (const t of BUILT_IN_TYPES) {
      const outcome = checkArtifact(t.starter, t, { feeds: [] })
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
  it('passes a plain component and compiles it to CommonJS for the frame', () => {
    const outcome = checkArtifact('import React, { useState } from "react";\nexport default function App({ data }) { const [n] = useState(1); return <p>{data.title}{n}</p> }', type('react'))
    expect(outcome.passed).toBe(true)
    expect(outcome.compiled).toContain('require(\'react\')')
    expect(outcome.compiled).not.toContain('<p>')
  })

  it('blocks code that does not compile, has no component, or imports other packages', () => {
    expect(failed('export default function App() { return <div> }')).toContain('compiles')
    expect(failed('const x = 1')).toContain('has-app')
    expect(failed('import { LineChart } from "recharts";\nexport default function App() { return <LineChart /> }')).toContain('imports')
  })

  it('blocks network, storage, eval and frames, but not the words in a comment', () => {
    for (const code of [
      'export default function App() { fetch("/api/x"); return null }',
      'export default function App() { localStorage.setItem("a", "b"); return null }',
      'export default function App() { eval("1"); return null }',
      'export default function App() { return <iframe src="x" /> }',
      'export default function App() { new WebSocket("ws://x"); return null }',
      'export default function App() { window.parent.postMessage("x", "*"); return null }',
    ]) expect(failed(code), code).toContain('sealed')
    expect(failed('// no fetch() here\nexport default function App() { return null }')).not.toContain('sealed')
  })

  it('a should check only warns: the dashboard type wants the data prop', () => {
    const outcome = checkArtifact('export default function App() { return <p>41 GB</p> }', type('dashboard'))
    expect(outcome.passed).toBe(true)
    expect(outcome.results.find(r => r.id === 'uses-data')).toMatchObject({ ok: false, level: 'should' })
  })

  it('warns about lorem ipsum, missing alt text and pictures from the internet', () => {
    expect(failed('export default function App() { return <div><img src="https://x.test/a.png" /><p>Lorem ipsum</p></div> }', 'website'))
      .toEqual(expect.arrayContaining(['alt-text', 'no-filler', 'local-files']))
  })
})

describe('Artifacts: widget checks (data, reusing the Studio Own widget check)', () => {
  it('accepts a custom layout and hands back the checked widget', () => {
    const outcome = checkArtifact(type('widget').starter, type('widget'))
    expect(outcome.passed).toBe(true)
    expect(JSON.parse(outcome.compiled)).toMatchObject({ kind: 'custom', custom: { counters: { cups: { goal: 8 } } } })
  })

  it('refuses what is not JSON or has no layout', () => {
    expect(failed('{ nope', 'widget')).toEqual(['widget-valid'])
    expect(failed('{"title": "x"}', 'widget')).toEqual(['widget-valid'])
  })

  it('says when pieces were dropped and when a binding reads something that is not there', () => {
    const content = JSON.stringify({ custom: { layout: { type: 'column', children: [
      { type: 'text', text: '{{feed.argos.gpu}} {{temp.now}}' },
      { type: 'carousel', children: [] },
    ] } } })
    const results = checkArtifact(content, type('widget'), { feeds: ['house'] }).results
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
    const back = service.revert(7, id, 0).artifact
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
    expect(service.addToPhone(7, widget.id)).toEqual({ id: 'w_123456', title: 'Water' })
    expect(phone[0]).toMatchObject({ userId: 7, draft: { kind: 'custom', custom: { layout: { type: 'column' } } } })
    const page = await service.run('create', { content: type('react').starter }, 7, 'c')
    expect(() => service.addToPhone(7, page.id)).toThrow(/Only widget/)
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

  it('runs the compiled component with the data and reports back only to its parent', () => {
    const outcome = checkArtifact('export default function App({ data }) { return <b>{data.n}</b> }', type('react'))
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
  it('an HA entity without ha. is not an unknown name', () => {
    const content = JSON.stringify({ custom: { layout: { type: 'column', children: [{ type: 'text', text: 'Out {{sensor.outside.state}}' }] } } })
    expect(checkArtifact(content, builtInType('widget')!).results.find(r => r.id === 'widget-bindings')?.ok).toBe(true)
  })
})

describe('Artifacts: notes (pins and asks) the person sends to the chat', () => {
  const app = 'export default function App() { return <button>+ Cup</button> }'

  it('sends every new note to the chat that made it in one message, with where each points, and marks them Sent', async () => {
    const { service, sent } = await setup()
    const { id } = await service.run('create', { title: 'Water', content: app }, 7, 'chat-1')
    const { note: pin } = service.addNote(7, id, { x: 40.2, y: 120, target: 'button "+ Cup"', text: 'Make this bigger' })
    service.addNote(7, id, { spot: false, text: 'Use green for done' })
    expect(service.get(7, id).comments.map(c => c.status)).toEqual(['new', 'new'])
    const out = await service.sendNotes(7, id, {}, { id: 7 })
    expect(out.sent).toBe(2)
    expect(sent).toHaveLength(1)
    expect(sent[0].chat).toBe('chat-1')
    expect(sent[0].display).toBe('📌 2 notes on "Water"')
    expect(sent[0].text).toContain(`[${pin.id}] On button "+ Cup" (40% across, 120 px down): Make this bigger`)
    expect(sent[0].text).toContain('On the whole artifact: Use green for done')
    expect(sent[0].text).toContain('action "answer"')
    expect(service.get(7, id).comments.map(c => c.status)).toEqual(['sent', 'sent'])
    await expect(service.sendNotes(7, id, {}, { id: 7 })).rejects.toThrow(/no new notes/)
  })

  it('a page-made artifact needs a chat you own; a busy chat waits; empty notes are refused', async () => {
    const { service, sent } = await setup({ mine: ['mine-1'] })
    const { artifact } = service.create(7, { content: app }, 'person', '')
    await expect(Promise.resolve().then(() => service.addNote(7, artifact.id, { text: '  ' }))).rejects.toThrow(/Write the note/)
    service.addNote(7, artifact.id, { x: 10, y: 10, text: 'Bigger' })
    await expect(service.sendNotes(7, artifact.id, {}, { id: 7 })).rejects.toThrow(/Pick a chat/)
    await expect(service.sendNotes(7, artifact.id, { chat: 'someone-else' }, { id: 7 })).rejects.toThrow(/not yours/)
    expect(sent).toEqual([])
    const out = await service.sendNotes(7, artifact.id, { chat: 'mine-1' }, { id: 7 })
    expect(out.chat).toBe('mine-1')
    expect(service.get(7, artifact.id).chat).toBe('mine-1')

    const busy = await setup({ busy: true })
    const made = await busy.service.run('create', { content: app }, 7, 'chat-1')
    busy.service.addNote(7, made.id, { x: 1, y: 1, text: 'Bigger' })
    await expect(busy.service.sendNotes(7, made.id, {}, { id: 7 })).rejects.toMatchObject({ status: 409 })
    expect(busy.service.get(7, made.id).comments[0].status).toBe('new')
  })

  it('the chat reads open notes and answers each; the person replies and it opens again; Done closes it', async () => {
    const { service } = await setup()
    const { id } = await service.run('create', { type: 'widget', content: builtInType('widget')!.starter }, 7, 'chat-1')
    const { note } = service.addNote(7, id, { x: 50, y: 20, target: 'button "+ Cup" (piece 0.1)', text: 'Move it to the bottom' })
    await service.sendNotes(7, id, {}, { id: 7 })
    const got = await service.run('get', { id }, 7, 'chat-1')
    expect(got.notes).toEqual([expect.objectContaining({ comment: note.id, on: 'button "+ Cup" (piece 0.1) (50% across, 20% down)', status: 'sent' })])
    expect((await service.run('notes', { id }, 7, 'chat-1')).notes).toHaveLength(1)
    await expect(service.run('answer', { id, text: 'Done' }, 7, 'chat-1')).rejects.toThrow(/comment/)
    const answered = await service.run('answer', { id, comment: note.id, text: 'Moved it last. Bigger too?' }, 7, 'chat-1')
    expect(answered).toEqual({ ok: true, open: 0 })
    let saved = service.get(7, id).comments[0]
    expect(saved.status).toBe('answered')
    expect(saved.replies).toEqual([expect.objectContaining({ by: 'agent', text: 'Moved it last. Bigger too?' })])
    service.replyNote(7, id, note.id, 'Yes, bigger')
    saved = service.get(7, id).comments[0]
    expect(saved.status).toBe('new')
    expect(saved.replies.map(r => r.by)).toEqual(['agent', 'person'])
    service.markNote(7, id, note.id, true)
    expect(service.get(7, id).comments[0].status).toBe('done')
    expect((await service.run('notes', { id }, 7, 'chat-1')).notes).toEqual([])
    service.removeNote(7, id, note.id)
    expect(service.get(7, id).comments).toEqual([])
  })

  it('notes stay with the person and survive a reload of the file', async () => {
    const { service, path } = await setup()
    const { id } = await service.run('create', { content: app }, 7, 'chat-1')
    service.addNote(7, id, { x: 5, y: 9, target: 'x'.repeat(500), text: 'Hi' })
    expect(() => service.addNote(8, id, { text: 'not mine' })).toThrow(/no artifact/)
    const again = new ArtifactsService({ file: new ArtifactsFile(path) })
    const kept = again.get(7, id).comments[0]
    expect(kept.target.length).toBe(200)
    expect(kept.spot).toBe(true)
  })
})

describe('Artifacts: pin mode inside the sealed frame', () => {
  function frame() {
    const outcome = checkArtifact('export default function App() { return null }', type('react'))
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
        body: { appendChild: () => {} },
        createElement: () => ({ ...layer, style: {}, className: '' }),
      },
    }
    runInNewContext(pins, sandbox)
    const fire = (name: string, e: any) => (listeners[name] ?? []).forEach(f => f(e))
    return { fire, posted, parent, el }
  }

  it('reports a click only in pin mode, only for its own nonce, and stops the artifact seeing it', () => {
    const { fire, posted, parent, el } = frame()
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
