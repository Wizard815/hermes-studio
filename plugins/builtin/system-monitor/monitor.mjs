import { readFile, readdir, statfs } from 'node:fs/promises'
import { arch, hostname, release } from 'node:os'
import { createPortableSampler } from './portable.mjs'

/**
 * btop-style numbers for the System page, read straight from Linux's /proc (the plugin
 * can't bring an npm package with it). Windows and macOS use portable.mjs instead. Rates (CPU %, network, a process's CPU) are the
 * change since the previous sample, so the first sample after start shows 0 for them.
 * `root` points tests at a fake /proc tree.
 */

const MAX_PROCESSES = 400
const SNAPSHOT_TTL_MS = 1500
const CLOCK_TICKS = 100 // USER_HZ; 100 on every Linux build Studio runs on.
const PAGE_BYTES = 4096
const PSEUDO_FS = /^(tmpfs|devtmpfs|overlay|squashfs|proc|sysfs|cgroup2?|nsfs|autofs|fuse\..*|devpts|mqueue|debugfs|tracefs|securityfs|pstore|bpf|configfs|hugetlbfs|ramfs|binfmt_misc|fusectl|efivarfs|rpc_pipefs|nfsd)$/i

const round = (value, digits = 1) => Math.round((Number(value) || 0) * 10 ** digits) / 10 ** digits

export function parseCpuTimes(statText) {
  const lines = statText.split('\n').filter(line => /^cpu\d* /.test(line))
  return lines.map(line => {
    const values = line.trim().split(/\s+/).slice(1).map(Number)
    const idle = (values[3] || 0) + (values[4] || 0)
    const total = values.slice(0, 8).reduce((sum, value) => sum + (value || 0), 0)
    return { idle, total }
  })
}

export function parseMeminfo(text) {
  const kb = name => Number(text.match(new RegExp(`^${name}:\\s+(\\d+)`, 'm'))?.[1] || 0) * 1024
  const total = kb('MemTotal'), available = kb('MemAvailable') || kb('MemFree')
  return { totalBytes: total, usedBytes: Math.max(0, total - available), availableBytes: available, swapTotalBytes: kb('SwapTotal'), swapUsedBytes: Math.max(0, kb('SwapTotal') - kb('SwapFree')) }
}

export function parseNetDev(text) {
  return text.split('\n').slice(2).map(line => line.trim()).filter(Boolean).map(line => {
    const [iface, rest] = line.split(':')
    const values = rest.trim().split(/\s+/).map(Number)
    return { iface: iface.trim(), rx: values[0] || 0, tx: values[8] || 0 }
  }).filter(item => item.iface !== 'lo')
}

/** `pid (comm) S ppid ...`: comm may hold spaces and parentheses, so split at the last ")". */
export function parseProcStat(text) {
  const close = text.lastIndexOf(')')
  const name = text.slice(text.indexOf('(') + 1, close)
  const fields = text.slice(close + 2).trim().split(/\s+/)
  return { name, state: fields[0], parentPid: Number(fields[1]) || 0, cpuTicks: (Number(fields[11]) || 0) + (Number(fields[12]) || 0), rssPages: Number(fields[21]) || 0 }
}

export function parsePasswd(text) {
  const users = new Map()
  for (const line of text.split('\n')) {
    const [name, , uid] = line.split(':')
    if (name && uid !== undefined) users.set(Number(uid), name)
  }
  return users
}

