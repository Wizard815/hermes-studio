/**
 * Back-channel noises are not questions. The MCU mic has no push-to-talk, so a cough, an "um" or
 * the tail of the last reply used to start a whole agent turn (model + speech, the two slowest
 * legs) and the device answered into the room. Idea from tangledup-ai/hermes-web-ui.
 */
const FILLERS = new Set([
  // English, and what Whisper writes for noise or silence
  'um', 'umm', 'uh', 'uhh', 'uhm', 'er', 'erm', 'ah', 'oh', 'hm', 'hmm', 'mm', 'mmm', 'mhm', 'uhhuh', 'huh',
  'thanksforwatching', 'you',
  // Chinese
  '嗯', '嗯嗯', '唔', '哦', '哦哦', '噢', '啊', '啊啊', '呃', '唉', '诶', '哎', '呀', '哈', '那个', '然后',
])

/** True for an empty transcript or a lone filler ("Um.", "uh-huh", "嗯"). */
export function isMcuFillerTranscript(text: string): boolean {
  const normalized = text.toLowerCase().replace(/[\s.,!?…~\-—'"“”。，、！？()[\]]+/gu, '')
  if (!normalized) return true
  return normalized.length <= 18 && FILLERS.has(normalized)
}
