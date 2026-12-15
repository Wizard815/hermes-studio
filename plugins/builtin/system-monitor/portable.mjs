import { execFile } from 'node:child_process'
import { arch, cpus, freemem, hostname, loadavg, release, totalmem, uptime } from 'node:os'
import { basename } from 'node:path'

/**
 * The System page's numbers on Windows and macOS, where there is no /proc. CPU and memory come
 * from Node's `os`; processes, disks, network and swap from the system's own tools, always with
 * argument arrays (no shell): `ps`, `df`, `netstat`, `sysctl` and `vm_stat` on macOS, one
 * PowerShell call (CIM) on Windows. Same snapshot shape as the Linux reader in monitor.mjs.
 */

const MAX_PROCESSES = 400
const round = (value, digits = 1) => Math.round((Number(value) || 0) * 10 ** digits) / 10 ** digits

/** Runs a program with arguments and gives back its stdout. */
export function runProgram(file, args, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(String(stdout)))
  })
}

/** Busy and total CPU time per core from os.cpus(). */
export function cpuTimes(list) {
  return list.map(({ times }) => {
    const total = times.user + times.nice + times.sys + times.irq + times.idle
    return { idle: times.idle, total }
  })
}

/** `ps -axww -o pid=,ppid=,user=,state=,%cpu=,rss=,args=`; rss in KiB. */
export function parsePs(text) {
  const out = []
  for (const line of text.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(.*)$/)
    if (!match) continue
    const command = match[7].trim()
    out.push({
      pid: Number(match[1]), parentPid: Number(match[2]), user: match[3], state: match[4][0] || '',
      cpuPercent: round(Number(match[5])), memRssBytes: Number(match[6]) * 1024,
      name: basename(command.split(/\s+/)[0] || '') || command, command: command.slice(0, 500),
    })
  }
  return out
}

/** `df -kP`: real disks only (a /dev device), sizes in KiB. */
export function parseDf(text) {
  const out = []
  const seen = new Set()
  for (const line of text.split('\n').slice(1)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 6 || !parts[0].startsWith('/dev/') || seen.has(parts[0])) continue
    const [fs, blocks, used, available] = parts
    const mount = parts.slice(5).join(' ')
    // macOS lists the same APFS container under system volumes; keep / and real volumes.
    if (mount.startsWith('/System/Volumes/') && mount !== '/System/Volumes/Data') continue
    seen.add(fs)
    const size = Number(blocks) * 1024, usedBytes = Number(used) * 1024
    if (!size) continue
    out.push({ mount, fs, type: '', sizeBytes: size, usedBytes, percent: round(usedBytes / (usedBytes + Number(available) * 1024) * 100) })
  }
  return out
}

