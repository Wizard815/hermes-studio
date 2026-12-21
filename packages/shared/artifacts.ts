/**
 * Artifacts (docs/artifacts.md), named after Claude's: things a Studio chat
 * makes for you to look at and keep, such as a phone widget, a dashboard or a
 * web page design. An artifact TYPE is the template that helps the model make
 * one: its rules, sample data, a starter and the checks the answer must pass.
 *
 * Two stacks: `react` (one React component, drawn in a sealed frame with no
 * network) and `widget` (a Studio Own custom widget layout, checked data that
 * is never run). React is the default.
 */

export const ARTIFACT_STACKS = ['react', 'widget'] as const
export type ArtifactStack = typeof ARTIFACT_STACKS[number]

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
  comments: 30,
  commentText: 1_000,
  target: 200,
  replies: 10,
  types: 40,
  perUser: 200,
} as const

export const DEFAULT_TYPE = 'react'
export const TYPE_ID = /^[a-z][a-z0-9-]{1,31}$/
export const ARTIFACT_ID = /^a_[A-Za-z0-9_-]{6,40}$/

/** `must` checks always run for their stack and block a save; `should` checks are the type's pick and only warn. */
export type CheckLevel = 'must' | 'should'

export interface CheckInfo { id: string; stack: ArtifactStack; level: CheckLevel; about: string }

export const ARTIFACT_CHECKS: CheckInfo[] = [
  { id: 'compiles', stack: 'react', level: 'must', about: 'The code compiles (JSX or TSX).' },
  { id: 'has-app', stack: 'react', level: 'must', about: 'It exports a component: export default function App, or a function named App.' },
  { id: 'imports', stack: 'react', level: 'must', about: 'It imports only from "react".' },
  { id: 'sealed', stack: 'react', level: 'must', about: 'No network, storage, eval, frames or script tags: the preview has none of them.' },
  { id: 'size', stack: 'react', level: 'must', about: `At most ${ARTIFACT_LIMITS.content / 1000} KB.` },
  { id: 'uses-data', stack: 'react', level: 'should', about: 'It reads the data prop instead of numbers typed into the code.' },
  { id: 'alt-text', stack: 'react', level: 'should', about: 'Every <img> has alt text.' },
  { id: 'no-filler', stack: 'react', level: 'should', about: 'No lorem ipsum, TODO or "placeholder" text.' },
  { id: 'local-files', stack: 'react', level: 'should', about: 'No pictures or fonts from the internet (they would not load): draw with CSS or SVG.' },
  { id: 'widget-valid', stack: 'widget', level: 'must', about: 'It is a widget layout the phone can draw, with at least one piece.' },
  { id: 'widget-kept', stack: 'widget', level: 'should', about: 'Nothing was dropped by the check (unknown piece types, colours or actions).' },
  { id: 'widget-bindings', stack: 'widget', level: 'should', about: 'Every {{binding}} starts with a known name, and every feed it reads exists.' },
]

export const checkInfo = (id: string) => ARTIFACT_CHECKS.find(check => check.id === id)
export const mustChecks = (stack: ArtifactStack) => ARTIFACT_CHECKS.filter(c => c.stack === stack && c.level === 'must').map(c => c.id)
export const shouldChecks = (stack: ArtifactStack) => ARTIFACT_CHECKS.filter(c => c.stack === stack && c.level === 'should').map(c => c.id)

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

/**
 * A note pinned to a spot in the preview (Claude-style comments). `new`: not
 * sent yet; `sent`: the chat has it; `answered`: the chat replied; `done`:
 * the chat (or you) closed it. A reply from you makes it `new` again.
 */
export const COMMENT_STATUSES = ['new', 'sent', 'answered', 'done'] as const
export type CommentStatus = typeof COMMENT_STATUSES[number]

export interface CommentReply { by: 'agent' | 'person'; text: string; at: number }

export interface ArtifactComment {
  id: string
  /** Across the page, 0-100 % of its width. */
  x: number
  /** Down the page in px from the top (the page scrolls), or % of the widget's height. */
  y: number
  /** What was under the click, in words: `heading "House at a glance"`, `chip "{{counter.cups}}"`. */
  target: string
  text: string
  /** The version it was left on (1 = first). */
  version: number
  status: CommentStatus
  replies: CommentReply[]
  /** False for a note on the whole artifact (the Change it box): x, y and target are unused. */
  spot: boolean
  at: number
}

export interface ArtifactVersion { content: string; data: string; at: number; by: 'agent' | 'person'; note: string }

export interface Artifact {
  id: string
  type: string
  title: string
  /** React: the component's code. Widget: the layout JSON. */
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
  /** Notes pinned on the preview, oldest first. */
  comments: ArtifactComment[]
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
