# Connectors: MCP servers and tools per chat

A Hermes chat can turn MCP servers and Hermes toolsets off for itself, without
changing the profile. Open the composer's **+** menu → **Connectors**.

## What the user sees

- The composer's **+** button opens one menu, above the composer box so it
  never covers the text: **Attach files**, **Add a repo** (super admins),
  **Connectors** (Hermes chats only) and the reply style (a submenu named
  after the style that is on). When the chat has something off the item reads
  "Connectors (2 off)".
- The bar itself keeps only +, the settings gear (icon only), the model, the
  effort, the mic and send, so the text box gets the room. The screenshot
  button still shows in the desktop app.
- The box lists two groups, each row with its tool count and a switch:
  - **MCP servers**: every server the chat's profile has on.
  - **Hermes tools**: every Hermes toolset the profile has on for Studio's
    platform (web, browser, terminal, plugin toolsets…).
- A switch saves at once. It applies from the chat's **next message**: Hermes
  pins a chat's tools for the prompt cache, so the bridge rebuilds the idle
  chat's tools and pins the new set. That one message misses the cache.
- **Turn all on** clears the chat's list.
- Things the profile has off (MCP page switch, Settings → Tools,
  `agent.disabled_toolsets`) are not listed; turn those on there first.

## How it works

- Studio keeps the list in `sessions.chat_tools_off` (JSON `{toolsets, mcp}`).
  API: `GET/PUT /api/studio/chat-tools/chats/:id` (the chat's owner or a super
  admin; names only, at most 200 per group).
- The list to pick from is `GET /api/hermes/mcp/chat-tools` with the chat's
  profile in `X-Hermes-Profile`. It asks the profile's bridge worker
  (`mcp_chat_tools`, `bridge_runtime._chat_tool_choices`).
- Every Hermes run and context estimate sends `tools_off` (toolsets as named,
  MCP servers as `mcp-<server>`). The bridge (`bridge_pool.get_or_create`) adds
  it to the profile's `disabled_toolsets` when it builds the chat's `AIAgent`.
  When the list differs from the one the chat was built with, an idle chat is
  rebuilt (same session and history) and re-pinned, the same path as the tool
  search switch (docs/hermes-tool-load.md).
- Hermes subtracts disabled toolsets last, from the tool list, the tool_search
  catalog and delegate children alike, and a pin restore only carries tools the
  selection allows. So nothing off comes back through the pin. No change to
  Hermes Agent was needed.

## Limits

- A chat that is running keeps its tools until the run ends.
- Group chats, workflows, herdr threads and the gateway (Mattermost…) do not
  send the list; they keep the profile's tools.
- An MCP server that is still connecting shows 0 tools; it can still be turned off.

## Tests

`tests/server/chat-tools.test.ts` (store, owner check, names, and the bridge
via `tests/server/fixtures/hermes-bridge-chat-tools.py`),
`tests/e2e/chat-tools.spec.ts` (the Connectors box).