/** `netstat -ibn`: the link-level row per interface has the byte counters. */
export function parseNetstat(text) {
  const lines = text.split('\n')
  const head = lines[0]?.trim().split(/\s+/) || []
  const rx = head.indexOf('Ibytes'), tx = head.indexOf('Obytes')
  const out = new Map()
  if (rx < 0 || tx < 0) return []
  for (const line of lines.slice(1)) {
    const parts = line.trim().split(/\s+/)
    if (!parts[0] || parts[0].startsWith('lo') || !/^<Link#/.test(parts[2] || '')) continue
    // Rows without an address have one column fewer.
    const shift = parts.length === head.length ? 0 : head.length - parts.length
    const iface = parts[0].replace(/\*$/, '')
    if (!out.has(iface)) out.set(iface, { iface, rx: Number(parts[rx - shift]) || 0, tx: Number(parts[tx - shift]) || 0 })
  }
  return [...out.values()].filter(item => item.rx || item.tx)
}

/** `vm_stat` pages: available = free + inactive + speculative + purgeable. */
export function parseVmStat(text) {
  const size = Number(text.match(/page size of (\d+) bytes/)?.[1] || 4096)
  const pages = name => Number(text.match(new RegExp(`^${name}:\\s+(\\d+)`, 'm'))?.[1] || 0)
  return (pages('Pages free') + pages('Pages inactive') + pages('Pages speculative') + pages('Pages purgeable')) * size
}

/** `sysctl -n vm.swapusage`: "total = 2048.00M  used = 1024.00M  free = ..." */
export function parseSwapUsage(text) {
  const bytes = name => {
    const match = text.match(new RegExp(`${name} = ([\\d.]+)([KMGT])`))
    return match ? Number(match[1]) * 1024 ** ({ K: 1, M: 2, G: 3, T: 4 }[match[2]]) : 0
  }
  return { swapTotalBytes: Math.round(bytes('total')), swapUsedBytes: Math.round(bytes('used')) }
}

/** One PowerShell call: processes (CIM, cumulative CPU in 100 ns units), fixed disks, adapters, page file. */
export const WINDOWS_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  '$p = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize,KernelModeTime,UserModeTime',
  '$d = Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID,Size,FreeSpace,FileSystem',
  '$n = Get-NetAdapterStatistics | Select-Object Name,ReceivedBytes,SentBytes',
  '$s = Get-CimInstance Win32_PageFileUsage | Select-Object AllocatedBaseSize,CurrentUsage',
  '[pscustomobject]@{ processes=@($p); disks=@($d); network=@($n); swap=@($s) } | ConvertTo-Json -Depth 3 -Compress',
].join('; ')

export function parseWindows(json) {
  const data = typeof json === 'string' ? JSON.parse(json || '{}') : json || {}
  const list = value => Array.isArray(value) ? value : value ? [value] : []
  return {
    processes: list(data.processes).map(p => ({
      pid: Number(p.ProcessId) || 0, parentPid: Number(p.ParentProcessId) || 0, name: String(p.Name || '').replace(/\.exe$/i, ''),
      command: String(p.CommandLine || p.Name || '').slice(0, 500), memRssBytes: Number(p.WorkingSetSize) || 0,
      cpuSeconds: ((Number(p.KernelModeTime) || 0) + (Number(p.UserModeTime) || 0)) / 1e7,
    })).filter(p => p.pid > 0),
    disks: list(data.disks).filter(d => Number(d.Size) > 0).map(d => {
      const size = Number(d.Size), used = size - (Number(d.FreeSpace) || 0)
      return { mount: String(d.DeviceID || ''), fs: String(d.DeviceID || ''), type: String(d.FileSystem || ''), sizeBytes: size, usedBytes: used, percent: round(used / size * 100) }
    }),
    network: list(data.network).map(n => ({ iface: String(n.Name || ''), rx: Number(n.ReceivedBytes) || 0, tx: Number(n.SentBytes) || 0 })),
    swap: list(data.swap).reduce((sum, s) => ({ swapTotalBytes: sum.swapTotalBytes + (Number(s.AllocatedBaseSize) || 0) * 1024 ** 2, swapUsedBytes: sum.swapUsedBytes + (Number(s.CurrentUsage) || 0) * 1024 ** 2 }), { swapTotalBytes: 0, swapUsedBytes: 0 }),
  }
}

/**
 * Samples for macOS (`darwin`) and Windows (`win32`). `run` and `os` are swappable for tests.
 * Rates (CPU %, network, a Windows process's CPU) are the change since the previous sample.
 */
