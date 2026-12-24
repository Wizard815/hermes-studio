/**
 * Artifacts (docs/artifacts.md), named after Claude's: things a Studio chat
 * makes for you to look at and keep, such as a phone widget, a dashboard or a
 * web page design. An artifact TYPE is the template that helps the model make
 * one: its rules, sample data, a starter and the checks the answer must pass.
 *
 * Stacks: `react` (one React component, drawn in a sealed frame with no
 * network), `widget` (a Studio Own custom widget layout, checked data that is
 * never run), and the paper stacks, which are text, never code: `doc`
 * (Markdown), `diagram` (Mermaid) and `slides` (Markdown, one slide between
 * two `---` lines). React is the default.
 */

export const ARTIFACT_STACKS = ['react', 'widget', 'doc', 'diagram', 'slides'] as const
export type ArtifactStack = typeof ARTIFACT_STACKS[number]
export const PAPER_STACKS = ['doc', 'diagram', 'slides'] as const
export type PaperStack = typeof PAPER_STACKS[number]
/** Text stacks: no code, no data prop, no house feed. */
export const isPaper = (stack: string | undefined): stack is PaperStack => (PAPER_STACKS as readonly string[]).includes(String(stack))

export const ARTIFACT_LIMITS = {
  name: 40,
  about: 200,
  rules: 6_000,
  sample: 20_000,
  starter: 20_000,
  content: 80_000,
  title: 80,
  note: 200,
  versions: 20,
  types: 40,
  perUser: 200,
  slides: 60,
  slideWords: 90,
  /** A house feed's answer, as a shared link keeps it. */
  sharedData: 200_000,
} as const

export const DEFAULT_TYPE = 'react'
/** What models call a type when they guess instead of asking for the list. */
export const TYPE_NAMES: Record<string, string> = {
  mermaid: 'diagram', flowchart: 'diagram', map: 'diagram', doc: 'document', markdown: 'document', plan: 'document', guide: 'document', report: 'document', notes: 'document',
  slide: 'slides', deck: 'slides', 'slide-deck': 'slides', presentation: 'slides',
}
export const TYPE_ID = /^[a-z][a-z0-9-]{1,31}$/
export const ARTIFACT_ID = /^a_[A-Za-z0-9_-]{6,40}$/

/** `must` checks always run for their stack and block a save; `should` checks are the type's pick and only warn. */
export type CheckLevel = 'must' | 'should'

export interface CheckInfo { id: string; stacks: ArtifactStack[]; level: CheckLevel; about: string }

export const ARTIFACT_CHECKS: CheckInfo[] = [
  { id: 'compiles', stacks: ['react'], level: 'must', about: 'The code compiles (JSX or TSX).' },
  { id: 'has-app', stacks: ['react'], level: 'must', about: 'It exports a component: export default function App, or a function named App.' },
  { id: 'imports', stacks: ['react'], level: 'must', about: 'It imports only from "react".' },
  { id: 'sealed', stacks: ['react'], level: 'must', about: 'No network, storage, eval, frames or script tags: the preview has none of them.' },
  { id: 'size', stacks: ['react', 'doc', 'diagram', 'slides'], level: 'must', about: `At most ${ARTIFACT_LIMITS.content / 1000} KB.` },
  { id: 'uses-data', stacks: ['react'], level: 'should', about: 'It reads the data prop instead of numbers typed into the code.' },
  { id: 'alt-text', stacks: ['react'], level: 'should', about: 'Every <img> has alt text.' },
  { id: 'no-filler', stacks: ['react', 'doc', 'diagram', 'slides'], level: 'should', about: 'No lorem ipsum or placeholder text (nor TODO in code).' },
  { id: 'local-files', stacks: ['react', 'doc', 'slides'], level: 'should', about: 'No pictures or fonts from the internet (they would not load): draw with CSS or SVG.' },
  { id: 'has-text', stacks: ['doc', 'slides'], level: 'must', about: 'There is something to read.' },
  { id: 'is-text', stacks: ['doc', 'slides'], level: 'must', about: 'It is Markdown, not React or HTML.' },
  { id: 'diagrams', stacks: ['doc', 'diagram', 'slides'], level: 'must', about: 'Every Mermaid diagram parses.' },
  { id: 'slide-count', stacks: ['slides'], level: 'must', about: `At most ${ARTIFACT_LIMITS.slides} slides, with --- alone on a line between them.` },
  { id: 'title', stacks: ['doc'], level: 'should', about: 'It starts with a title (# Title).' },
  { id: 'slide-titles', stacks: ['slides'], level: 'should', about: 'Every slide has a heading.' },
  { id: 'slide-length', stacks: ['slides'], level: 'should', about: `No slide has more than ${ARTIFACT_LIMITS.slideWords} words.` },
  { id: 'widget-valid', stacks: ['widget'], level: 'must', about: 'It is a widget layout the phone can draw, with at least one piece.' },
  { id: 'widget-kept', stacks: ['widget'], level: 'should', about: 'Nothing was dropped by the check (unknown piece types, colours or actions).' },
  { id: 'widget-bindings', stacks: ['widget'], level: 'should', about: 'Every {{binding}} starts with a known name, and every feed it reads and link it opens exists.' },
]

