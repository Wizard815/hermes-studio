# Homelab plugins

Three of the fork's homelab features are Studio plugins now, not core code.
They ship inside Studio as **built-in plugins** (`plugins/builtin/<id>/`):
Studio installs and turns them on the first time a super admin exists, and
you can turn each one off (or uninstall it) in **Plugin center**. Turning one
off removes its page and its scheduled work; nothing else in Studio changes.

| Plugin | id | What it is | Needs |
| --- | --- | --- | --- |
| MCP Directory | `mcp-directory` | A page to browse MCP servers and add one to Hermes, plus a read-only `search` tool for agents | GitHub reachable from the Studio host |
| System | `system-monitor` | btop-style page for the Studio host: CPU, memory, disks, network, processes, Docker | Linux (it reads `/proc`); super admin |
| Radio Tower alerts | `radio-tower` | Posts Watcher alerts to Radio Tower's office or server room | `STUDIO_RADIO_URL` and `STUDIO_RADIO_KEY` |

Plugin pages are listed under **Navigation settings**: add them to the
sidebar there (Studio never puts a plugin in the sidebar by itself). The old
addresses still work: `/system` opens the System plugin, and the MCP page's
**Directory** tab has a button to the MCP Directory plugin.

Why plugins: these features only use Studio's public API, so they don't need
to live in Studio's code. That keeps the fork's diff to upstream smaller, so
merging a new Ekko Studio release touches fewer files. The audit that picked
them, and what stays in core and why, is in the project notes ("Hermes Studio
changes: plugin or core").

## MCP Directory

What it does is in [mcp-directory.md](mcp-directory.md). As a plugin:

- The list is cached for a day in the plugin's data folder
  (`<HERMES_WEB_UI_HOME>/plugins/global/plugin-data/mcp-directory/`), not in
  `<HERMES_WEB_UI_HOME>/mcp-directory/`. The old folder can be deleted.
- **Add** goes through Studio's own `POST /api/hermes/mcp/servers` as the
  person who clicked, so only a super admin can add. It only takes a plain
  `npx`, `uvx` or `tokensave` command with plain arguments.
- Agents get a read-only `search` tool through the `ekko-studio-plugins` MCP
  server. It never installs anything.
- `GET /api/hermes/mcp/directory` is gone.

## System page

What it shows is in [system-page.md](system-page.md). As a plugin:

- It reads Linux's `/proc` itself (a plugin can't bring npm packages), so it
  works where Studio runs on Linux: the Docker image and Unraid. On Windows or
  macOS the page says so. The desktop app on those systems has no System page now.
- A plugin is not told the caller's role, so every call first asks Studio
  `GET /api/studio/super-admin` (403 for everyone else). The answer is kept
  for a minute per person.
- The `/api/studio/system*` routes are gone.

## Radio Tower alerts

What it posts and the rules are in [watcher.md](watcher.md#radio-tower).
As a plugin:

- Every 30 seconds it reads the Watcher's feed (`/api/studio/watcher/events`,
  as the super admin who turned it on) and posts new alerts of the kinds picked
  in its settings, oldest first.
- Only alerts the bell keeps are in that feed. A kind with **Bell** off in
  Settings → Watcher never reaches Radio Tower.
- The first run only notes where the feed is, so turning it on never posts old
  alerts.
- Settings (Plugin center): **Watcher alerts to post** (default: run limits,
  loops, clean-room leaks, Agent work waiting or blocked, failed plugins) and
  **Room** (empty: `STUDIO_RADIO_ROOM`, else office). The key stays in the env.
- The Radio Tower column in Settings → Watcher is gone; its switches are now
  the plugin's kind list. Old saved switches are ignored.
- With no URL or key it does nothing and logs it once.

## What goes wrong

- **A plugin page is missing.** It is off or uninstalled in Plugin center, or
  it isn't in Navigation settings yet. Built-in plugins are installed only once
  a super admin account exists.
- **System page: "Only a Studio super admin can use the System page."** You
  are signed in as someone else, or Studio's check failed.
- **System page: "works where Studio runs on Linux".** Studio runs on Windows
  or macOS.
- **No posts in Radio Tower.** Check `STUDIO_RADIO_URL`/`STUDIO_RADIO_KEY`,
  that the kind is in the plugin's list, and that **Bell** is on for it in
  Settings → Watcher. Failed posts are in the plugin's log.
