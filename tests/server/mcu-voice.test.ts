import { describe, expect, it } from 'vitest'
import { MCU_PIECES_AHEAD, MCU_STREAMING_SEGMENTS, createMcuSpeechSegmenter } from '../../packages/server/src/modules/studio/services/global-agent/mcu-speech-segmenter'
import { isMcuFillerTranscript } from '../../packages/server/src/modules/studio/services/global-agent/mcu-filler'

const feed = (options: any, ...deltas: string[]) => {
  const segmenter = createMcuSpeechSegmenter(options)
  const out = deltas.flatMap(delta => segmenter.pushDelta(delta))
  const tail = segmenter.flush()
  return { out, tail }
}

describe('MCU voice pieces', () => {
  it('without options still waits for whole paragraphs', () => {
    const { out, tail } = feed(undefined, 'Sure. The plex box is up. ', 'It restarted at nine.\n\nAnything else?')
    expect(out).toEqual(['Sure. The plex box is up. It restarted at nine.'])
    expect(tail).toBe('Anything else?')
  })

  it('streams sentence by sentence with a short first piece', () => {
    const { out, tail } = feed(MCU_STREAMING_SEGMENTS, 'Sure. The plex box ', 'is up again. It restarted at nine', '.')
    expect(out).toEqual(['Sure.', 'The plex box is up again.'])
    expect(tail).toBe('It restarted at nine.')
  })

  it('keeps numbers, links and code whole', () => {
    const { out } = feed(MCU_STREAMING_SEGMENTS, 'Version 3.5 is out. See https://example.com/a.b for notes. Run `ls -la. now` then stop. ')
    // Links and inline code are not read aloud; the dots inside them never end a piece.
    expect(out).toEqual(['Version 3.5 is out.', 'See for notes.', 'Run then stop.'])
  })

  it('cuts a long run-on sentence at a comma so speech can start', () => {
    const long = `${'word '.repeat(20)}and more, ${'still going '.repeat(10)}`
    const { out } = feed(MCU_STREAMING_SEGMENTS, long)
    expect(out.length).toBe(1)
    expect(out[0].endsWith('and more,')).toBe(true)
  })

  it('leaves a slot in the 4-slot device queue', () => {
    expect(MCU_PIECES_AHEAD).toBeLessThan(4)
  })
})

describe('MCU filler noises', () => {
  it.each(['', 'Um.', 'uh-huh', 'Hmm...', ' 嗯 ', 'Thanks for watching!', 'you'])('drops %j', text => expect(isMcuFillerTranscript(text)).toBe(true))
  it.each(['Is plex up?', 'um what time is it', 'Turn off the lights', 'you there?'])('keeps %j', text => expect(isMcuFillerTranscript(text)).toBe(false))
})
