import { request } from 'node:http'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Docker Engine API over its local socket, for the System page: list, start/stop/restart,
 * logs. Studio's sandboxes and Test Lab keep their own client in core
 * (packages/server/src/modules/studio/services/system/docker.ts).
 */

const API = '/v1.41'
const CONTAINER_ID = /^[a-f0-9]{12,64}$/

/** The engine socket: DOCKER_HOST (unix:// or npipe://), then the platform default. */
export function dockerSocket(env = process.env, platform = process.platform) {
  const host = env.DOCKER_HOST?.trim()
  if (host?.startsWith('unix://')) return host.slice('unix://'.length)
  if (host?.startsWith('npipe://')) return host.slice('npipe://'.length).replace(/\//g, '\\')
  if (host) return null // tcp:// engines need TLS settings Studio does not hold.
  if (platform === 'win32') return '\\\\.\\pipe\\docker_engine'
  if (existsSync('/var/run/docker.sock')) return '/var/run/docker.sock'
  // Docker Desktop on macOS without the "default socket" setting.
  const desktop = join(homedir(), '.docker', 'run', 'docker.sock')
  return platform === 'darwin' && existsSync(desktop) ? desktop : null
}

function call(socketPath, method, path, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, method, path: `${API}${path}`, headers: { host: 'docker' }, timeout: timeoutMs }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks) }))
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('Docker did not answer in time')))
    req.on('error', reject)
    req.end()
  })
}

function engineError(status, body) {
  let message = body.toString('utf8').trim()
  try { message = JSON.parse(message).message || message } catch { /* plain text */ }
  return Object.assign(new Error(message || `Docker answered ${status}`), { status: status >= 400 && status < 600 ? status : 502 })
}

export function parseContainers(json) {
  return json.map(c => ({
    id: String(c.Id).slice(0, 12),
    name: String(c.Names?.[0] || c.Id).replace(/^\//, ''),
    image: String(c.Image || ''),
    state: String(c.State || ''),
    status: String(c.Status || ''),
    ports: [...new Set((c.Ports || []).filter(p => p.PublicPort).map(p => `${p.PublicPort}→${p.PrivatePort}/${p.Type}`))],
    ...(c.Labels?.['com.docker.compose.project'] ? { composeProject: String(c.Labels['com.docker.compose.project']) } : {}),
  })).sort((a, b) => (a.state === 'running' ? 0 : 1) - (b.state === 'running' ? 0 : 1) || a.name.localeCompare(b.name))
}

/** Logs come in frames of [stream, 0, 0, 0, u32 size] + payload unless the container has a TTY. */
export function demuxLogs(body) {
  const parts = []
  let i = 0
  while (i + 8 <= body.length && (body[i] === 1 || body[i] === 2 || body[i] === 0) && body[i + 1] === 0 && body[i + 2] === 0 && body[i + 3] === 0) {
    const size = body.readUInt32BE(i + 4)
    parts.push(body.subarray(i + 8, i + 8 + size))
    i += 8 + size
  }
  return (parts.length && i === body.length ? Buffer.concat(parts) : body).toString('utf8')
}

export function createDocker(socketPath = () => dockerSocket()) {
  const socket = () => {
    const path = socketPath()
    if (!path) throw Object.assign(new Error('Docker is not available here. Mount /var/run/docker.sock into the Studio container, or install Docker on this computer.'), { status: 503 })
    return path
  }
  return {
    async status() {
      const path = socketPath()
      if (!path) return { available: false }
      try {
        const res = await call(path, 'GET', '/version', 5_000)
        if (res.status !== 200) throw engineError(res.status, res.body)
        return { available: true, version: JSON.parse(res.body.toString('utf8')).Version }
      } catch (error) {
        return { available: false, error: error.message }
      }
    },
    async containers() {
      const res = await call(socket(), 'GET', '/containers/json?all=1')
      if (res.status !== 200) throw engineError(res.status, res.body)
      return parseContainers(JSON.parse(res.body.toString('utf8')))
    },
    async action(id, action) {
      if (!CONTAINER_ID.test(id)) throw Object.assign(new Error('Invalid container id'), { status: 400 })
      if (!['start', 'stop', 'restart'].includes(action)) throw Object.assign(new Error('Invalid action'), { status: 400 })
      const res = await call(socket(), 'POST', `/containers/${id}/${action}`, 60_000)
      if (res.status !== 204 && res.status !== 304) throw engineError(res.status, res.body)
    },
    async logs(id, tail = 200) {
      if (!CONTAINER_ID.test(id)) throw Object.assign(new Error('Invalid container id'), { status: 400 })
      const lines = Math.min(2000, Math.max(1, Math.round(Number(tail) || 200)))
      const res = await call(socket(), 'GET', `/containers/${id}/logs?stdout=1&stderr=1&timestamps=0&tail=${lines}`)
      if (res.status !== 200) throw engineError(res.status, res.body)
      return demuxLogs(res.body)
    },
  }
}
