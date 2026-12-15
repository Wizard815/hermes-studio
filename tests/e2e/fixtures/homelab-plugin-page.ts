// Mounts one built-in plugin's page (plugins/builtin/<id>/client.mjs) the way Studio's plugin
// page does, with a stand-in context: rpc calls go to POST /__rpc/<method>, which the spec
// answers; confirm shows a small dialog; navigate and notify are written out for the spec.
const params = new URLSearchParams(location.search)
const plugin = params.get('plugin') || ''
const root = document.getElementById('app')!
const route = Object.assign(document.createElement('pre'), { id: 'route' }); route.dataset.testid = 'route'
const notices = Object.assign(document.createElement('pre'), { id: 'notices' }); notices.dataset.testid = 'notices'
const page = document.createElement('div')
root.append(page, route, notices)

function confirmDialog(message: string): Promise<boolean> {
  return new Promise(done => {
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.append(Object.assign(document.createElement('p'), { textContent: message }))
    for (const [label, answer] of [['Cancel', false], ['Confirm', true]] as const) {
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label })
      button.onclick = () => { dialog.remove(); done(answer) }
      dialog.append(button)
    }
    document.body.append(dialog)
  })
}

const ctx = {
  rpc: {
    async call(method: string, input?: unknown) {
      const response = await fetch(`/__rpc/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input ?? null) })
      const body = await response.json()
      if (!response.ok) throw new Error(body?.error || `rpc ${method} failed`)
      return body
    },
  },
  ui: {
    notify: (message: string, level = 'info') => { notices.textContent += `${level}: ${message}\n` },
    confirm: confirmDialog,
    navigate: (to: string) => { route.textContent = to },
  },
  lifecycle: { add: () => undefined },
  location: { query: {} },
}

const module = await import(/* @vite-ignore */ `/@fs/${params.get('root')}/plugins/builtin/${plugin}/client.mjs`)
await module.mount(page, ctx)
