import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { avcCodec } from '../../packages/client/src/utils/android-video'
import { ScrcpyReader, scrcpyServerJar, spsSize, VideoHub, type VideoPacket } from '../../packages/server/src/modules/studio/services/android/video'

/** Made by x264: 1280x720 baseline, cut down from 16-pixel blocks, with escape bytes. */
const LANDSCAPE = Buffer.from('000000016742c01fd9005005bb011000000300100000030320f18324800000000168cb83cb20', 'hex')

/** Baseline SPS for whole 16-pixel blocks, written bit by bit. */
function sps(width: number, height: number): Buffer {
  let bits = ''
  const ue = (n: number) => { const b = (n + 1).toString(2); bits += '0'.repeat(b.length - 1) + b }
  ue(0); ue(0); ue(2); ue(1); bits += '0'
  ue(width / 16 - 1); ue(height / 16 - 1)
  bits += '1' + '1' + '0' + '0' + '1'
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0')
  const body = bits.match(/.{8}/g)!.map(b => parseInt(b, 2))
  return Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, ...body, 0, 0, 0, 1, 0x68, 0xce])
}

function packet(kind: 'config' | 'key' | 'delta', pts: number, data: Buffer): Buffer {
  const head = Buffer.alloc(12)
  head.writeUInt32BE(kind === 'config' ? 0x80000000 : kind === 'key' ? 0x40000000 : 0, 0)
  head.writeUInt32BE(pts, 4)
  head.writeUInt32BE(data.length, 8)
  return Buffer.concat([head, data])
}

function header(width: number, height: number): Buffer {
  const head = Buffer.alloc(13)
  head.write('h264', 1, 'ascii')
  head.writeUInt32BE(width, 5)
  head.writeUInt32BE(height, 9)
  return head
}

describe('scrcpy video stream', () => {
  it('ships the unchanged release file of the scrcpy server', async () => {
    const jar = scrcpyServerJar()!
    expect(existsSync(jar)).toBe(true)
    expect(createHash('sha256').update(await readFile(jar)).digest('hex'))
      .toBe('8588238c9a5a00aa542906b6ec7e6d5541d9ffb9b5d0f6e1bc0e365e2303079e')
  })

  it('splits packets however the bytes arrive', () => {
    const stream = Buffer.concat([header(720, 1280), packet('config', 0, sps(720, 1280)), packet('key', 5, Buffer.from('KEY')), packet('delta', 9, Buffer.from('D'))])
    const reader = new ScrcpyReader()
    const packets: VideoPacket[] = []
    for (const byte of stream) packets.push(...reader.push(Buffer.from([byte])))
    expect(reader.size).toEqual({ width: 720, height: 1280 })
    expect(packets.map(p => [p.config, p.key, p.pts])).toEqual([[true, false, 0], [false, true, 5], [false, false, 9]])
    expect(packets[1].data.toString()).toBe('KEY')
  })

  it('refuses another codec and absurd sizes', () => {
    expect(() => new ScrcpyReader().push(Buffer.concat([Buffer.from([0]), Buffer.from('h265'), Buffer.alloc(8)]))).toThrow(/H\.264/)
    const huge = Buffer.alloc(12)
    huge.writeUInt32BE(0x7fffffff, 8)
    expect(() => new ScrcpyReader().push(Buffer.concat([header(16, 16), huge]))).toThrow(/damaged/)
  })

  it('reads the picture size and codec name from the SPS', () => {
    expect(spsSize(LANDSCAPE)).toEqual({ width: 1280, height: 720 })
    expect(spsSize(sps(720, 1280))).toEqual({ width: 720, height: 1280 })
    expect(spsSize(Buffer.from([0, 0, 0, 1, 0x67, 0x42]))).toBeNull()
    expect(avcCodec(LANDSCAPE)).toBe('avc1.42c01f')
    expect(avcCodec(new Uint8Array([1, 2, 3]))).toBeNull()
  })
})

describe('VideoHub', () => {
  let server: Server | null = null
  const sockets: Socket[] = []
  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.destroy()
    server?.close()
  })

  async function fakeDevice(options: { hangUps?: number } = {}) {
    let hangUps = options.hangUps ?? 0
    const calls: string[] = []
    const children: Array<EventEmitter & { killed: boolean; kill: () => void }> = []
    server = createServer(socket => {
      if (hangUps-- > 0) return void socket.destroy()
      sockets.push(socket)
      socket.on('error', () => {})
      socket.write(Buffer.concat([header(720, 1280), packet('config', 0, sps(720, 1280)), packet('key', 1, Buffer.from('K1')), packet('delta', 2, Buffer.from('D2'))]))
    })
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done))
    const port = (server.address() as AddressInfo).port
    const hub = new VideoHub({
      adb: async args => {
        calls.push(args.join(' '))
        return { stdout: Buffer.from(args.includes('tcp:0') ? `${port}\n` : '') }
      },
      spawnAdb: args => {
        calls.push(args.join(' '))
        const child = Object.assign(new EventEmitter(), { killed: false, kill() { this.killed = true } })
        children.push(child)
        return child as any
      },
      adbBinary: () => 'adb', available: () => true, log: () => {},
    })
    return { hub, calls, children, port }
  }

  const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise(r => setTimeout(r, 10)); expect(check()).toBe(true) }

  it('starts one server for all viewers, catches late ones up and cleans up after the last', async () => {
    const { hub, calls, children, port } = await fakeDevice({ hangUps: 2 })
    const first: VideoPacket[] = []
    const stopFirst = hub.watch('192.168.1.20:5555', p => first.push(p), () => {})
    await until(() => first.length === 3)
    expect(hub.size('192.168.1.20:5555')).toEqual({ width: 720, height: 1280 })

    const late: VideoPacket[] = []
    const stopLate = hub.watch('192.168.1.20:5555', p => late.push(p), () => {})
    expect(late.map(p => p.data.toString().slice(0, 2)).slice(1)).toEqual(['K1', 'D2'])
    expect(late[0].config).toBe(true)
    expect(children).toHaveLength(1)

    // The tablet is turned: taps must follow the new shape.
    sockets.at(-1)!.write(packet('config', 0, sps(1280, 720)))
    await until(() => hub.size('192.168.1.20:5555')?.width === 1280)

    stopFirst()
    expect(children[0].killed).toBe(false)
    stopLate()
    expect(children[0].killed).toBe(true)
    expect(hub.size('192.168.1.20:5555')).toBeNull()
    expect(calls).toContain(`-s 192.168.1.20:5555 forward --remove tcp:${port}`)
    const start = calls.find(call => call.includes('app_process'))!
    // Watching must not wake the device or change its settings.
    expect(start).toMatch(/power_on=false/)
    expect(start).toMatch(/control=false/)
  })

  it('tells viewers once when the device refuses, so they can fall back', async () => {
    const { hub, children } = await fakeDevice({ hangUps: 1e6 })
    const reasons: string[] = []
    hub.watch('192.168.1.20:5555', () => {}, reason => reasons.push(reason))
    await until(() => children.length === 1)
    children[0].emit('exit', 1)
    children[0].emit('exit', 1)
    expect(reasons).toEqual(['the screen server stopped'])
  })
})
