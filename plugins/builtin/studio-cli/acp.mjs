import { spawn } from 'node:child_process'

/**
 * One `studio-cli acp` program: JSON-RPC 2.0, one message per line on stdin/stdout
 * (the Agent Client Protocol). The program asks back (`session/request_permission`);
 * `onRequest` answers. `onUpdate` gets every `session/update`.
 */
export function startAcp({ command, args, cwd, env, onUpdate, onRequest, onStderr }) {
  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const waiting = new Map()
  let seq = 0, buffer = '', ended = false, failure = null, errors = ''
  const exited = new Promise(resolve => {
    const finish = error => {
      if (ended) return
      ended = true
      failure = error
      for (const { reject } of waiting.values()) reject(error)
      waiting.clear()
      resolve()
    }
    child.on('error', error => finish(error.code === 'ENOENT'
      ? new Error(`The studio-cli program wasn't found (${command}). Install it on the Studio machine or set STUDIO_CLI_BIN.`)
      : new Error(`Couldn't start studio-cli: ${error.message}`)))
    child.on('close', code => finish(new Error(`studio-cli stopped${code === null ? '' : ` (exit ${code})`}${errors.trim() ? `: ${errors.trim().slice(-600)}` : ''}`)))
  })
  const write = message => {
    if (ended || !child.stdin.writable) return
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }
  child.stdin.on('error', () => {})
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); onStderr?.(chunk) })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buffer += chunk
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at).trim()
      buffer = buffer.slice(at + 1)
      if (!line) continue
      let message
      try { message = JSON.parse(line) } catch { continue }
      if (message.method && message.id !== undefined) {
        Promise.resolve().then(() => onRequest(message.method, message.params || {}))
          .then(result => write({ id: message.id, result }), error => write({ id: message.id, error: { code: -32603, message: String(error?.message || error) } }))
      } else if (message.method) {
        if (message.method === 'session/update') onUpdate?.(message.params || {})
      } else if (waiting.has(String(message.id))) {
        const { resolve, reject } = waiting.get(String(message.id))
        waiting.delete(String(message.id))
        if (message.error) reject(Object.assign(new Error(String(message.error.message || 'studio-cli refused the request')), { code: message.error.code }))
        else resolve(message.result ?? null)
      }
    }
  })
  return {
    call(method, params) {
      if (ended) return Promise.reject(failure)
      const id = ++seq
      return new Promise((resolve, reject) => { waiting.set(String(id), { resolve, reject }); write({ id, method, params }) })
    },
    notify(method, params) { write({ method, params }) },
    /** Close stdin (studio-cli leaves on its own), then make sure it is gone. */
    async close(graceMs = 2000) {
      if (ended) return
      try { child.stdin.end() } catch {}
      const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, graceMs)
      await exited
      clearTimeout(timer)
    },
    get ended() { return ended },
  }
}
