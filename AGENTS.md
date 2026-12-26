# Agent Map

This file is a short map for coding agents. Keep detailed guidance in `docs/`
and keep this file small enough to fit into every task context.

## First Reads

- `DEVELOPMENT.md` - project commands, coding rules, test rules, and PR shape.
- `ARCHITECTURE.md` - package boundaries, data ownership, and runtime flow.
- `docs/harness/README.md` - how this repository is prepared for agent work.
- `docs/harness/validation.md` - which checks to run for each change type.
- `docs/harness/worktree-runbook.md` - isolated local dev and test setup.
- `docs/harness/task-artifacts.md` - external task/report directories, checks and safe cleanup.
- `docs/harness/pr-review.md` - self-review checklist before pushing.
- `docs/harness/server-module-boundaries.md` - target backend modules, ownership, and dependency rules.
- `docs/harness/jev-integrations.md` - required switches, frontend configuration and registration for JEV consumers.
- `docs/harness/frontend-ui.md` - required theme surfaces, UI exceptions and automatic checks.
- `docs/harness/herdr.md` - herdr integration: chat linking, status, plugin and how to test it.
- `docs/cleanroom.md` - clean-room chats: a chat's coding agent runs in its own container.
- `docs/vscode.md` - VS Code (code-server) inside Studio: the Code view on a chat's folder.
- `docs/agent-screen.md` - the agents' screen (Hermes Bot Screen) in Studio: watch, take over, hand back.
- `docs/browser-panel.md` - the chat's Browser panel shows the browser the chat's model drives (the Screen's, or its own): one model, one browser, live.
- `docs/android-devices.md` - Android page: adb devices, emulator stream, BlueStacks, phones, Termux bridge in the Android app.
- `docs/llm-wiki.md` - LLM wiki: the family's Obsidian wiki as a Hermes memory provider per profile (Connections → LLM wiki), token per profile, MCP card.
- `docs/pondering-orb.md` - Pondering Orb: Connections tab, Orb tools for Studio agents, and Orb sending work to Studio chats.
- `docs/omi.md` - Omi (omi-local): Connections tab, the scoped Studio key for Omi, results webhook, approvals from Omi, MCP card and Hermes skill; Studio Own and the Omi app on the phone (share/deep-link intents both ways, phone AI in Termux).
- `docs/unraid.md` - one Unraid container: your Hermes fork + Studio in one image, one appdata folder at /opt/data, PUID/PGID 99:100 (`bin/studio-entrypoint.sh`).
- `docs/homelab-plugins.md` - built-in homelab plugins (House help, House board, MCP Directory, System, Radio Tower alerts) in `plugins/builtin`: on by default, off in Plugin center.
- `docs/desktop-house.md` - desktop app house builds: releases and Hermes runtime from this fork (never upstream Ekko), remote Studio, the Workshop node switch, the Forgejo window (Git forges sign-in and a runner switch).
- `docs/system-page.md` - System page (built-in plugin): btop-style resources, processes, Docker on the Studio host (Linux, Windows, macOS).
- `docs/projects.md` - Projects in the chat menu: a coordinator chat and threads that run in herdr.
- `docs/lite-coordinators.md` - Full, Lite (small decision model), Simple (words, no model) and Auto (Simple first) project coordinators, `/full` `/lite` `/simple` `/auto`, the overall All projects coordinator, switches for it and chat Boards.
- `docs/project-commits.md` - board cards list their thread's or PR's commits; hover for a caveman summary from Argos, saved per SHA.
- `docs/saved-context.md` - saved contexts: `/ctx save|restore|list` and the agents' tool keep a chat's prompt cache by name in Argos; long chats save when quiet and load back when reopened; `/ctx new`.
- `docs/agent-keys.md` - agent keys: tokens and passwords pasted on Settings → Keys or `ithaca key add`, sealed at rest, used by agents only with the person's allow (per key, per chat), never shown to the model (`ekko_studio_use_keys` fetch, bash `keys`).
- `docs/chat-notes.md` - chat notes: small labelled notes pinned to one chat's prompt (survive compression); chat menu box and `ekko_studio_use_chat_notes`.
- `docs/chat-prs.md` - each chat's pull requests: added when its tool call creates one, `ekko_studio_use_prs`, shown to the agent with live state.
- `docs/chat-board.md` - Boards: All chats (every chat on no other board) and boards you make and put chats on (one lane per chat, only it edits), project boards, sidebar Boards page, `ekko_studio_use_board`.
- `docs/agent-limits.md` - run limits: cost, tokens, time and loop detector per run, for every chat type.
- `docs/watcher.md` - the Watcher: one alert feed and bell for Studio's guards, trust rules, Settings → Watcher and Clean rooms.
- `docs/approval-alerts.md` - where approvals reach you: Mattermost, the Studio Own Android app (paired phone key, live stream, notifications with Approve / Reject), both or off.
- `docs/debug-switch.md` - the debugging switch in the Studio Own Android app: USB and Wi-Fi debugging on or off with a time limit, widget, tiles, one-time adb grant.
- `docs/widgets.md` - home screen widgets for Studio Own: templates or a house model fills one in (checked data, never code), ALLGlance calendar and Vikunja lists, the phone key's two widget routes.
- `docs/artifacts.md` - Artifacts (Sidebar → Artifacts): chats make widgets, dashboards, website designs and React apps from types (rules, sample, starter, code checks) with `ekko_studio_use_artifacts`; sealed React preview, versions, Add to phone.
- `docs/getmytools.md` - getmytools built in: `/getmytools` puts the house's MCP/plugin tools behind a picker model (Ithaca `get_tool`, Hermes tool search per profile), Settings → Tools.
- `docs/hermes-tool-load.md` - too many tools for a small model: the chat notice, the tool search switch per profile.
- `docs/chat-tools.md` - Connectors in the composer + menu: MCP servers and Hermes toolsets on or off for one chat, from its next message.
- `docs/ithaca.md` - Ithaca (`packages/studio-cli`, Go): the bash-first terminal agent on Argos or Studio's Model API; permission modes, MCP to the house, ACP mode, and the built-in plugin that lists it as a chat agent in Studio (`plugins/builtin/studio-cli`); `go test ./...` in that folder.
- `docs/bash-help.md` - shell batching help: a prompt block for every harness, the `studio-batch` script, Hermes's terminal line, switch per profile, A/B results.
- `docs/ui-skills.md` - UI skills (bundled): design skills copied once into Hermes, Ekko and every coding agent; removal, edits, switch.
- `docs/test-lab.md` - Test Lab: throwaway app containers, one agent test on a pinned, capped model, report and cleanup by label.
- `docs/chat-import.md` - Import chats: Hermes, Claude Code, Codex, OpenClaw sessions into Studio chats; preview, dedupe, never credentials.
- `docs/homelab-skills.md` - homelab skills (bundled): look-before-build (awesome lists), repo-pack, to-markdown, code-map, caveman; same targets as UI skills.
- `docs/mcp-directory.md` - MCP Directory (built-in plugin): awesome-mcp-servers searched on the server, recommended tokensave/markitdown/repomix, Set up with Hermes.
- `docs/repo-pack.md` - Add a repo to a chat: repomix packs a GitHub repo and attaches the Markdown file; GH_TOKEN for private repos.
- `docs/accounts.md` - accounts, groups and permissions; a new route is super-admin only until `services/access/policy.ts` lists it.
- `docs/markitdown.md` - Markdown copies of attached PDFs and Office files for text-only models.
- `docs/context-compression.md` - fewer tokens for local models; LLMLingua evaluation.
- `docs/reply-styles.md` - emoji and caveman reply styles in the composer settings; the ten emoji, Explain and Continue.

## Common Commands

```bash
npm ci --ignore-scripts
npm run harness:check
npm run test
npm run test:e2e
npm run build
```

The legacy test suite has been removed. Every new feature must include small,
focused tests; new browser journeys must include Playwright coverage. Do not
restore blanket coverage or browser sweeps. See `tests/README.md`.
For PRs, run `npm run harness:check` and `npm run build`, plus tests for any new
feature introduced by the change. Independent Test and E2E workflows run Vitest
and Playwright automatically; Build runs the harness and production build.
Empty suites are allowed during the reset; this does not waive new-feature tests.

## Code Ownership Map

- `packages/client/src` - Vue 3 client, stores, routes, i18n, API helpers.
- `packages/server/src` - Koa API, Socket.IO, persistence, Hermes integration.
- `packages/ekko-agent` - canonical Ekko runtime, profiles, providers, tools, memory, skills, and package docs.
- `packages/studio-cli` - Ithaca, the terminal agent (Go 1.24, its own module; not part of the npm build).
- `packages/desktop` - Electron wrapper, bundled Python/Hermes runtime, release artifacts.
- `packages/mcu` - ESP32-C3 and ESP32-S3 firmware, board projects, and release images.
- `tests` - focused Vitest tests for new features, organized by area.
- `tests/e2e` - focused Playwright tests for new browser features.
- `.github/workflows` - CI, release, Docker, and desktop packaging automation.

## Hard Rules

- Keep routes thin: put request handling in controllers and reusable behavior in services.
- Put new server code under `modules/studio`, `modules/hermes`, `modules/ekko`, or `modules/coding-agents`; compose modules only from `bootstrap`.
- Keep Web UI state under `HERMES_WEB_UI_HOME` or `HERMES_WEBUI_STATE_DIR`.
- A test Studio (`node dist/server/index.js`) needs `NODE_ENV=production` for `HERMES_WEB_UI_HOME` to apply; otherwise it opens `packages/server/data/hermes-web-ui.db`. Never run tests against that file.
- Keep Hermes Agent state separate from Web UI state.
- Register local API routes before proxy catch-all routes.
- Use structured APIs and argument arrays instead of shell string construction.
- Add user-facing strings to every locale file.
- Register every JEV business integration with its own switch and frontend configuration entry; explicitly register any enabled Studio default, keep standalone defaults off, and run `npm run harness:check`.
- Do not mix unrelated refactors into a bug fix.
- When changing plugin SDK/context/return structures, directly update the relevant Markdown in `packages/plugin-sdk/docs` in the same change. These guides ship with new plugins; see `docs/harness/validation.md`.
- Keep one-off reports, temporary probes and test evidence outside all checkouts; use `npm run artifacts:new -- <task>` and `npm run artifacts:check`.
- New UI must follow the theme surface contract in `docs/harness/frontend-ui.md`; do not expand the legacy style baseline to bypass checks.

## When The Agent Gets Stuck

Improve the harness instead of repeating the same prompt. Add missing docs,
tests, logs, scripts, or CI checks so the next agent can see and verify the
constraint directly.
