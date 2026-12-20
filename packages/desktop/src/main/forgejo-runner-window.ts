// The local "Forgejo" window: Studio's sign-in to Forgejo (a button to
// Settings → Git forges) and the switch that makes this PC a Forgejo runner.
// A desktop-owned page (data: URL, own partition, restricted preload); only
// this window's main frame may call the forgejo-runner IPC.
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { ForgejoRunner, FORGEJO_RUNNER_DEFAULT_LABELS } from './forgejo-runner'
import { DEVICE_WINDOW_STYLE, DEVICE_WINDOW_THEME_SCRIPT, workshopNodeTheme, type StudioAppearance } from './workshop-node-window'

const CHANNEL = 'studio-forgejo-runner'

export class ForgejoRunnerWindow {
  private window: BrowserWindow | null = null
  private url = ''
  private progress = ''

  constructor(
    private readonly runner: ForgejoRunner,
    /** Shows Studio's main window on Settings → Git forges. */
    private readonly openStudioForges: () => void,
    private readonly appearance: () => StudioAppearance = () => null,
  ) {
    ipcMain.handle(`${CHANNEL}:state`, async event => {
      this.authorize(event)
      return { settings: this.runner.settings(), status: await this.runner.status(), progress: this.progress, theme: workshopNodeTheme(this.appearance()) }
    })
    ipcMain.handle(`${CHANNEL}:save`, (event, input: unknown, token: unknown) => {
      this.authorize(event)
      this.runner.save(input, token)
      return this.runner.settings()
    })
    ipcMain.handle(`${CHANNEL}:start`, async event => {
      this.authorize(event)
      try {
        await this.runner.start(line => { this.progress = line; this.notify() })
      } finally {
        this.progress = ''
        this.notify()
      }
    })
    ipcMain.handle(`${CHANNEL}:stop`, async event => {
      this.authorize(event)
      await this.runner.stop()
      this.notify()
    })
    ipcMain.handle(`${CHANNEL}:logs`, async event => {
      this.authorize(event)
      return this.runner.logs()
    })
    ipcMain.handle(`${CHANNEL}:open-studio-forges`, event => {
      this.authorize(event)
      this.openStudioForges()
    })
  }

  open(): void {
    if (this.window && !this.window.isDestroyed()) {
      this.window.show()
      this.window.focus()
      return
    }
    const window = new BrowserWindow({
      width: 640,
      height: 780,
      minWidth: 460,
      minHeight: 560,
      title: 'Forgejo',
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: join(__dirname, '..', 'preload', 'forgejo-runner.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: `forgejo-runner-ui-${randomUUID()}`,
      },
    })
    this.window = window
    this.url = 'data:text/html;charset=utf-8,' + encodeURIComponent(forgejoRunnerHtml())
    const contents = window.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    contents.on('will-redirect', event => event.preventDefault())
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    window.once('ready-to-show', () => window.show())
    window.on('closed', () => { this.window = null })
    void contents.loadURL(this.url).catch(() => undefined)
  }

  private notify(): void {
    if (this.window && !this.window.isDestroyed()) this.window.webContents.send(`${CHANNEL}:changed`)
  }

  private authorize(event: IpcMainInvokeEvent): void {
    const window = this.window
    if (!window || window.isDestroyed() || event.sender !== window.webContents
      || event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== this.url) {
      throw new Error('Forgejo runner controls require the local Forgejo window')
    }
  }
}

export function forgejoRunnerHtml(): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Forgejo</title>
<style>
${DEVICE_WINDOW_STYLE}
textarea{font:inherit;color:var(--text);background:var(--input);border:1px solid var(--line);border-radius:6px;padding:8px 10px;min-height:64px;resize:vertical}
</style></head><body><main>
<h1>Forgejo</h1>
<section aria-labelledby="studio-title">
  <h2 id="studio-title" style="font-size:15px;margin:0">Studio's sign-in</h2>
  <p>Studio's chats use your Forgejo for repos, issues and runner jobs. The address and token live in Studio's Settings → Git forges, in the active Hermes profile.</p>
  <div class="buttons"><button id="forges">Open Settings → Git forges</button></div>
