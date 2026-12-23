/**
 * Settings → Keys (docs/agent-keys.md). English for every locale for now: the
 * other locales fall back to these words until they are translated.
 */
const en = {
  agentKeys: {
    tab: "Keys",
    title: "Keys for agents",
    description: "API tokens and passwords your agents may use. You paste a key here, never in a chat. Studio keeps it encrypted, adds it to the agent's call only on the hosts you list, and masks it in what the agent reads. The agent never sees it.",
    loadFailed: "Could not load your keys. Check that Studio is running, then open this tab again.",
    saveFailed: "That key was not saved: {error}",
    saved: "Saved {name}.",
    removed: "Removed {name}. Revoke it where it was made too: it may still work there.",
    removeConfirm: "Remove {name}? Agents can't use it after this.",
    requestsTitle: "Asked for by agents",
    requestsHint: "An agent needs these keys. Paste the value here; the chat that asked may use it from then on.",
    requestFrom: "asked by {from}",
    decline: "Decline",
    declined: "Declined {name}.",
    fill: "Save key",
    keysTitle: "Saved keys",
    empty: "No keys yet. Agents ask for one when a task needs it, or add one below.",
    addTitle: "Add a key",
    name: "Name",
    nameHint: "Capital letters, digits and _, like HA_TOKEN. Studio-cli uses it as $HA_TOKEN.",
    value: "Value",
    valueHint: "Hidden while you type. It can't be shown again; to change it, paste a new one.",
    newValue: "New value (leave empty to keep it)",
    note: "Note",
    notePlaceholder: "e.g. Home Assistant, desktop dashboards",
    hosts: "Hosts it may be sent to",
    hostsHint: "One per line or with commas: ha.example.com, 192.168.20.8:8123 or *.example.com. With none, Studio's agents can't send it anywhere.",
    inject: "How it is sent",
    injectHint: "Bearer: Authorization: Bearer <key>. Basic: the key is user:password. Header or query: give the header or parameter name.",
    injectOptions: { bearer: "Bearer token", basic: "Basic (user:password)", header: "Header", query: "Query parameter" },
    injectName: "Header or parameter name",
    allow: "When agents may use it",
    allowOptions: { ask: "Ask me once per chat", always: "Always, no question", never: "Never (keep it, don't use it)" },
    allowHint: {
      ask: "The chat asks you first, with the host it wants. Your Yes holds for that chat.",
      always: "Any of your chats may use it on its hosts without asking.",
      never: "Kept here, but no agent may use it.",
    },
    used: "used {n} times, last {when}",
    neverUsed: "never used",
    chats: "Chats allowed",
    takeBack: "Take back",
    takenBack: "That chat must ask again for {name}.",
    edit: "Edit",
    cancel: "Cancel",
    save: "Save",
    remove: "Remove",
    add: "Add key",
  },
}

export const agentKeysMessages: Record<string, typeof en> = {
  en, zh: en, 'zh-TW': en, ja: en, ko: en, de: en, es: en, fr: en, pt: en, ru: en, tr: en, ar: en,
}