export const checkInfo = (id: string) => ARTIFACT_CHECKS.find(check => check.id === id)
export const mustChecks = (stack: ArtifactStack) => ARTIFACT_CHECKS.filter(c => c.stacks.includes(stack) && c.level === 'must').map(c => c.id)
export const shouldChecks = (stack: ArtifactStack) => ARTIFACT_CHECKS.filter(c => c.stacks.includes(stack) && c.level === 'should').map(c => c.id)

export interface ArtifactType {
  id: string
  name: string
  stack: ArtifactStack
  /** One line: when to use it. The model picks a type from this. */
  about: string
  /** What the model must follow when it makes one of these. */
  rules: string
  /** Sample data (JSON text). React components get it as the `data` prop. */
  sample: string
  /** A working start the model copies and changes. */
  starter: string
  /** The `should` checks this type runs; `must` checks always run. */
  checks: string[]
  /** Shipped with Studio. Editing one keeps your copy; Reset brings back Studio's. */
  builtIn: boolean
  /** A built-in type you changed. */
  edited?: boolean
  updatedAt: number
}

export interface CheckResult { id: string; level: CheckLevel; ok: boolean; detail: string }

export interface ArtifactVersion { content: string; data: string; at: number; by: 'agent' | 'person'; note: string }

/** What the person sees about their link. Studio's file also keeps the copy the link shows. */
export interface ArtifactShare {
  /** Where the link opens, on this Studio: /shared/artifacts/<token>. Empty for agents, which never see it. */
  path: string
  createdAt: number
  expiresAt: number
  /** Which version the link shows (that version's time); newer ones stay private until the person updates it. */
  versionAt: number
}

/** How long a link may live, in days. */
export const SHARE_DAYS = [7, 30, 365] as const
export const SHARE_PATH = '/shared/artifacts/'

export interface Artifact {
  id: string
  type: string
  title: string
  /** React: the component's code. Widget: the layout JSON. Document, slides: Markdown. Diagram: Mermaid. */
  content: string
  /** Its own data (JSON text); empty = the type's sample. */
  data: string
  /** A house feed (STUDIO_WIDGET_FEEDS) read live as the data instead. */
  feed: string
  /** The chat that made it, if a chat did. */
  chat: string
  by: 'agent' | 'person'
  checks: CheckResult[]
  /** What the last preview said: a React artifact reports errors while it draws. */
  preview: { ok: boolean; error: string; at: number } | null
  /** Earlier versions, newest last. */
  versions: ArtifactVersion[]
  /** The link that opens it without a Studio login, if its person made one. */
  share: ArtifactShare | null
  createdAt: number
  updatedAt: number
}

// --- Built-in types ---------------------------------------------------------------

const REACT_RULES = [
  'Write ONE React component in one file (JSX; TypeScript is fine).',
  'export default function App({ data }) { ... }. data is the type\'s sample (or the artifact\'s own data, or a live house feed): read numbers and lists from it, never type them in.',
  'Import only from "react" (import React, { useState } from "react"). There is no npm, no CSS framework and no chart library: style with inline styles or one <style> element, and draw charts with SVG.',
  'It runs in a sealed frame: no fetch, no WebSocket, no localStorage, no cookies, no eval, no iframes, no pictures or fonts from the internet. Keep state in useState.',
  'Work in light and dark: use prefers-color-scheme or neutral colours. Fit any width from 320 px (flex-wrap, CSS grid with minmax).',
  'Every button and input has a name (text or aria-label); every <img> has alt.',
  'Answer with the whole file each time. Studio checks it, shows it to your person and keeps earlier versions.',
].join('\n')