export function createPortableSampler({ platform = process.platform, run = runProgram, now = Date.now, pid = process.pid, os = { cpus, totalmem, freemem, loadavg, uptime } } = {}) {
  let previous = null
  const host = { hostname: hostname(), platform, distro: platform === 'darwin' ? 'macOS' : 'Windows', release: release(), arch: arch(), cpuModel: os.cpus()[0]?.model?.trim() || '' }

  async function mac() {
    const [ps, df, netstat, vm, swap] = await Promise.all([
      run('ps', ['-axww', '-o', 'pid=,ppid=,user=,state=,%cpu=,rss=,args=']).catch(() => ''),
      run('df', ['-kP']).catch(() => ''),
      run('netstat', ['-ibn']).catch(() => ''),
      run('vm_stat', []).catch(() => ''),
      run('sysctl', ['-n', 'vm.swapusage']).catch(() => ''),
    ])
    const processes = parsePs(ps)
    return { processes, disks: parseDf(df), network: parseNetstat(netstat), available: parseVmStat(vm), swap: parseSwapUsage(swap) }
  }

  async function windows() {
    const parsed = parseWindows(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT], 20_000))
    return { ...parsed, available: 0 }
  }

  return async function sample() {
    const at = now()
    const elapsed = previous ? (at - previous.at) / 1000 : 0
    const cpu = cpuTimes(os.cpus())
    const data = platform === 'win32' ? await windows() : await mac()
    const percent = (item, i) => {
      const was = previous?.cpu[i]
      if (!was || item.total <= was.total) return 0
      return round(100 * (1 - (item.idle - was.idle) / (item.total - was.total)))
    }
    const all = cpu.reduce((sum, item) => ({ idle: sum.idle + item.idle, total: sum.total + item.total }), { idle: 0, total: 0 })
    const allWas = previous ? previous.cpu.reduce((sum, item) => ({ idle: sum.idle + item.idle, total: sum.total + item.total }), { idle: 0, total: 0 }) : null
    const total = os.totalmem()
    const available = data.available || os.freemem()
    const cores = cpu.length || 1
    const seconds = new Map()
    const list = data.processes.map(p => {
      let cpuPercent = p.cpuPercent ?? 0
      if (p.cpuSeconds !== undefined) {
        seconds.set(p.pid, p.cpuSeconds)
        const was = previous?.seconds.get(p.pid)
        // Windows counts CPU time over all cores; show it like top does (100% = one core).
        cpuPercent = was !== undefined && elapsed > 0 ? round(Math.max(0, p.cpuSeconds - was) / elapsed * 100) : 0
      }
      return {
        pid: p.pid, parentPid: p.parentPid, name: p.name, user: p.user || '', state: p.state || '',
        cpuPercent: round(Math.min(cpuPercent, cores * 100)), memPercent: round(total ? p.memRssBytes / total * 100 : 0), memRssBytes: p.memRssBytes, command: p.command,
      }
    }).sort((a, b) => b.cpuPercent - a.cpuPercent || b.memRssBytes - a.memRssBytes)
    const snapshot = {
      timestamp: at,
      host: { ...host, uptimeSeconds: Math.round(os.uptime()) },
      cpu: {
        percent: allWas && all.total > allWas.total ? round(100 * (1 - (all.idle - allWas.idle) / (all.total - allWas.total))) : 0,
        cores: cpu.map(percent),
        loadAverage: platform === 'win32' ? [] : os.loadavg().map(value => round(value, 2)),
      },
      memory: { totalBytes: total, usedBytes: Math.max(0, total - available), availableBytes: available, swapTotalBytes: data.swap.swapTotalBytes, swapUsedBytes: data.swap.swapUsedBytes },
      disks: data.disks,
      network: data.network.map(item => {
        const was = previous?.network.find(old => old.iface === item.iface)
        return { iface: item.iface, rxBytesPerSec: was && elapsed > 0 ? Math.max(0, Math.round((item.rx - was.rx) / elapsed)) : null, txBytesPerSec: was && elapsed > 0 ? Math.max(0, Math.round((item.tx - was.tx) / elapsed)) : null }
      }),
      processes: { total: list.length, running: list.filter(p => p.state === 'R').length, list: list.slice(0, MAX_PROCESSES) },
      serverPid: pid,
    }
    previous = { at, cpu, network: data.network, seconds }
    return snapshot
  }
}
