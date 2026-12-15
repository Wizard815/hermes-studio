# Homelab plugins

Three of the fork's homelab features are Studio plugins now, not core code.
They ship inside Studio as **built-in plugins** (`plugins/builtin/<id>/`):
Studio installs and turns them on the first time a super admin exists, and
you can turn each one off (or uninstall it) in **Plugin center**. Turning one
off removes its page and its scheduled work; nothing else in Studio changes.

| Plugin | id | What it is | Needs |
| --- | --- | --- | --- |
| MCP Directory | `mcp-directory` | A page to browse MCP servers and add one to Hermes, plus a read-only `search` tool for agents | GitHub reachable from the Studio host |
| System | `system-monitor` | btop-style page for the Studio host: CPU, memory, disks, network, processes, Docker | Linux, Windows, macOS; super admin |
| Radio Tower alerts | `radio-tower` | Posts the Watcher events you pick (bell on or off) to Radio Tower's office or server room, live | `STUDIO_RADIO_URL` and `STUDIO_RADIO_KEY` |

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

- A plugin can't bring npm packages, so it reads Linux's `/proc` itself and
  asks the system's own tools on macOS (`ps`, `df`, `netstat`, `vm_stat`) and
  Windows (one PowerShell call). Other systems get "The System page works on
  Linux, Windows and macOS".
- A plugin is not told the caller's role, so every call first asks Studio
  `GET /api/studio/super-admin` (403 for everyone else). The answer is kept
  for a minute per person.
- The `/api/studio/system*` routes are gone.

## Radio Tower alerts

What it posts and the rules are in [watcher.md](watcher.md#radio-tower).
As a plugin:

- Studio hands every Watcher event to plugins the moment it happens, as the
  plugin event `watcher.alert` (super admins only). That includes kinds with
  **Bell** and Mattermost off in Settings → Watcher, so Radio Tower can get a
  kind the bell doesn't keep. Repeats within a minute are dropped, as for the
  bell.
- Studio delivers the event once per super admin; the plugin posts it once.
- Only events after the plugin starts are posted. Alerts from while Studio or
  the plugin was off are not sent later (they are still in the bell if it keeps
  them).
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
- **System page: "works on Linux, Windows and macOS".** Studio runs on another
  system (for example FreeBSD).
- **System page on Windows is slow or empty.** Each sample is one PowerShell
  call (about a second). A locked-down PowerShell (Constrained Language or
  blocked by policy) makes it fail; the error shows on the page.
- **No posts in Radio Tower.** Check `STUDIO_RADIO_URL`/`STUDIO_RADIO_KEY`,
  and that the kind is in the plugin's list (the bell setting doesn't matter
  any more). Failed posts and the 20-an-hour brake are in the plugin's log.