const DASHBOARD_RULES = [
  REACT_RULES,
  'A dashboard: a row of a few big numbers first (each with a short label and its unit), then one or two charts or tables. Put what needs attention first and say it in words, not colour alone ("2 down").',
  'Charts: SVG with a viewBox, axes labelled, at most 6 series, a legend in words. A table for anything over ~12 rows.',
  'Show when the data is from if it has a time (data.at or similar). Empty lists say "Nothing yet", never a blank box.',
].join('\n')

const WEBSITE_RULES = [
  REACT_RULES,
  'A website design: a real page someone could ship, as one component. A header with the name and a few links, a hero with one clear line and one main button, then sections from the brief (features, prices, a form, a footer).',
  'Use the words from data (name, tagline, sections): no lorem ipsum. Links can point to #sections; they do not leave the preview.',
  'One type scale and spacing scale; two or three colours; generous white space. Mobile first: one column under 640 px.',
].join('\n')

const WIDGET_RULES = [
  'A home screen widget for the Studio Own Android app. It is DATA, not code: a custom widget layout as JSON, checked by Studio and drawn by the phone.',
  'Answer with one JSON object: {"title": "...", "color": "slate|blue|green|amber|rose|violet|teal|graphite", "icon": "star", "custom": {"layout": <node>, "counters": {...}, "lists": {...}}}.',
  'The layout language:',
  '{{LAYOUT_GUIDE}}',
  'Read the house sources the type lists (feeds, Home Assistant) through bindings; never type their numbers in.',
  'When it is right, your person adds it to the phone from the Artifacts page (Add to phone).',
].join('\n')

const MERMAID_RULES = [
  'Mermaid: flowchart, sequenceDiagram, stateDiagram-v2, erDiagram, classDiagram, gantt, timeline, mindmap, pie, gitGraph, journey, quadrantChart, architecture-beta.',
  'Put labels with spaces, brackets, slashes or colons in double quotes: argos["Argos (:8081)"], subgraph pi["Pi (Atlas)"], a -->|"reads /events"| b. An unquoted ( ) in a label is the usual reason a diagram does not parse. Node ids are short words without spaces; never use "end" as an id.',
  'Keep one diagram under about 25 boxes; group with subgraph (one per PC, room or app). Do not set colours or themes.',
]

const DOC_RULES = [
  'A document to read, comment on and keep: a plan, a guide, notes, a report. Write Markdown, not HTML (HTML tags show as text) and not a code block around the whole thing.',
  'Start with # and the title, then one or two sentences with the point. Use ## sections, short paragraphs, lists, tables, > quotes and - [ ] checklists where they help. Plain words, no filler.',
  'Put facts you checked, and say what you are not sure of. No placeholder text: leave a section out rather than write "to be added".',
  'A diagram goes in a ```mermaid block; Studio draws it.',
  ...MERMAID_RULES,
  'Links open in a new tab. Pictures from the internet do not load.',
  'Answer with the whole document each time. Your person can edit the text too: keep their changes.',
].join('\n')

const DIAGRAM_RULES = [
  'One Mermaid diagram: a network map, a flowchart, how apps connect, a timeline. The content is only the Mermaid source: no Markdown, no ``` around it, no explanation.',
  'Pick the kind that fits: flowchart TD for maps and steps (it is read in a tall panel; LR only for a few boxes in a row), sequenceDiagram for who calls whom, timeline or gantt for dates.',
  ...MERMAID_RULES,
  'Say on the arrows what goes over them ("asks", "events", "backs up nightly"). Draw only what you know is there; mark a guess with a dotted arrow (-.->) and the word "maybe".',
  'Answer with the whole diagram each time.',
].join('\n')

const SLIDES_RULES = [
  `A slide deck in Markdown. A line with only --- goes between two slides (at most ${ARTIFACT_LIMITS.slides}). No HTML, no front matter, no code block around the whole thing.`,
  'The first slide is the title: # Title and one line under it. Every other slide starts with ## and says one thing, as a sentence people remember ("Backups run every night"), not a topic ("Backups").',
  `At most 5 short bullets or one table or one diagram on a slide, never over ${ARTIFACT_LIMITS.slideWords} words. Split a full slide in two.`,
  'A diagram goes in a ```mermaid block; Studio draws it. On a slide keep it under 8 boxes, and wide (flowchart LR).',
  ...MERMAID_RULES.slice(0, 2),
  'Your person steps through with the arrow keys. Pictures from the internet do not load.',
  'Answer with the whole deck each time.',
].join('\n')

