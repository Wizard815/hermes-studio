# Agent keys

Keys for agents: API tokens and passwords (a Home Assistant long-lived token,
a GitHub token) that a person lets their agents use. The person types or
pastes a key into a private box, never into a chat. It is kept encrypted. An
agent uses a key only when the person allows it, and never sees the value.

There are two vaults with the same rules:

| | Studio | Studio-cli |
|---|---|---|
| Where | `<HERMES_WEB_UI_HOME>/agent-keys/keys.json` | `~/.studio-cli/vault/keys.json` |
| Sealing key | `STUDIO_KEYS_SECRET`, else `agent-keys/.secret` | `STUDIO_CLI_VAULT_KEY`, else `vault/.key` |
| The person adds keys | Settings → Keys | `studio-cli key add NAME` |
| An agent asks for one | `ekko_studio_use_keys` `ask` | the `keys` tool, `ask` |
| An agent uses one | `ekko_studio_use_keys` `fetch`: Studio makes the HTTP call | bash `keys: ["NAME"]`: the command gets `$NAME` |

Both files are mode 0600 and the values are sealed with AES-256-GCM (the key's
name is bound in). This protects the file when it is copied, backed up or
synced, and keeps values out of chats and model calls. It does not protect
against a program that runs as the same user and reads both files: set
`STUDIO_KEYS_SECRET` / `STUDIO_CLI_VAULT_KEY` from your secret store to keep
the sealing key off the disk, and use clean rooms for agents you don't trust.

## Rules per key

- **allow**: `ask` (default) means the chat asks the person first, once per
  chat; the Yes holds for that chat until the person takes it back.
  `always` means any of the person's chats may use it. `never` keeps the key
  but no agent may use it.
- **hosts** (Studio): where Studio may send it, like `ha.example.com`,
  `192.168.20.8:8123` or `*.example.com`. A key with no hosts can't be sent.
  Redirects are never followed: the answer reports the `location`.
- **inject** (Studio): how it is sent. `bearer` (`Authorization: Bearer …`),
  `basic` (the value is `user:password`), `header:<Name>` or `query:<param>`.
- Keys belong to one Studio account. Another account never sees or uses them.

## Studio

The person's side is `GET/POST /api/studio/agent-keys`, `PATCH/DELETE
/api/studio/agent-keys/:id`, `POST …/requests/:id/fill|decline`, `POST/DELETE
…/:id/grants`, and `GET …/value?name=` (for the person's own Studio-cli). All
of these refuse agents' credentials (run credentials, model-run tokens, the
server token, share links), so an agent can't add, unlock or allow a key even
through `ekko_studio_api_request`.

The agents' side is `POST /api/studio/agent-keys/tool/list|ask|fetch`, the
`ekko_studio_use_keys` MCP tool. It never returns a value.

- `ask` leaves a request on Settings → Keys. With `context_id`, Studio shows a
  card in the chat ("Paste it on Settings → Keys … then pick *I added it*")
  and waits up to five minutes. Filling a request lets the asking chat use the
  key.
- `fetch` checks the key, its hosts, and the chat's Yes. For an `ask` key
  without a Yes, Studio puts the question card in the chat itself (`Allow in
  this chat` / `No`); the answer comes from the person's screen, so an agent
  can't answer for them. Without `context_id` it is refused with code
  `needs_yes`. The answer (256 KB at most) has the key masked as `[key NAME]`,
  also in base64 and URL-encoded forms.

## Studio-cli

```bash
studio-cli key add HA_TOKEN --note "Home Assistant" --allow ask   # typed hidden, or piped in
studio-cli key list
studio-cli key allow HA_TOKEN always
studio-cli key rm HA_TOKEN
```

There is no command that prints a value, and a value is never a command-line
argument (shell history, `ps`). `studio-cli key` refuses to run inside a
chat's own bash.

In a chat, the model calls `keys` `ask` when it needs a key. The person gets a
hidden prompt (dots on screen, not in the history, not in the chat), and the
key is saved with `allow: ask` and allowed for this chat. To use a key the
model names it in bash's `keys`; the command runs with `$HA_TOKEN` set (in a
Docker clean room: `docker exec -e`, the value in docker's own environment).
An `ask` key gets a question that shows the whole command; `[a]` allows it for
the rest of the chat. With nobody to ask (`-p`), an `ask` key is refused. Every
value handed out in a chat is masked in all later command output.

When Studio-cli is linked to a Studio (`STUDIO_URL` + a person's login token),
a key that is not on this machine comes from Studio's vault, with Studio's
`allow`. Studio's hosts list does not apply to bash: the command gets the key
itself, which is why the question shows the command. Keys can't go into a
Workshop room yet, and sub-tasks get none.

Turn agents' keys off with `"keys": false` in `config.json` or
`STUDIO_CLI_KEYS=off`.

## What goes wrong

- *The key won't open*: the sealing key changed (`.secret`, `.key` or the env
  var). Put the old one back, or remove the key and add it again.
- *Not run: there is no key HA_TOKEN*: the agent should ask with `ask`, not
  ask you to paste it in the chat.
- *needs the person's Yes*: a Studio agent called `fetch` without `context_id`,
  or a Studio-cli run had nobody to ask. Set the key to `always` if that chat
  should not need you.
- Removing a key here does not revoke it where it was made. Revoke it there too.
