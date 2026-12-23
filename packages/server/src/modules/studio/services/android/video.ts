// Live H.264 screens for phones and tablets, through scrcpy's own server
// (assets/scrcpy, Apache-2.0). Studio pushes it over adb, starts it with
// app_process and reads its video socket through an adb port forward. Nothing
// is installed on the device, and the process ends with the last viewer.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { existsSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { join, resolve } from 'node:path'

export const SCRCPY_VERSION = '3.3.4'
const JAR = `scrcpy-server-v${SCRCPY_VERSION}.jar`
const REMOTE_JAR = '/data/local/tmp/ekko-scrcpy-server.jar'
const H264 = 0x68323634
const MAX_PACKET = 16 * 1024 * 1024
const START_TIMEOUT_MS = 10_000
/** A viewer who joins late gets the packets since the last key frame; past this they wait for the next one. */
const MAX_REPLAY = 300

export function scrcpyServerJar(): string | null {
  return [
    join(__dirname, 'assets', 'scrcpy', JAR),
    resolve(__dirname, '..', '..', '..', '..', 'assets', 'scrcpy', JAR),
    join(process.cwd(), 'dist', 'server', 'assets', 'scrcpy', JAR),
    join(process.cwd(), 'packages', 'server', 'src', 'assets', 'scrcpy', JAR),
  ].find(existsSync) ?? null
}

export interface VideoPacket {
  /** SPS and PPS: they come before the first key frame and again when the screen turns. */
  config: boolean
  key: boolean
  /** Microseconds. */
  pts: number
  data: Buffer
}

/** Splits scrcpy's video socket: [codec u32, width u32, height u32], then packets of [flags+pts u64, size u32, data]. */
export class ScrcpyReader {
  private pending: Buffer = Buffer.alloc(0)
  private dummy = true
  size: { width: number; height: number } | null = null

  push(chunk: Buffer): VideoPacket[] {
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk
    if (this.dummy) {
      if (!this.pending.length) return []
      // One zero byte says that the server, and not only adb, answered.
      this.pending = this.pending.subarray(1)
      this.dummy = false
    }
    if (!this.size) {
      if (this.pending.length < 12) return []
      if (this.pending.readUInt32BE(0) !== H264) throw new Error('The device did not send H.264 video')
      this.size = { width: this.pending.readUInt32BE(4), height: this.pending.readUInt32BE(8) }
      this.pending = this.pending.subarray(12)
    }
    const packets: VideoPacket[] = []
    while (this.pending.length >= 12) {
      const flags = this.pending.readUInt32BE(0)
      const length = this.pending.readUInt32BE(8)
      if (length > MAX_PACKET) throw new Error('The video stream is damaged')
      if (this.pending.length < 12 + length) break
      packets.push({
        config: (flags & 0x80000000) !== 0,
        key: (flags & 0x40000000) !== 0,
        pts: (flags & 0x3fffffff) * 2 ** 32 + this.pending.readUInt32BE(4),
        data: Buffer.from(this.pending.subarray(12, 12 + length)),
      })
      this.pending = this.pending.subarray(12 + length)
    }
    return packets
  }
}