const DOC_STARTER = `# Moving the backups

Backups run on one PC today. This plan moves a second copy to another PC, so one broken disk loses nothing.

## What changes

| What | Today | After |
|---|---|---|
| Copies | 1 | 2 |
| When | Sunday | every night |

\`\`\`mermaid
flowchart LR
  apps["Apps"] -->|"every night"| one["Backup PC"]
  one -->|"copy"| two["Second PC"]
\`\`\`

## Steps

- [ ] Check there is room on the second PC
- [ ] Copy once by hand and open three files
- [ ] Turn on the nightly copy

## What could go wrong

The second PC sleeps at night. Turn that off first, or the copy never runs.
`

const DIAGRAM_STARTER = `flowchart LR
  subgraph house["Main PC"]
    models["Models"]
    chat["Chat app"]
  end
  subgraph wall["Around the house"]
    tablet["Wall tablet"]
    phone["Phone"]
  end
  tablet -->|"asks"| chat
  phone -->|"asks"| chat
  chat -->|"runs a model"| models
`

const SLIDES_STARTER = `# Backups, in three slides

What we have, what is missing, what we do next

---

## Every app is saved once a week

- One copy, on one PC
- A broken disk loses up to seven days

---

## A nightly second copy fixes that

\`\`\`mermaid
flowchart LR
  apps["Apps"] -->|"every night"| one["Backup PC"]
  one -->|"copy"| two["Second PC"]
\`\`\`
`

const REACT_STARTER = `import React, { useState } from "react";

export default function App({ data }) {
  const [count, setCount] = useState(0);
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 24 }}>
      <h1 style={{ margin: 0 }}>{data.title}</h1>
      <p>{data.subtitle}</p>
      <button onClick={() => setCount(count + 1)}>Clicked {count} times</button>
    </main>
  );
}
`

const DASHBOARD_STARTER = `import React from "react";

function Stat({ label, value, unit }) {
  return (
    <div style={{ padding: 16, borderRadius: 12, background: "rgba(127,127,127,.12)", minWidth: 140, flex: 1 }}>
      <div style={{ fontSize: 13, opacity: 0.7 }}>{label}</div>
      <div style={{ fontSize: 30, fontWeight: 700 }}>{value}<span style={{ fontSize: 15, opacity: 0.7 }}> {unit}</span></div>
    </div>
  );
}

function Bars({ rows }) {
  const top = Math.max(1, ...rows.map(r => r.value));
  return (
    <svg viewBox={\`0 0 \${rows.length * 40} 120\`} role="img" aria-label="GPU use per card" style={{ width: "100%", maxWidth: 320 }}>
      {rows.map((r, i) => (
        <g key={r.name}>
          <rect x={i * 40 + 8} y={100 - (r.value / top) * 90} width={24} height={(r.value / top) * 90} rx={4} fill="currentColor" opacity={0.6} />
          <text x={i * 40 + 20} y={115} fontSize={10} textAnchor="middle" fill="currentColor">{r.name}</text>
        </g>
      ))}
    </svg>
  );
}

export default function App({ data }) {
  const down = data.services.filter(s => !s.up);
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 20, display: "grid", gap: 16 }}>
      <h1 style={{ margin: 0, fontSize: 22 }}>{data.title}</h1>
      <p style={{ margin: 0 }} role="status">{down.length ? \`\${down.length} down: \${down.map(s => s.name).join(", ")}\` : "Everything is up"}</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
        {data.stats.map(s => <Stat key={s.label} {...s} />)}
      </div>
      <Bars rows={data.gpus} />
      <small style={{ opacity: 0.6 }}>Data from {new Date(data.at).toLocaleString()}</small>
    </main>
  );
}
`