export function createMonitor({ root = '', now = Date.now, pid = process.pid, fsStat = statfs, platform = process.platform, portable } = {}) {
  const path = p => `${root}${p}`
  const read = p => readFile(path(p), 'utf8')
  let previous = null
  let cached = null
  let hostInfo = null
  let portableSample = null

  async function host() {
    hostInfo ??= (async () => {
      const os = await read('/etc/os-release').catch(() => '')
      const cpuinfo = await read('/proc/cpuinfo').catch(() => '')
      return {
        hostname: hostname(), platform: process.platform,
        distro: os.match(/^PRETTY_NAME="?([^"\n]*)"?/m)?.[1] || '',
        release: release(), arch: arch(),
        cpuModel: cpuinfo.match(/^model name\s*:\s*(.*)$/m)?.[1]?.trim() || '',
      }
    })()
    return hostInfo
  }

  async function processes(memTotal, elapsed, before, users) {
    const pids = (await readdir(path('/proc')).catch(() => [])).filter(name => /^\d+$/.test(name))
    const ticks = new Map()
    const list = []
    let running = 0
    await Promise.all(pids.map(async id => {
      try {
        const [stat, status, cmdline] = await Promise.all([read(`/proc/${id}/stat`), read(`/proc/${id}/status`).catch(() => ''), read(`/proc/${id}/cmdline`).catch(() => '')])
        const info = parseProcStat(stat)
        const n = Number(id)
        ticks.set(n, info.cpuTicks)
        if (info.state === 'R') running++
        const was = before?.get(n)
        const cpuPercent = was !== undefined && elapsed > 0 ? ((info.cpuTicks - was) / CLOCK_TICKS) / elapsed * 100 : 0
        const uid = Number(status.match(/^Uid:\s+(\d+)/m)?.[1])
        const rss = info.rssPages * PAGE_BYTES
        list.push({
          pid: n, parentPid: info.parentPid, name: info.name, user: users.get(uid) || (Number.isFinite(uid) ? String(uid) : ''),
          state: info.state, cpuPercent: round(Math.max(0, cpuPercent)), memPercent: round(memTotal ? rss / memTotal * 100 : 0), memRssBytes: rss,
          command: cmdline.replace(/\0+$/, '').replace(/\0/g, ' ').slice(0, 500) || `[${info.name}]`,
        })
      } catch { /* the process ended while we read it */ }
    }))
    list.sort((a, b) => b.cpuPercent - a.cpuPercent || b.memRssBytes - a.memRssBytes)
    return { total: list.length, running, list: list.slice(0, MAX_PROCESSES), ticks }
  }

  async function disks() {
    const mounts = await read('/proc/mounts').catch(() => '')
    const seen = new Set()
    const out = []
    for (const line of mounts.split('\n')) {
      const [fs, mount, type] = line.split(' ')
      if (!fs || !mount || PSEUDO_FS.test(type) || !fs.startsWith('/') || seen.has(fs)) continue
      seen.add(fs)
      try {
        const s = await fsStat(mount.replace(/\\040/g, ' '))
        const size = s.blocks * s.bsize
        if (!size) continue
        const used = (s.blocks - s.bfree) * s.bsize
        out.push({ mount, fs, type, sizeBytes: size, usedBytes: used, percent: round(used / (used + s.bavail * s.bsize) * 100) })
      } catch { /* not readable from here */ }
    }
    return out
  }

  async function collect() {
    if (platform !== 'linux' && !root) {
      if (platform !== 'darwin' && platform !== 'win32') throw Object.assign(new Error(`The System page works on Linux, Windows and macOS, not ${platform}.`), { status: 501 })
      portableSample ??= portable || createPortableSampler({ platform, now, pid })
      return portableSample()
    }
    const at = now()
    const [stat, meminfo, loadavg, uptime, netdev, passwd] = await Promise.all([
      read('/proc/stat'), read('/proc/meminfo'), read('/proc/loadavg').catch(() => ''), read('/proc/uptime').catch(() => '0'),
      read('/proc/net/dev').catch(() => ''), read('/etc/passwd').catch(() => ''),
    ])
    const cpu = parseCpuTimes(stat)
    const memory = parseMeminfo(meminfo)
    const net = parseNetDev(netdev)
    const elapsed = previous ? (at - previous.at) / 1000 : 0
    const percent = (item, i) => {
      const was = previous?.cpu[i]
      if (!was || item.total <= was.total) return 0
      return round(100 * (1 - (item.idle - was.idle) / (item.total - was.total)))
    }
    const procs = await processes(memory.totalBytes, elapsed, previous?.ticks, parsePasswd(passwd))
    const snapshot = {
      timestamp: at,
      host: { ...(await host()), uptimeSeconds: Math.round(Number(uptime.split(' ')[0]) || 0) },
      cpu: { percent: percent(cpu[0], 0), cores: cpu.slice(1).map((item, i) => percent(item, i + 1)), loadAverage: loadavg.split(' ').slice(0, 3).map(Number).filter(value => Number.isFinite(value)).map(value => round(value, 2)) },
      memory,
      disks: await disks(),
      network: net.map(item => {
        const was = previous?.net.find(old => old.iface === item.iface)
        return { iface: item.iface, rxBytesPerSec: was && elapsed > 0 ? Math.max(0, Math.round((item.rx - was.rx) / elapsed)) : null, txBytesPerSec: was && elapsed > 0 ? Math.max(0, Math.round((item.tx - was.tx) / elapsed)) : null }
      }),
      processes: { total: procs.total, running: procs.running, list: procs.list },
      serverPid: pid,
    }
    previous = { at, cpu, net, ticks: procs.ticks }
    return snapshot
  }

  /** One sample shared by every viewer for a moment, so several open pages do not multiply the cost. */
  return function snapshot() {
    if (cached && now() - cached.at < SNAPSHOT_TTL_MS) return cached.snapshot
    const next = collect()
    cached = { at: now(), snapshot: next }
    next.catch(() => { if (cached?.snapshot === next) cached = null })
    return next
  }
}

/** Ends a process. Refuses init and kernel threads' low pids, and the Studio server itself (plugins run inside it). */
export function signalProcess(pid, signal, kill = process.kill.bind(process), self = process.pid) {
  if (!Number.isInteger(pid) || pid <= 4) throw Object.assign(new Error('That process cannot be ended from Studio'), { status: 400 })
  if (pid === self) throw Object.assign(new Error('This is the Studio server itself'), { status: 400 })
  if (signal !== 'SIGTERM' && signal !== 'SIGKILL') throw Object.assign(new Error('Invalid signal'), { status: 400 })
  try {
    kill(pid, signal)
  } catch (error) {
    if (error.code === 'ESRCH') throw Object.assign(new Error('The process has already exited'), { status: 404 })
    if (error.code === 'EPERM') throw Object.assign(new Error('Studio is not allowed to end that process'), { status: 403 })
    throw error
  }
}
