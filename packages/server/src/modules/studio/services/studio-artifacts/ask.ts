/**
 * Yes or No before a chat makes an artifact (docs/artifacts.md, "Studio asks first").
 * Whether the person asked for one is read from their own message, in code: a model
 * that says "they asked for it" can't skip the card.
 */

export interface PersonMessage { id: string; text: string }

export interface AskDeps {
  /** The person's newest message in the chat. */
  message: (chat: string) => PersonMessage | null
  /** Shows a card in the chat: the choice they press, '' when closed or not answered, null when no card can show. */
  card: (chat: string, question: string, choices: string[], signal?: AbortSignal) => Promise<string | null>
}

export const MAKE_IT = 'Make it'
export const JUST_ANSWER = 'Just answer here'

const WORD = '(?:art[ei]fa[ck]t|artefakt|артефакт|아티팩트|アーティファクト|工件)'
const REFUSED = new RegExp(`(?:\\b(?:no|not|never|without|don'?t|dont|instead of|rather than|skip)\\b|n't\\b)[^.!?\\n]*${WORD}`, 'iu')
/** "the artifact", "that artifact" is one they already have; "what is an artifact" is a question about them. */
const MENTIONED = new RegExp(`(?:\\b(?:the|this|that|these|those|your|our|my|its|each|every)\\s+(?:(?!(?:an?|as|into|to|in)\\b)\\S+\\s+)?${WORD}|^\\s*(?:what|why|how|when|where|which|who|does|do|did|is|are|was|were|should)\\b[^.!?\\n]*${WORD})`, 'iu')
const NAMED = new RegExp(WORD, 'iu')

/** Whether the person's own words ask for an artifact. When in doubt it is no, and they get the card. */
export function asksForArtifact(text: string): boolean {
  const sentences = text.replace(/[’‘]/g, "'").split(/(?<=[.!?。！？])\s*|\n+/)
  if (sentences.some(sentence => REFUSED.test(sentence))) return false
  return sentences.some(sentence => NAMED.test(sentence) && !MENTIONED.test(sentence))
}

/** `reply`: they typed words of their own, which the model has to read before it goes on. */
export type Permission = { ok: true } | { ok: false; message: string; reply?: true }

const NO: Permission = {
  ok: false,
  message: 'Nothing was made: your person wants a plain answer, not an artifact. Write it in the chat as normal text now (or as a file, if they asked for one). Don\'t try again for this message.',
}
const NO_ANSWER: Permission = {
  ok: false,
  message: 'Nothing was made: Studio asked your person whether to make an artifact and got no answer. Write it in the chat as normal text now. Say they can reply "make it an artifact" if they want one.',
}
const NO_CARD: Permission = {
  ok: false,
  message: 'Nothing was made: Studio asks before an artifact is made and can\'t show the question here. Write it in the chat as normal text now. Say they can reply "make it an artifact" if they want one.',
}

export class ArtifactAsk {
  constructor(private readonly deps: AskDeps) {}

  /** One answer per message of the person, so a model's second try (or two at once) never shows a second card. */
  private readonly answers = new Map<string, { message: string; answer: Promise<Permission> }>()

  async allowed(chat: string, what: { type: string; title?: string }, signal?: AbortSignal): Promise<Permission> {
    const message = this.deps.message(chat)
    if (message && asksForArtifact(message.text)) return { ok: true }
    const key = message?.id ?? ''
    const known = this.answers.get(chat)
    if (known && known.message === key) return known.answer
    const entry = { message: key, answer: this.ask(chat, what, signal) }
    this.answers.delete(chat)
    this.answers.set(chat, entry)
    if (this.answers.size > 500) this.answers.delete(this.answers.keys().next().value!)
    const answer = await entry.answer
    // No card could show, or the turn was stopped while it did: that is not the person's answer.
    if ((answer === NO_CARD || signal?.aborted) && this.answers.get(chat) === entry) this.answers.delete(chat)
    // They have been heard: the next call follows their words, so it needs no second card.
    if (!answer.ok && answer.reply && this.answers.get(chat) === entry) this.answers.set(chat, { message: key, answer: Promise.resolve({ ok: true }) })
    return answer
  }

  private async ask(chat: string, what: { type: string; title?: string }, signal?: AbortSignal): Promise<Permission> {
    const title = what.title ? `: “${what.title}”` : ''
    const answer = await this.deps.card(chat,
      `Make this an artifact? (${what.type}${title}) It opens beside the chat, where you can comment on it, edit it and share it.`,
      [MAKE_IT, JUST_ANSWER], signal).catch(() => null)
    if (answer === null) return NO_CARD
    if (answer === MAKE_IT || /^(?:yes|yep|yeah|ok|okay|sure|make it)[.!]?$/i.test(answer.trim())) return { ok: true }
    if (!answer.trim()) return NO_ANSWER
    if (answer === JUST_ANSWER || /^no\b/i.test(answer.trim())) return NO
    return { ok: false, reply: true, message: `Not made yet: your person typed an answer of their own: "${answer.trim().slice(0, 500)}". Do what it says; it replaces what you were about to make. If they still want an artifact, write it again to match and call create. Another kind (slides, document, diagram, dashboard) means another type, so set type to the one they named. If they don't want one, answer in the chat.` }
  }
}