/** The picture size in an H.264 SPS (Annex B), so taps follow the screen when it turns. */
export function spsSize(config: Buffer): { width: number; height: number } | null {
  let start = -1
  for (let i = 0; i + 3 < config.length; i++) {
    if (config[i] === 0 && config[i + 1] === 0 && config[i + 2] === 1 && (config[i + 3] & 31) === 7) { start = i + 4; break }
  }
  if (start < 0) return null
  const bytes: number[] = []
  for (let i = start, zeros = 0; i < config.length; i++) {
    // 00 00 03 is an escape, 00 00 01 (or 00 00 00) starts the next unit.
    if (zeros >= 2 && config[i] === 3) { zeros = 0; continue }
    if (zeros >= 2 && config[i] <= 1) break
    zeros = config[i] === 0 ? zeros + 1 : 0
    bytes.push(config[i])
  }
  let at = 0
  const bit = () => {
    if (at >= bytes.length * 8) throw new RangeError('short SPS')
    const value = (bytes[at >> 3] >> (7 - (at & 7))) & 1
    at += 1
    return value
  }
  const bits = (n: number) => { let v = 0; for (let i = 0; i < n; i++) v = v * 2 + bit(); return v }
  const ue = () => { let zeros = 0; while (!bit()) zeros += 1; return 2 ** zeros - 1 + bits(zeros) }
  const se = () => { const v = ue(); return v % 2 ? (v + 1) / 2 : -v / 2 }
  try {
    const profile = bits(8)
    bits(16)
    ue()
    let chroma = 1
    let separate = 0
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
      chroma = ue()
      if (chroma === 3) separate = bit()
      ue(); ue(); bit()
      if (bit()) {
        for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
          if (!bit()) continue
          let last = 8
          let next = 8
          for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
            if (next) next = (last + se() + 256) % 256
            if (next) last = next
          }
        }
      }
    }
    ue()
    const order = ue()
    if (order === 0) ue()
    else if (order === 1) { bit(); se(); se(); for (let n = ue(); n > 0; n--) se() }
    ue(); bit()
    const mbWidth = ue() + 1
    const mapHeight = ue() + 1
    const frameOnly = bit()
    if (!frameOnly) bit()
    bit()
    let width = mbWidth * 16
    let height = mapHeight * 16 * (2 - frameOnly)
    if (bit()) {
      const unitX = separate || chroma === 0 || chroma === 3 ? 1 : 2
      const unitY = (separate || chroma !== 1 ? 1 : 2) * (2 - frameOnly)
      const [left, right, top, bottom] = [ue(), ue(), ue(), ue()]
      width -= unitX * (left + right)
      height -= unitY * (top + bottom)
    }
    return width > 0 && height > 0 ? { width, height } : null
  } catch {
    return null
  }
}

export interface VideoHubDeps {
  /** Runs adb and resolves with its stdout. */
  adb(args: string[], timeoutMs?: number): Promise<{ stdout: Buffer }>
  /** Starts adb and leaves it running (the server lives as long as this process). */
  spawnAdb?(args: string[]): ChildProcess
  adbBinary(): string
  /** False when adb runs on another machine: its forwarded port is not reachable here. */
  available(): boolean
  jar?(): string | null
  startTimeoutMs?: number
  log(message: string): void
}

export type PacketListener = (packet: VideoPacket) => void

interface VideoFeed {
  viewers: Map<PacketListener, (reason: string) => void>
  size: { width: number; height: number } | null
  config: VideoPacket | null
  /** Packets since the last key frame. Null: too many to replay. */
  recent: VideoPacket[] | null
  stopped: boolean
  stop: () => void
}

/** One scrcpy server per device, shared by its viewers and stopped with the last one. */
export class VideoHub {
  private feeds = new Map<string, VideoFeed>()

  constructor(private readonly deps: VideoHubDeps) {}

  available(): boolean {
    return this.deps.available() && Boolean((this.deps.jar ?? scrcpyServerJar)())
  }

  /** The size of the live picture, while someone watches it. */
  size(serial: string): { width: number; height: number } | null {
    return this.feeds.get(serial)?.size ?? null
  }

  watch(serial: string, onPacket: PacketListener, onEnd: (reason: string) => void): () => void {
    let feed = this.feeds.get(serial)
    if (!feed) {
      feed = { viewers: new Map(), size: null, config: null, recent: [], stopped: false, stop: () => {} }
      this.feeds.set(serial, feed)
      const started = feed
      void this.start(serial, started).catch(error => this.end(serial, started, (error as Error).message || 'live video failed'))
    }
    const current = feed
    if (current.config) onPacket(current.config)
    for (const packet of current.recent ?? []) onPacket(packet)
    current.viewers.set(onPacket, onEnd)
    return () => {
      current.viewers.delete(onPacket)
      if (!current.viewers.size) this.drop(serial, current)
    }
  }

  close(reason?: string): void {
    for (const [serial, feed] of [...this.feeds]) {
      if (reason) this.end(serial, feed, reason)
      else this.drop(serial, feed)
    }
  }

  private drop(serial: string, feed: VideoFeed) {
    if (this.feeds.get(serial) === feed) this.feeds.delete(serial)
    if (feed.stopped) return
    feed.stopped = true
    feed.stop()
  }