const WEBSITE_STARTER = `import React from "react";

export default function App({ data }) {
  return (
    <div style={{ fontFamily: "system-ui, sans-serif", lineHeight: 1.5 }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "16px 24px", flexWrap: "wrap", gap: 12 }}>
        <strong>{data.name}</strong>
        <nav style={{ display: "flex", gap: 16 }}>
          {data.sections.map(s => <a key={s.id} href={\`#\${s.id}\`}>{s.title}</a>)}
        </nav>
      </header>
      <section style={{ padding: "64px 24px", textAlign: "center" }}>
        <h1 style={{ fontSize: "clamp(28px, 6vw, 48px)", margin: 0 }}>{data.tagline}</h1>
        <p style={{ maxWidth: 560, margin: "16px auto" }}>{data.intro}</p>
        <a href="#contact" style={{ display: "inline-block", padding: "12px 20px", borderRadius: 8, background: "#2f6fed", color: "white", textDecoration: "none" }}>{data.action}</a>
      </section>
      {data.sections.map(s => (
        <section key={s.id} id={s.id} style={{ padding: "40px 24px", maxWidth: 880, margin: "0 auto" }}>
          <h2>{s.title}</h2>
          <p>{s.text}</p>
        </section>
      ))}
      <footer style={{ padding: 24, opacity: 0.7 }}>© {data.name}</footer>
    </div>
  );
}
`

const WIDGET_STARTER = JSON.stringify({
  title: 'Water',
  color: 'blue',
  icon: 'drop',
  custom: {
    layout: {
      type: 'column', gap: 6, children: [
        { type: 'row', gap: 6, children: [{ type: 'icon', icon: 'drop' }, { type: 'text', text: 'Water', bold: true }] },
        { type: 'text', text: '{{counter.cups}} of {{goal.cups}} cups', size: 'xl', bold: true },
        { type: 'progress', value: 'counter.cups', max: 'goal.cups' },
        { type: 'row', gap: 6, children: [
          { type: 'button', text: '+ Cup', action: { do: 'counter.add', counter: 'cups' } },
          { type: 'button', text: 'Undo', action: { do: 'counter.undo', counter: 'cups' } },
        ] },
      ],
    },
    counters: { cups: { goal: 8, daily: true } },
    lists: {},
  },
}, null, 2)

const json = (value: unknown) => JSON.stringify(value, null, 2)

/** Studio's own types. Editing one on the Artifacts page stores your copy. */
export const BUILT_IN_TYPES: ArtifactType[] = [
  {
    id: 'widget', name: 'Widget', stack: 'widget', builtIn: true, updatedAt: 0,
    about: 'A home screen widget for the Studio Own Android app: a few numbers, a list or buttons from the house.',
    rules: WIDGET_RULES,
    // Only for the sketch on the Artifacts page: on the phone, bindings read live house data.
    sample: json({ next: { title: 'Dentist', at: 1798819200000 }, tasks: { open: 3 }, today: { count: 2 }, approvals: { count: 1 } }),
    starter: WIDGET_STARTER,
    checks: ['widget-kept', 'widget-bindings'],
  },
  {
    id: 'dashboard', name: 'Dashboard', stack: 'react', builtIn: true, updatedAt: 0,
    about: 'A page of numbers and charts about something (GPUs, services, money, a project), from data.',
    rules: DASHBOARD_RULES,
    sample: json({
      title: 'House at a glance',
      at: '2026-12-20T18:00:00Z',
      stats: [{ label: 'Models loaded', value: 4, unit: '' }, { label: 'VRAM used', value: 41, unit: 'GB' }, { label: 'Requests today', value: 1280, unit: '' }],
      gpus: [{ name: 'MI50 0', value: 82 }, { name: 'MI50 1', value: 64 }, { name: 'P4', value: 12 }, { name: 'Pro VII', value: 40 }],
      services: [{ name: 'Argos', up: true }, { name: 'FAITH', up: true }, { name: 'Immich', up: false }],
    }),
    starter: DASHBOARD_STARTER,
    checks: ['uses-data', 'alt-text', 'no-filler', 'local-files'],
  },
  {
    id: 'website', name: 'Website design', stack: 'react', builtIn: true, updatedAt: 0,
    about: 'A web page or site design (landing page, product page, portfolio) as one React page.',
    rules: WEBSITE_RULES,
    sample: json({
      name: 'Fellas Hub',
      tagline: 'Everything at home, in one place',
      intro: 'Calendars, lists and the house in one page for the whole family.',
      action: 'Get started',
      sections: [
        { id: 'features', title: 'Features', text: 'Shared calendars, grocery lists and a wall board.' },
        { id: 'contact', title: 'Contact', text: 'Ask Wizard for an invite.' },
      ],
    }),
    starter: WEBSITE_STARTER,
    checks: ['alt-text', 'no-filler', 'local-files'],
  },
  {
    id: 'react', name: 'React app', stack: 'react', builtIn: true, updatedAt: 0,
    about: 'The default: any small interactive thing (a tool, a calculator, a game, a form) as one React component.',
    rules: REACT_RULES,
    sample: json({ title: 'Hello', subtitle: 'Change me' }),
    starter: REACT_STARTER,
    checks: ['alt-text', 'no-filler', 'local-files'],
  },
  {
    id: 'document', name: 'Document', stack: 'doc', builtIn: true, updatedAt: 0,
    about: 'Something to read and keep: a plan, a guide, notes, a report. Text with tables, checklists and diagrams.',
    rules: DOC_RULES, sample: '{}', starter: DOC_STARTER,
    checks: ['title', 'no-filler', 'local-files'],
  },
  {
    id: 'diagram', name: 'Diagram', stack: 'diagram', builtIn: true, updatedAt: 0,
    about: 'One drawing of how things connect or happen: a network map, a flowchart, a timeline.',
    rules: DIAGRAM_RULES, sample: '{}', starter: DIAGRAM_STARTER,
    checks: ['no-filler'],
  },
  {
    id: 'slides', name: 'Slides', stack: 'slides', builtIn: true, updatedAt: 0,
    about: 'A slide deck to present or step through, one point per slide.',
    rules: SLIDES_RULES, sample: '{}', starter: SLIDES_STARTER,
    checks: ['slide-titles', 'slide-length', 'no-filler', 'local-files'],
  },
]

