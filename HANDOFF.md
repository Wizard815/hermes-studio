# Handoff: hermes-studio

For any model or person picking this repo up without the earlier chats. Written 2026-12-24. Code and docs in this repo win over this page when they differ.

Wizard's fork of Ekko Studio: chats, projects, sandboxes, widgets and artifacts on top of Hermes Agent. It is now the main place for local models to work.

## Read first
- `AGENTS.md`, then `docs/projects.md`, `docs/lite-coordinators.md`, `docs/widgets.md`, `docs/studio-cli.md`, `docs/getmytools.md`.
- Handoff share: `threads/studio-setup.md` first (how it runs, update, roll back), then the other `threads/studio-*.md` and `memory/studio.md`, `memory/studio-cli.md`.

## Where things stand
- The main copy was rebuilt from `main` on the afternoon of 2026-12-24. It has PRs up to 35: living brief, artifacts, getmytools examples, plugin tools retry, and accounts and permissions.
- PR 36 is on `main` but not in the running copy. It lets Orb send work to Studio again, which PR 35 had closed. Orb's account also needs a permission group.
- Limited accounts were tested with a real sandboxed chat on a throwaway Studio, not on the live one. Workshop sandboxes with the network on can reach the home network, so don't use those for other people.
- PR tracking for threads is only a proposal; Wizard hasn't approved it.
- GitHub Actions has run nothing here since 2026-12-20, so run tests yourself.

## Next steps
- Rebuild the main copy from `main` when Wizard agrees, set `AUTH_JWT_SECRET` in the same go (everyone signs in again), then put Orb's account in a group with the permissions it needs. Don't make Orb a super admin as a shortcut.
- On the live copy, try one sandboxed chat from a limited account (a new empty profile, never a clone: a clone copies its keys).
- Pick an everyday model for both profiles once the graphics cards are safe to use.
- Try the Android page's live screen on a real tablet.

## Build and check
- Node 23 or newer: `npm ci --ignore-scripts`, `npm run harness:check && npm run build`, `npx vitest run --maxWorkers=5`. `person-task-wait` can fail in a full run and pass alone.
- Studio-cli: `cd packages/studio-cli && go test ./...`.

## Don't
- Use a branch and a pull request for code; Wizard decides on merges.
- Don't squash upstream merges. Merge them with a merge commit.
- Don't move the main Studio off its present machine.
- Don't let the desktop app update from upstream's servers.
- Don't change the Studio Own signing key.
- Don't put addresses, hostnames, logins, people's names or keys in this repo. Secrets live in environment files on the servers; docs name the variable only.
- Don't deploy, restart or change live settings without Wizard's OK. Tag the running image first so there is a way back.

## The rest of the notes
The full handoff (all systems, live paths, per-topic notes, project memory) is on the homelab NAS share: `HomeLab/handoff/START-HERE.md`. It isn't in this repo because it holds private details.
