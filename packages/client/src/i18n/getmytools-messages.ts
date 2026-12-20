/** getmytools for Hermes chats (docs/getmytools.md): Settings → Tools and the /getmytools command. Other locales show English for now. */
const en = {
  getMyTools: {
    title: "getmytools",
    hint: "When it is on, a chat keeps only Hermes's basic tools in the model's list. Every MCP server's and plugin's tool waits behind tool search, and a decision model hands the one to three an ask needs. Small models pick far better this way.",
    switchLabel: "getmytools for {profile}",
    switchHint: "On: tool search is on with no listing, and a model picks. Off: the tool search setting above decides. Applies from each chat's next message.",
    modelLabel: "Picker model",
    modelHint: "The model that picks tools. Empty: the auxiliary getmytools route, which is the main model unless you set one.",
    modelPlaceholder: "the main model",
    maxLabel: "Tools per ask",
    maxHint: "At most this many tools are handed per search (1 to 5).",
    slashCommand: "Turn getmytools on or off for this profile (house tools behind a picker); settings, status",
    onlyAdmins: "Only a super admin can change getmytools.",
  },
}

export const getMyToolsMessages: Record<string, typeof en> = {
  en, zh: en, 'zh-TW': en, ja: en, ko: en, de: en, es: en, fr: en, pt: en, ru: en, tr: en, ar: en,
}