  private end(serial: string, feed: VideoFeed, reason: string) {
    if (feed.stopped) return
    this.deps.log(`[android] live video for ${serial} ended (${reason})`)
    const viewers = [...feed.viewers.values()]
    feed.viewers.clear()
    this.drop(serial, feed)
    for (const onEnd of viewers) onEnd(reason)
  }

  private publish(feed: VideoFeed, packet: VideoPacket) {
    if (packet.config) {
      feed.config = packet
      feed.recent = []
      feed.size = spsSize(packet.data) ?? feed.size
    } else if (packet.key) {
      feed.recent = [packet]
    } else if (feed.recent) {
      feed.recent.push(packet)
      if (feed.recent.length > MAX_REPLAY) feed.recent = null
    }
    for (const listener of [...feed.viewers.keys()]) listener(packet)
  }

  private async start(serial: string, feed: VideoFeed) {
    const jar = (this.deps.jar ?? scrcpyServerJar)()
    if (!jar) throw new Error('the scrcpy server file is missing')
    await this.deps.adb(['-s', serial, 'push', jar, REMOTE_JAR], 30_000)
    if (feed.stopped) return
    const scid = randomInt(1, 0x7fffffff).toString(16).padStart(8, '0')
    const port = Number((await this.deps.adb(['-s', serial, 'forward', 'tcp:0', `localabstract:scrcpy_${scid}`])).stdout.toString('utf8').trim())
    const unforward = () => { void this.deps.adb(['-s', serial, 'forward', '--remove', `tcp:${port}`]).catch(() => undefined) }
    if (!Number.isInteger(port) || port <= 0) throw new Error('adb did not open a port')
    if (feed.stopped) { unforward(); return }

    const args = ['-s', serial, 'shell', `CLASSPATH=${REMOTE_JAR}`, 'app_process', '/', 'com.genymobile.scrcpy.Server', SCRCPY_VERSION,
      `scid=${scid}`, 'log_level=warn', 'tunnel_forward=true', 'audio=false', 'control=false', 'send_device_meta=false',
      // Watching must not change the device: don't wake it, and leave no helper behind.
      'power_on=false', 'cleanup=false',
      'video_codec=h264', 'max_size=1280', 'max_fps=30', 'video_bit_rate=4000000', 'video_codec_options=i-frame-interval=2']
    const child = (this.deps.spawnAdb ?? (list => spawn(this.deps.adbBinary(), list, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })))(args)
    let socket: Socket | null = null
    let retry: NodeJS.Timeout | null = null
    let output = ''
    const reader = new ScrcpyReader()
    const timeout = setTimeout(() => this.end(serial, feed, output.trim() || 'the device sent no video'), this.deps.startTimeoutMs ?? START_TIMEOUT_MS)
    feed.stop = () => {
      clearTimeout(timeout)
      if (retry) clearTimeout(retry)
      // Closing the socket ends the server on the device; the process here is only its shell.
      socket?.destroy()
      child.kill()
      unforward()
    }
    const note = (chunk: Buffer) => { output = (output + chunk.toString('utf8')).slice(-400) }
    child.stdout?.on('data', note)
    child.stderr?.on('data', note)
    child.on('error', error => this.end(serial, feed, error.message))
    child.on('exit', () => this.end(serial, feed, output.trim() || 'the screen server stopped'))

    const open = () => {
      if (feed.stopped) return
      let answered = false
      socket = connect(port, '127.0.0.1')
      socket.setNoDelay(true)
      socket.on('data', chunk => {
        answered = true
        try {
          for (const packet of reader.push(chunk)) {
            clearTimeout(timeout)
            this.publish(feed, packet)
          }
        } catch (error) { this.end(serial, feed, (error as Error).message) }
      })
      socket.on('error', () => { /* close follows */ })
      socket.on('close', () => {
        if (feed.stopped) return
        if (answered) return this.end(serial, feed, 'the video connection closed')
        // adb accepts at once and hangs up until the server on the device listens.
        retry = setTimeout(open, 100)
      })
    }
    open()
  }
}
