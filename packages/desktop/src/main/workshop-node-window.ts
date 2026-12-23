// The local "Workshop node" window: a desktop-owned page (data: URL, own
// partition, restricted preload) to set up and switch the Workshop node.
// Only this window's main frame may call the workshop-node IPC.
import { BrowserWindow, ipcMain, safeStorage, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { WorkshopNode, type KeyBox } from './workshop-node'

const CHANNEL = 'studio-workshop-node'

export const electronKeyBox: KeyBox = {
  // "basic_text" on Linux means no keychain: the key would be plain text.
  available: () => safeStorage.isEncryptionAvailable()
    && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
  seal: plain => safeStorage.encryptString(plain).toString('base64'),
  open: sealed => safeStorage.decryptString(Buffer.from(sealed, 'base64')),
}

/** Studio's theme as the desktop reads it (native-device-appearance.ts). */
export type StudioAppearance = { scheme: string; values: Record<string, string> } | null

// Only these tokens reach the page, and only as values that look like CSS
// colors, lengths or font lists: Studio's page never supplies CSS or scripts here.
const THEME_KEYS = ['text', 'secondary', 'accent', 'onAccent', 'error', 'background', 'card', 'input', 'cardBorder', 'inputBorder', 'cardRadius', 'inputRadius', 'font'] as const

export function workshopNodeTheme(appearance: StudioAppearance): { scheme: 'light' | 'dark'; values: Record<string, string> } | null {
  if (!appearance) return null
  const values: Record<string, string> = {}
  for (const key of THEME_KEYS) {
    const value = appearance.values?.[key]
    if (typeof value === 'string' && value.length <= 200 && /^[\w\s#%.,()'"-]*$/.test(value) && !/url\(|expression|;|[{}<>]/i.test(value)) values[key] = value
  }
  return { scheme: appearance.scheme === 'light' ? 'light' : 'dark', values }
}

/** Styles shared by the desktop's own setup windows (Workshop node, Forgejo runner). */
export const DEVICE_WINDOW_STYLE = `:root{color-scheme:light dark;--bg:#191919;--card:#232323;--input:#191919;--line:#3d3d3d;--text:#f2f2f2;--muted:#a9a9a9;--accent:#f2f2f2;--on-accent:#191919;--ok:#7bd88f;--warn:#f0c674;--bad:#ff9a9a;--radius:8px;--font:system-ui,-apple-system,Segoe UI,sans-serif}
@media (prefers-color-scheme:light){:root:not([data-scheme]){--bg:#f6f5f2;--card:#fff;--input:#fff;--line:#d9d6cf;--text:#1d1d1d;--muted:#5f5f5f;--accent:#1d1d1d;--on-accent:#fff;--ok:#1f7a38;--warn:#8a5a00;--bad:#b3261e}}
:root[data-scheme=light]{--muted:#5f5f5f;--bad:#b3261e;--ok:#1f7a38;--warn:#8a5a00}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 var(--font)}
main{max-width:560px;margin:0 auto;padding:24px;display:flex;flex-direction:column;gap:16px}
h1{font-size:20px;margin:0}p{margin:0;color:var(--muted)}
section{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:16px;display:flex;flex-direction:column;gap:12px}
label{display:flex;flex-direction:column;gap:4px;font-weight:600}
label span{font-weight:400;color:var(--muted);font-size:12px}
input,select{font:inherit;color:var(--text);background:var(--input);border:1px solid var(--line);border-radius:6px;padding:8px 10px;min-height:40px}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.buttons{display:flex;gap:8px;flex-wrap:wrap}
button{font:inherit;min-height:44px;padding:8px 16px;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--text);cursor:pointer}
button.primary{background:var(--accent);color:var(--on-accent);border-color:var(--accent)}
button:disabled{opacity:.5;cursor:default}
:focus-visible{outline:2px solid #d4a72c;outline-offset:2px}
#status{font-weight:600}#status[data-state=running]{color:var(--ok)}#status[data-state=starting]{color:var(--warn)}
#status[data-state=no-docker],#status[data-state=stopped]{color:var(--bad)}
#error{color:var(--bad)}pre{max-height:220px;overflow:auto;white-space:pre-wrap;margin:0;font:12px/1.5 ui-monospace,Menlo,Consolas,monospace}
`

/** applyTheme(theme): Studio's colours on a setup window; system light/dark when there is none. */
export const DEVICE_WINDOW_THEME_SCRIPT = `const themeVars = { text: '--text', secondary: '--muted', background: '--bg', card: '--card', cardBorder: '--line', input: '--input', accent: '--accent', onAccent: '--on-accent', error: '--bad', cardRadius: '--radius', font: '--font' }
function applyTheme(theme) {
  const root = document.documentElement
  if (!theme) { root.removeAttribute('data-scheme'); return }
  root.dataset.scheme = theme.scheme
  root.style.colorScheme = theme.scheme
  for (const [key, name] of Object.entries(themeVars)) {
    if (theme.values[key]) root.style.setProperty(name, theme.values[key]); else root.style.removeProperty(name)
  }
}
`

export class WorkshopNodeWindow {
  private window: BrowserWindow | null = null
  private url = ''
  private progress = ''

  constructor(
    private readonly node: WorkshopNode,
    private readonly onChange: () => void = () => undefined,
    private readonly appearance: () => StudioAppearance = () => null,
  ) {
    ipcMain.handle(`${CHANNEL}:state`, async event => {
      this.authorize(event)
      return { settings: this.node.settings(), status: await this.node.status(), progress: this.progress, theme: workshopNodeTheme(this.appearance()) }
    })
    ipcMain.handle(`${CHANNEL}:save`, (event, input: unknown, key: unknown) => {
      this.authorize(event)
      this.node.save(input, key)
      return this.node.settings()
    })
    ipcMain.handle(`${CHANNEL}:start`, async event => {
      this.authorize(event)
      try {
        await this.node.start(line => { this.progress = line; this.notify() })
      } finally {
        this.progress = ''
        this.notify()
      }
    })
    ipcMain.handle(`${CHANNEL}:stop`, async event => {
      this.authorize(event)
      await this.node.stop()
      this.notify()
    })
    ipcMain.handle(`${CHANNEL}:logs`, async event => {
      this.authorize(event)
      return this.node.logs()
    })
  }

  open(): void {
    if (this.window && !this.window.isDestroyed()) {
      this.window.show()
      this.window.focus()
      return
    }
    const window = new BrowserWindow({
      width: 620,
      height: 720,
      minWidth: 460,
      minHeight: 560,
      title: 'Workshop node',
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: join(__dirname, '..', 'preload', 'workshop-node.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: `workshop-node-ui-${randomUUID()}`,
      },
    })
    this.window = window
    this.url = 'data:text/html;charset=utf-8,' + encodeURIComponent(workshopNodeHtml())
    const contents = window.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    contents.on('will-redirect', event => event.preventDefault())
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    window.once('ready-to-show', () => window.show())
    window.on('closed', () => { this.window = null; this.onChange() })
    void contents.loadURL(this.url).catch(() => undefined)
  }

  private notify(): void {
    this.onChange()
    if (this.window && !this.window.isDestroyed()) this.window.webContents.send(`${CHANNEL}:changed`)
  }

  private authorize(event: IpcMainInvokeEvent): void {
    const window = this.window
    if (!window || window.isDestroyed() || event.sender !== window.webContents
      || event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== this.url) {
      throw new Error('Workshop node controls require the local Workshop node window')
    }
  }
}

export function workshopNodeHtml(): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Workshop node</title>
<style>
${DEVICE_WINDOW_STYLE}</style></head><body><main>
<h1>Workshop node</h1>
<p>This computer runs Workshop jobs for the main Workshop through its own Docker. It dials out to Workshop; nothing listens on this computer.</p>
<section aria-labelledby="status-title">
  <h2 id="status-title" style="font-size:15px;margin:0">Status</h2>
  <div id="status" role="status" aria-live="polite">Checking…</div>
  <div id="detail" aria-live="polite"></div>
  <div class="buttons">
    <button id="start" class="primary">Turn on</button>
    <button id="stop">Turn off</button>
    <button id="logs">Show log</button>
  </div>
  <div id="error" role="alert"></div>
  <pre id="log" hidden></pre>
</section>
<form id="form"><section aria-labelledby="setup-title">
  <h2 id="setup-title" style="font-size:15px;margin:0">Setup</h2>
  <label for="hubUrl">Workshop address<span>The main Workshop, for example http://192.168.20.5:8175</span></label>
  <input id="hubUrl" name="hubUrl" type="url" required autocomplete="off">
  <label for="nodeName">This computer's name<span>Its hive name. On Workshop, add WORKSHOP_NODEKEY_&lt;NAME&gt; for it.</span></label>
  <input id="nodeName" name="nodeName" required autocomplete="off" pattern="[a-z0-9][a-z0-9_\\-]{0,63}">
  <label for="key">Node key<span id="keyhint">The same key as WORKSHOP_NODEKEY_&lt;NAME&gt; on Workshop, 24 characters or more.</span></label>
  <input id="key" name="key" type="password" autocomplete="new-password" data-1p-ignore data-lpignore="true" data-bwignore="true">
  <div class="row">
    <label for="cpus">CPUs to lend<input id="cpus" name="cpus" type="number" min="1" max="256" step="0.5" required></label>
    <label for="memoryMb">Memory to lend (MB)<input id="memoryMb" name="memoryMb" type="number" min="1024" step="256" required></label>
  </div>
  <label for="gpu">GPU for jobs<select id="gpu" name="gpu"><option value="">None</option><option value="nvidia">NVIDIA (all cards)</option><option value="dri">AMD or Intel (/dev/dri, Linux)</option></select></label>
  <label for="image">Image<span>Leave as workshop:latest to build it from the Workshop repo the first time.</span></label>
  <input id="image" name="image" autocomplete="off">
  <div class="buttons"><button class="primary" type="submit">Save</button></div>
  <div id="saved" role="status" aria-live="polite"></div>
</section></form>
</main>
<script>
const api = window.workshopNode
const $ = id => document.getElementById(id)
const words = {
  'no-docker': 'Docker is not running',
  off: 'Off',
  running: 'On and connected',
  starting: 'On, not connected yet',
  stopped: 'Stopped',
}
let busy = false
function setBusy(value) { busy = value; for (const id of ['start', 'stop', 'logs']) $(id).disabled = value }
function showError(err) { $('error').textContent = err ? String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : '' }
${DEVICE_WINDOW_THEME_SCRIPT}
async function refresh() {
  try {
    const { settings, status, progress, theme } = await api.state()
    applyTheme(theme)
    $('status').dataset.state = status.state
    $('status').textContent = progress || words[status.state] || status.state
    $('detail').textContent = status.state === 'no-docker'
      ? 'Start Docker Desktop (Windows, macOS) or the docker service (Linux), then try again. ' + (status.detail || '')
      : (status.detail || '')
    if (!document.activeElement || document.activeElement.tagName !== 'INPUT') {
      for (const name of ['hubUrl', 'nodeName', 'cpus', 'memoryMb', 'image', 'gpu']) $(name).value = settings[name] ?? ''
    }
    $('key').placeholder = settings.hasKey ? 'Saved (leave blank to keep it)' : ''
    $('keyhint').textContent = settings.keychain
      ? 'The same key as WORKSHOP_NODEKEY_<NAME> on Workshop, 24 characters or more. Kept in this computer\\'s keychain.'
      : 'This computer has no keychain, so the key cannot be kept safely here.'
    $('start').textContent = status.state === 'off' || status.state === 'no-docker' ? 'Turn on' : 'Restart'
    $('stop').disabled = busy || status.state === 'off' || status.state === 'no-docker'
  } catch (err) { showError(err) }
}
$('form').addEventListener('submit', async event => {
  event.preventDefault(); showError(''); $('saved').textContent = ''
  const data = Object.fromEntries(new FormData($('form')))
  const key = data.key; delete data.key
  try { await api.save(data, key); $('key').value = ''; $('saved').textContent = 'Saved'; await refresh() } catch (err) { showError(err) }
})
$('start').addEventListener('click', async () => {
  showError(''); setBusy(true)
  try { await api.start() } catch (err) { showError(err) } finally { setBusy(false); await refresh() }
})
$('stop').addEventListener('click', async () => {
  showError(''); setBusy(true)
  try { await api.stop() } catch (err) { showError(err) } finally { setBusy(false); await refresh() }
})
$('logs').addEventListener('click', async () => {
  try { $('log').hidden = false; $('log').textContent = (await api.logs()) || 'No log yet' } catch (err) { showError(err) }
})
api.onChange(() => { void refresh() })
void refresh()
setInterval(() => { if (!busy) void refresh() }, 5000)
</script></body></html>`
}
