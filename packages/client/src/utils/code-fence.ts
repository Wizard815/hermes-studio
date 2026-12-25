// Typing ``` in a chat box opens a code block: the closing fence is added and
// the cursor waits on the empty line between, ready for a paste.

const FENCE_LINE = /^\s*```[^`]*$/

function fenceLines(text: string): number {
  return text.split('\n').filter(line => FENCE_LINE.test(line)).length
}

export function isInsideCodeBlock(value: string, cursor: number): boolean {
  return fenceLines(value.slice(0, cursor)) % 2 === 1
}

function openCodeBlock(value: string, cursor: number): { value: string; cursor: number } | null {
  const before = value.slice(0, cursor)
  const after = value.slice(cursor)
  if (!before.endsWith('```')) return null
  const head = before.slice(0, -3)
  const lineStart = head.lastIndexOf('\n') + 1
  const linePrefix = head.slice(lineStart)
  // A backtick on the same line means inline code or a longer fence.
  if (linePrefix.includes('`')) return null
  // This ``` closes a block, or its partner is already below.
  if (isInsideCodeBlock(value, lineStart) || fenceLines(after) % 2 === 1) return null
  // Text right after the cursor: leave it alone.
  if (after && !after.startsWith('\n')) return null

  const opening = `${head}${linePrefix.trim() ? '\n' : ''}\`\`\`\n`
  return { value: `${opening}\n\`\`\`${after}`, cursor: opening.length }
}

/**
 * Call after the user types. Rewrites the textarea and returns the new text
 * when a code block was just opened, otherwise null.
 */
export function openTypedCodeBlock(el: HTMLTextAreaElement, event?: Event): string | null {
  // Only typing: pasted, dropped and deleted text stays as it is.
  const inputType = (event as InputEvent | undefined)?.inputType
  if (inputType && inputType !== 'insertText' && inputType !== 'insertCompositionText') return null
  if (el.readOnly || el.selectionStart !== el.selectionEnd) return null
  const block = openCodeBlock(el.value, el.selectionStart)
  if (!block) return null
  el.value = block.value
  el.setSelectionRange(block.cursor, block.cursor)
  return block.value
}