</section>
<section aria-labelledby="status-title">
  <h2 id="status-title" style="font-size:15px;margin:0">This computer as a runner</h2>
  <p>Forgejo Actions jobs with this runner's labels run here. Jobs run in the runner's own Docker inside a container, never this computer's Docker, and get no Docker socket. The runner dials out to Forgejo; nothing listens on this computer.</p>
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
  <h2 id="setup-title" style="font-size:15px;margin:0">Runner setup</h2>
  <label for="instanceUrl">Forgejo address<span>For example http://192.168.20.5:3030</span></label>
  <input id="instanceUrl" name="instanceUrl" type="url" required autocomplete="off">
  <label for="runnerName">Runner name<span>How it shows in Forgejo's runner list, for example this computer's name.</span></label>
  <input id="runnerName" name="runnerName" required autocomplete="off">
  <label for="token">Registration token<span id="tokenhint">From Forgejo: Site administration, an organization or a repo → Actions → Runners → Create new runner. Used once, then deleted.</span></label>
  <input id="token" name="token" type="password" autocomplete="new-password" data-1p-ignore data-lpignore="true" data-bwignore="true">
  <label for="labels">Labels<span>One per line, name:docker://image. Workflows pick this runner with runs-on: name.</span></label>
  <textarea id="labels" name="labels" autocomplete="off" spellcheck="false"></textarea>
  <div class="row">
    <label for="capacity">Jobs at a time<input id="capacity" name="capacity" type="number" min="1" max="8" step="1" required></label>
    <label for="cpus">CPUs to lend<input id="cpus" name="cpus" type="number" min="1" max="256" step="0.5" required></label>
  </div>
  <label for="memoryMb">Memory to lend (MB)<input id="memoryMb" name="memoryMb" type="number" min="1024" step="256" required></label>
  <div class="row">
    <label for="runnerImage">Runner image<input id="runnerImage" name="runnerImage" autocomplete="off"></label>
    <label for="dockerImage">Docker image<input id="dockerImage" name="dockerImage" autocomplete="off"></label>
  </div>
  <div class="buttons"><button class="primary" type="submit">Save</button></div>
  <div id="saved" role="status" aria-live="polite"></div>
</section></form>
</main>
<script>
const api = window.forgejoRunner
const $ = id => document.getElementById(id)
const words = {
  'no-docker': 'Docker is not running',
  off: 'Off',
  running: 'On and connected to Forgejo',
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
    const editing = document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)
    if (!editing) {
      for (const name of ['instanceUrl', 'runnerName', 'capacity', 'cpus', 'memoryMb', 'runnerImage', 'dockerImage']) $(name).value = settings[name] ?? ''
      $('labels').value = (settings.labels || []).join('\\n')
    }
    $('token').placeholder = settings.hasToken ? 'Saved, used at the next Turn on' : settings.registered ? 'Registered (no token needed)' : ''
    $('tokenhint').textContent = settings.keychain
      ? 'From Forgejo: Site administration, an organization or a repo → Actions → Runners → Create new runner. Kept in this computer\\'s keychain until it is used once, then deleted.'
      : 'This computer has no keychain, so the token cannot be kept safely here.'
    $('start').textContent = status.state === 'off' || status.state === 'no-docker' ? 'Turn on' : 'Restart'
    $('stop').disabled = busy || status.state === 'off' || status.state === 'no-docker'
  } catch (err) { showError(err) }
}
$('labels').placeholder = ${JSON.stringify(FORGEJO_RUNNER_DEFAULT_LABELS)}
$('forges').addEventListener('click', () => { api.openStudioForges().catch(showError) })
$('form').addEventListener('submit', async event => {
  event.preventDefault(); showError(''); $('saved').textContent = ''
  const data = Object.fromEntries(new FormData($('form')))
  const token = data.token; delete data.token
  data.labels = String(data.labels || '').split(/\\n/)
  try { await api.save(data, token); $('token').value = ''; $('saved').textContent = 'Saved'; await refresh() } catch (err) { showError(err) }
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
