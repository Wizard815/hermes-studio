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
    kindLabel: "Picker kind",
    kindHint: "Full: a chat model reads the whole toolbox and picks (best picks). Lite: a small ranker model scores every tool and code picks, with no chat model.",
    kindFull: "Full",
    kindLite: "Lite",
    rankerLabel: "Ranker model",
    rankerHint: "A /v1/rerank model, like a Qwen3, bge or Nemotron reranker.",
    rankerPlaceholder: "a reranker",
    rankerMissing: "Lite needs a ranker model. Until one is set, the full picker is used.",
    rankerUrlLabel: "Ranker address",
    rankerUrlHint: "The ranker's /v1 address. Empty: the profile's own model server. If it needs a key, set ranker_key_env in config.yaml.",
    rankerUrlPlaceholder: "the profile's model server",
    checkLabel: "Check ranker",
    checkHint: "Optional. A second ranker. When it picks a different single tool, both are handed.",
    checkPlaceholder: "none",
  },
}

export const getMyToolsMessages: Record<string, typeof en> = {
  en, zh: en, 'zh-TW': en, ja: en, ko: en, de: en, es: en, fr: en, pt: en, ru: en, tr: en, ar: en,
}
