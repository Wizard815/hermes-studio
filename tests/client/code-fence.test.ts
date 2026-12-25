// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { isInsideCodeBlock, openTypedCodeBlock } from '@/utils/code-fence'

/** `|` marks the cursor. */
function type(marked: string, inputType = 'insertText') {
  const el = document.createElement('textarea')
  el.value = marked.replace('|', '')
  el.setSelectionRange(marked.indexOf('|'), marked.indexOf('|'))
  const next = openTypedCodeBlock(el, new InputEvent('input', { inputType }))
  if (next === null) return null
  return `${next.slice(0, el.selectionStart)}|${next.slice(el.selectionStart)}`
}

describe('typing ``` in a chat box', () => {
  it('opens a code block with the cursor inside', () => {
    expect(type('```|')).toBe('```\n|\n```')
    expect(type('fix this:\n```|')).toBe('fix this:\n```\n|\n```')
    expect(type('```|\nthanks')).toBe('```\n|\n```\nthanks')
  })

  it('moves the block to its own line when typed after words', () => {
    expect(type('fix this ```|')).toBe('fix this \n```\n|\n```')
  })

  it('leaves closing fences, inline code, pastes and existing text alone', () => {
    expect(type('```\ncode\n```|')).toBeNull()
    expect(type('```|\ncode\n```')).toBeNull()
    expect(type('run ```ls```|')).toBeNull()
    expect(type('````|')).toBeNull()
    expect(type('```|some text')).toBeNull()
    expect(type('```|', 'insertFromPaste')).toBeNull()
    expect(type('``|')).toBeNull()
  })

  it('knows when the cursor is in a code block', () => {
    expect(isInsideCodeBlock('```\nab\n```', 6)).toBe(true)
    expect(isInsideCodeBlock('```\nab\n```', 10)).toBe(false)
    expect(isInsideCodeBlock('```ls``` then', 13)).toBe(false)
  })
})
