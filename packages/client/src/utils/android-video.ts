/** One packet of a device's live H.264 screen, as the `/android` socket sends it. */
export interface AndroidVideoPacket {
  serial: string
  config: boolean
  key: boolean
  pts: number
  data: ArrayBuffer
}

/** The WebCodecs name of an H.264 stream, from the SPS in its config packet. */
export function avcCodec(config: Uint8Array): string | null {
  for (let i = 0; i + 6 < config.length; i++) {
    if (config[i] === 0 && config[i + 1] === 0 && config[i + 2] === 1 && (config[i + 3] & 31) === 7) {
      return `avc1.${[...config.subarray(i + 4, i + 7)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
    }
  }
  return null
}

let support: Promise<boolean> | null = null

/** Browsers offer the decoder only over HTTPS (or localhost), and some builds leave H.264 out. */
export function canPlayAndroidVideo(): Promise<boolean> {
  support ??= (async () => {
    if (typeof VideoDecoder === 'undefined') return false
    try {
      return (await VideoDecoder.isConfigSupported({ codec: 'avc1.42e01f', optimizeForLatency: true })).supported === true
    } catch {
      return false
    }
  })()
  return support
}

/** Draws a device's live video on a canvas. `onError` fires once; the page then asks for screenshots instead. */
export class AndroidVideoPlayer {
  private decoder: VideoDecoder | null = null
  private config: Uint8Array | null = null
  private started = false
  private closed = false

  private readonly draw: (frame: VideoFrame) => void
  private readonly onError: () => void

  constructor(draw: (frame: VideoFrame) => void, onError: () => void) {
    this.draw = draw
    this.onError = onError
  }

  push(packet: AndroidVideoPacket): void {
    if (this.closed) return
    const data = new Uint8Array(packet.data)
    try {
      if (packet.config) {
        // A turned screen starts a new picture size, so the decoder starts again too.
        this.config = data
        this.started = false
        return
      }
      if (!this.config || (!this.started && !packet.key)) return
      let chunk = data
      if (packet.key) {
        chunk = new Uint8Array(this.config.length + data.length)
        chunk.set(this.config)
        chunk.set(data, this.config.length)
      }
      if (!this.started) {
        const codec = avcCodec(this.config)
        if (!codec) throw new Error('No SPS in the video')
        this.decoder ??= new VideoDecoder({
          output: frame => {
            try { if (!this.closed) this.draw(frame) } finally { frame.close() }
          },
          error: () => this.fail(),
        })
        this.decoder.configure({ codec, optimizeForLatency: true })
        this.started = true
      }
      this.decoder!.decode(new EncodedVideoChunk({ type: packet.key ? 'key' : 'delta', timestamp: packet.pts, data: chunk }))
    } catch {
      this.fail()
    }
  }

  close(): void {
    this.closed = true
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close()
    this.decoder = null
  }

  private fail() {
    if (this.closed) return
    this.close()
    this.onError()
  }
}