export const builtInType = (id: string) => BUILT_IN_TYPES.find(t => t.id === id)

// --- Cleaning what comes in -------------------------------------------------------

export function oneLine(value: unknown, max: number): string {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

/** Multi-line text: newlines kept, other control characters dropped, cut at `max`. */
export function block(value: unknown, max: number): string {
  return String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max)
}

/** A type as it may be saved: known stack, checks of that stack only, text within its limits. */
export function sanitizeType(raw: unknown, base?: ArtifactType): Omit<ArtifactType, 'builtIn' | 'edited' | 'updatedAt'> {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const stack = (ARTIFACT_STACKS as readonly string[]).includes(String(input.stack)) ? input.stack as ArtifactStack : (base?.stack ?? 'react')
  const allowed = shouldChecks(stack)
  const checks = Array.isArray(input.checks) ? input.checks.map(String).filter(id => allowed.includes(id)) : (base?.checks ?? []).filter(id => allowed.includes(id))
  return {
    id: String(input.id ?? base?.id ?? ''),
    name: oneLine(input.name ?? base?.name, ARTIFACT_LIMITS.name),
    stack,
    about: oneLine(input.about ?? base?.about, ARTIFACT_LIMITS.about),
    rules: block(input.rules ?? base?.rules, ARTIFACT_LIMITS.rules),
    sample: block(input.sample ?? base?.sample ?? '{}', ARTIFACT_LIMITS.sample),
    starter: block(input.starter ?? base?.starter, ARTIFACT_LIMITS.starter),
    checks: [...new Set(checks)],
  }
}

/** JSON text, or the reason it isn't. Empty text is `{}`. */
export function parseJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  if (!text.trim()) return { ok: true, value: {} }
  try { return { ok: true, value: JSON.parse(text) } } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message.slice(0, 160) : String(error) }
  }
}

/** The tool's short answer for a type: what the model needs to make one. */
export function typeBrief(type: ArtifactType, extras: { layoutGuide?: string; feeds?: string[] } = {}) {
  return {
    id: type.id,
    name: type.name,
    stack: type.stack,
    about: type.about,
    rules: type.rules.replace('{{LAYOUT_GUIDE}}', extras.layoutGuide || ''),
    sample: type.sample,
    starter: type.starter,
    checks: [...mustChecks(type.stack), ...type.checks].map(id => `${id}: ${checkInfo(id)?.about ?? ''}`),
    ...(extras.feeds?.length ? { feeds: extras.feeds } : {}),
  }
}
