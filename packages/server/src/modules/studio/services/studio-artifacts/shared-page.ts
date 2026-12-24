import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { isPaper, parseJson, type ArtifactType } from '../../../../../../shared/artifacts'
import { hasDiagram, paperDocument } from '../../../../../../shared/artifact-paper'
import { PREVIEW_CSP, previewDocument } from '../../../../../../shared/artifact-preview'
import { checkArtifact } from './checks'
import type { StoredShare } from './store'

/**
 * The page behind a link (docs/artifacts.md). It is opened on Studio's own
 * address, so the answer's CSP sandboxes it: the page gets no origin, and
 * the artifact's code can't reach Studio's cookies, storage or API even when
 * the person who opens it is signed in.
 */

/** React's and Mermaid's browser builds: dist/server/assets/artifact-runtime in a build (scripts/build-server.mjs), node_modules in development. */
const FILES = {
  react: 'react/umd/react.production.min.js',
  reactDom: 'react-dom/umd/react-dom.production.min.js',
  mermaid: 'mermaid/dist/mermaid.min.js',
} as const
const loaded = new Map<string, Promise<string>>()

function runtimeFile(name: keyof typeof FILES): Promise<string> {
  const have = loaded.get(name)
  if (have) return have
  const path = [
    resolve(__dirname, 'assets', 'artifact-runtime', `${name}.js`),
    resolve(__dirname, '../../../../../../../node_modules', FILES[name]),
  ].find(existsSync)
  const text = path ? readFile(path, 'utf8') : Promise.reject(new Error(`Studio's build is missing ${name} for shared artifacts. Rebuild Studio.`))
  loaded.set(name, text)
  text.catch(() => loaded.delete(name))
  return text
}

/** Text may open its links in a new tab; code gets scripts and nothing else. */
export const sharedCsp = (stack: string) =>
  `sandbox allow-scripts${isPaper(stack) ? ' allow-popups allow-popups-to-escape-sandbox' : ''}; ${PREVIEW_CSP}; frame-ancestors 'none'`

/** The page, or null when the copy no longer passes the checks it must (Studio's rules got stricter since). */
export async function sharedPage(share: StoredShare): Promise<string | null> {
  // The copy keeps its own stack: its type may be changed or gone by now.
  const outcome = await checkArtifact(share.content, { stack: share.stack, checks: [] as string[] } as ArtifactType)
  if (!outcome.passed) return null
  const options = { title: share.title, alone: true }
  if (isPaper(share.stack)) {
    return paperDocument(share.stack, outcome.compiled, hasDiagram(outcome.compiled) ? await runtimeFile('mermaid') : '', randomUUID(), options)
  }
  const data = parseJson(share.data)
  const [react, reactDom] = await Promise.all([runtimeFile('react'), runtimeFile('reactDom')])
  return previewDocument(outcome.compiled, data.ok ? data.value : {}, { react, reactDom }, randomUUID(), options)
}

/** One answer for every link that doesn't open, so it says nothing about why. */
export const GONE_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>Link not working</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 20px}h1{font-size:1.4em}</style></head>
<body><h1>This link doesn't work any more</h1><p>It ended or was turned off. Ask the person who sent it for a new one.</p></body></html>`
