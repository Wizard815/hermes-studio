import { reactive } from 'vue'

/** Unsaved code per artifact: `text` as typed, `from` the saved code it started from. Lives until the page reloads. */
export const codeDrafts = reactive(new Map<string, { text: string; from: string }>())
