# Handoff: hermes-studio

For any model or person picking this repo up without the earlier chats. Written 2026-12-24. Code and docs in this repo win over this page when they differ.

Wizard's fork of Ekko Studio: chats, projects, sandboxes, widgets and artifacts on top of Hermes Agent. It is now the main place for local models to work.

## Read first
- `AGENTS.md`, then `docs/projects.md`, `docs/lite-coordinators.md`, `docs/widgets.md`, `docs/studio-cli.md`, `docs/getmytools.md`.
- Handoff share: every `threads/studio-*.md` and `memory/studio.md`, `memory/studio-cli.md`.

## Where things stand
- `main` is ahead of the running copy when this was written. PRs 31 (Lite brief), 32 (artifacts), 33 (getmytools examples) and 34 were merged after the last known build.
- PR 35: accounts, groups and permissions. Open, not deployed. A limited account's sandbox has never been tried live.
- PR tracking for threads is only a proposal; Wizard hasn't approved it.
- GitHub Actions has run nothing here since 2026-12-20, so run tests yourself.

## Next steps
- Rebuild the main copy from `main` (`scripts/build-unraid-image.sh`) when Wizard says so, and keep the old image.
- Review and test PR 35: make a limited account with a new empty profile (never a clone, a clone copies its keys), sandbox on, and check it can't reach anything else.
- Try the Android page's live screen on a real tablet.
- Optional: one Full coordinator call when a project brief is stale.

## Build and check
- `npm ci`, `npm test`, `npm run harness:check`. `person-task-wait` can fail in a full run and pass alone.
- Studio-cli: `cd packages/studio-cli && go test ./...`.

## Don't
- Don't squash upstream merges. Merge them with a merge commit.
- Don't move the main Studio off its present machine.
- Don't let the desktop app update from upstream's servers.
- Don't change the Studio Own signing key.
- Don't put addresses, hostnames, logins, people's names or keys in this repo. Secrets live in environment files on the servers; docs name the variable only.
- Don't deploy, restart or change live settings without Wizard's OK. Tag the running image first so there is a way back.

## The rest of the notes
The full handoff (all systems, live paths, per-topic notes, project memory) is on the homelab NAS share: `HomeLab/handoff/START-HERE.md`. It isn't in this repo because it holds private details.
