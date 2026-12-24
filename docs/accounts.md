# Accounts, groups and permissions

Studio has two kinds of account:

- **Super admin**: can do everything. Keep this for yourself.
- **User** (stored as the role `admin`): a limited account for someone else. It sees only its own profiles and its own chats, and does only what its permissions allow.

It works like Open WebUI. Every user gets the **default permissions**. **Groups** add more. A group can never take a permission away, and super admins skip the list.

Set it up under **Settings → Account Management**: People, Groups and Default permissions. "Can do" on a person shows what they end up with.

## Give someone an account

1. Make a **new** profile for them, with **Clone** and **Copy the main profile’s API keys** both off. Either one copies your `.env`, and their agent could then use your keys. A profile made before this switch existed already has the copy: check its `.env`.
2. Create the user and give them that profile.
3. If the page warns that the profile has no sandbox, press **Turn on sandbox**. Until then their agents do not run at all.
4. Give them a model. Each account has its own list of model providers ([model-api.md](model-api.md#provider-ownership-and-migration)), so a new account starts with none and every chat fails with "Model is not available". Put them in a group with **Models and providers**, sign in as them, add the provider (for example Argos) with a key made for them, then take the permission away again. The provider stays.
5. Add a group if they need more than the defaults.

An MCP server or key you put in a profile can be used by everyone who has the profile. Only add what you would hand to that person.

## What a user can do

| Permission | Default | Notes |
|---|---|---|
| Add files, delete chats, export chats, voice | on | |
| Artifacts, memory, profile settings (display, memory, session, privacy) | on | |
| Make images, share chats, raise run limits | off | Share chats also covers public links to artifacts |
| Turn off approvals | off | without it, runs stay on "Ask" |
| Group chats, jobs, workflows, kanban | off | their agents follow the same sandbox rule |
| Edit skills, agent keys, own model API keys | off | |
| Agent work and Pondering Orb | off | **Risky**: answers approvals for everyone's agents. For Orb's own account, see below |
| Browser, Studio plugins, Ekko agent, coding agents | off | **Risky**: they run on the server, not in a sandbox |
| Agents without a sandbox | off | **Risky**: the same as giving full access |
| Models and providers, files on the server, messaging channels | off | **Risky**: they reach keys |

Everything else is for super admins only: terminals, MCP servers, profiles, plugins, sandboxes, updates, projects, Android, system pages.

A user's own chats are theirs. Two users who share a profile do not see each other's chats. Older chats without an owner show only while one user has the profile. Super admins see all chats.

## Pondering Orb's account

Orb signs in to Studio with an account of its own. Keep it a limited account and give it a group with:

- **Agent work and Pondering Orb**: sends tasks to Studio, follows them and answers approvals. Without it, Orb gets a 403 for all of these.
- One for each agent Orb may start: **Ekko agent**, **Coding agents**. Hermes needs none if the account's profile has a sandbox.
- **Files on the server**, only if Orb should pick the folder an agent works in. Without it the folder is left out.

Orb sees only the chats it started. Studio's own key for Orb (its data and tools) stays with super admins.

## How it is enforced

The page hides what a user can't use, but the server decides.

- `middleware/access.ts` runs after login, before every route. `services/access/policy.ts` lists the routes a user may call and the permission each needs. **A route that is not listed is refused**, so a new route starts closed. Add it there to open it.
- The same check refuses any profile or chat named in the request that isn't the user's.
- `services/access/run-policy.ts` checks every agent run as it starts, whatever started it: a message, the queue, a workflow or a group chat. It counts the person asking and the chat's owner. It drops MCP servers, provider addresses and folders sent along with a message.
- Live connections check `mayUse` when they open. Users have their own rooms, so they only hear about their own chats.
- `services/sandbox/limited.ts` lets a user's agent use only sandboxes of its own profile, made with the settings a super admin saved.
- When a super admin chats in a profile that users also have, the run's token works for that profile only, because the users' agents could read it.

`tests/server/account-permissions.test.ts` covers these rules.

## Limits to know about

- All agents that run outside a sandbox share Studio's one Linux user. That is why those permissions are marked risky.
- Set `AUTH_JWT_SECRET`. Without it, the `.token` file in Studio's data folder signs logins, and anyone who can read that file can sign in as you. Put `AUTH_JWT_SECRET=` with the output of `openssl rand -hex 32` in the `.env` next to the compose file, and recreate the container. Everyone signs in again once.
- There is no per-model access list. A user can pick any model their own providers offer.

## Upgrading

Users that existed before this feature get the default permissions. They lose jobs, kanban, workflows, group chats, skills editing, Ekko and coding agents until a group or the defaults give them back. Super admins notice no difference.
