# MCP directory

The MCP Directory is a built-in plugin (`plugins/builtin/mcp-directory`, see
[homelab-plugins.md](homelab-plugins.md)). Open it from Navigation settings, or
from the button on the MCP page's **Directory** tab. It works like a connector
picker: browse MCP servers, then add one or hand it to Hermes to set up.

## Recommended

Three servers with a pinned config that the [homelab skills](homelab-skills.md)
know how to use:

| Server | Runs | Needs on the Hermes host |
| --- | --- | --- |
| tokensave | `tokensave serve` | the tokensave binary (`cargo install tokensave --version 7.16.0`), and `tokensave init` in each repo |
| markitdown | `uvx markitdown-mcp==0.0.1a8` | `uv` |
| repomix | `npx -y repomix@1.19.0 --mcp` | Node.js 18+ |

**Add** shows the command and adds the server to the active Hermes profile.

## Community list

Every server in [punkpeye/awesome-mcp-servers](https://github.com/punkpeye/awesome-mcp-servers)
(MIT), about 5,000 of them. Studio downloads the list's README on the server,
keeps it for a day in the plugin's data folder, and searches it there.
Filter by category, local or cloud, official, and **Ready to add**.

- **Set up with Hermes** opens a new chat with a setup request in the composer.
  Hermes reads the server's README, says what it needs and does, and asks
  before installing. Nothing is sent until you press Send.
- **Add** appears only when the list gives a plain `npx` or `uvx` line. The
  dialog warns that nobody reviewed the server: Hermes will run that command on
  its host with your user's access. Lines that set something up (`setup`,
  `install`, `login`) or use shell pipes are shown, never added.

Agents can search the list with the plugin's read-only `search` tool. There is no `/api/hermes/mcp/directory` route any more.

## Gateway

Studio-cli on another machine can use this profile's MCP servers through
Studio. Studio holds the keys and runs the commands; the laptop only gets the
tools.

- **Off by default.** Set `STUDIO_MCP_GATEWAY=on` and restart Studio.
- **Nothing is offered until you say so**, one server at a time:
  `PUT /api/studio/mcp-gateway/settings` with `{ "server": "name", "exposed": true }`
  (`false` takes it back). `GET /api/studio/mcp-gateway/settings` shows which
  servers could be offered and which are. The choice is kept per profile in
  `<HERMES_WEB_UI_HOME>/mcp-gateway.json`.
- **Super admin only**, the same people who add, edit and test servers here.
  The token must be a login token; chat run tokens and shared links are refused.
- **Where the servers come from:** the profile's `mcp_servers` in Hermes's
  `config.yaml` (the Servers tab). `${MCP_...}` secrets are filled in from the
  profile's `.env`. A server with `enabled: false` is not offered. The
  `tools.include` / `tools.exclude` lists apply here too.
- **Never offered:** Studio's own servers (`ekko-studio-*`, `hermes-studio-*`,
  plugin servers; they carry run credentials) and money apps (anything whose
  name, command or address mentions coinpile, firefly or plaid).
- **How Studio reaches them:** an HTTP server gets the stored headers; a command
  server is started on the Studio host, one process per server, and closed after
  10 quiet minutes (`STUDIO_MCP_GATEWAY_IDLE_MS`). Change a server and the next
  call starts it again with the new settings.
- **Limits:** a request may be 1 MiB; a tool call may take 2 minutes
  (`STUDIO_MCP_GATEWAY_TIMEOUT_MS`). Only `initialize`, `ping`, `tools/list`
  and `tools/call` are relayed. Results pass through untouched, as data.
- The list (`GET /api/studio/mcp-gateway`) gives name, description, source,
  transport and tool count (once Studio has listed them). It never gives
  commands, addresses, headers, env values or keys, and errors and logs mask them.

What goes wrong with the gateway:

- **"needs MCP_X, which is not set in profile's .env".** Add the key on the
  Servers tab again.
- **"did not start ... Check that its command is installed on the Studio host".**
  Commands run on the Studio host. If Hermes runs on another machine, the
  command may only exist there.
- **The gateway answers 404 for a server you offered.** It was renamed,
  switched off with `enabled: false`, or is in another profile. Send
  `X-Hermes-Profile` to pick the profile; without it Studio uses the active one.

Studio-cli's side (which source comes first): [studio-cli.md](studio-cli.md#studios-mcp-servers-the-gateway).

## What goes wrong

- **"Could not download the MCP list from GitHub".** The Studio host cannot
  reach raw.githubusercontent.com and has no cached copy yet. With a cached
  copy, Studio uses it and logs a warning.
- **An added server shows no tools.** The command is missing on the Hermes host
  (`npx`, `uvx`, `tokensave`). Test it on the Servers tab; its error says which.
- **A name is taken.** Pick another name in the Add dialog; Studio never
  replaces a server you already have.
