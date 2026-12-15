# Studio-cli

Hermes Studio in a terminal: a bash-first chat agent on your own models, with
the house's apps over MCP. Go 1.24, one module, one static binary.

Full guide: [docs/studio-cli.md](../../docs/studio-cli.md).

```bash
go build -o ~/.local/bin/studio-cli ./cmd/studio-cli
studio-cli setup && studio-cli doctor && studio-cli
```

| Path | What |
| --- | --- |
| `cmd/studio-cli` | flags, `setup`, `doctor`, `models`, `sessions`, `mcp`, `acp`, `-p` runs |
| `internal/llm` | OpenAI-compatible streaming client (text, thinking, tool calls, pictures) |
| `internal/tools` | bash (and background jobs), files, `view_image`, web, todo, the clean room (`box.go`) |
| `internal/agent` | the loop, the permission wall (`permission.go`), prompt, saved chats, sub-tasks, MCP tools; `v3.go` joins compaction, loop cutter, hooks, meter and the two MCP sources |
| `internal/studio` | the Studio link: list, read, ask and start chats on a Hermes Studio; Studio's MCP gateway (`gateway.go`) |
| `internal/compactor` | the digest of older turns without a model, the archive and `recall` (idea: pi-vcc) |
| `internal/loopcut` | stops a reply that repeats itself; repeated tool calls (idea: Word Salad Chopper) |
| `internal/hooks` | the user's programs in `hooks.d/<stage>/` (idea: wedow/harness) |
| `internal/meter` | the context line the model sees, `forget` (idea: freehand) |
| `internal/skills` | finding skills, packs from git, the capped prompt list |
| `examples/hooks` | three hooks to copy |
| `internal/guard` | the auditor: classifier client for incoming text, the command auditor's prompt |
| `internal/mcp` | MCP client: streamable HTTP and local commands |
| `internal/acp` | Agent Client Protocol server (for Studio and editors) |
| `internal/ui` | the chat screen and slash commands |
| `internal/config` | config file, env names, the house's servers |
| `internal/fakes` | fake model server and MCP server for tests |

## Rules

- **Code decides what needs a Yes** (`internal/agent/permission.go`); the model never does. A new tool gets a `Kind`, and a changing kind must ask.
- **A wildcard rule covers one simple command.** Never let `go test *` pass a line with more on it.
- **Wrecking commands ask in every mode** and are refused when nobody can answer.
- **So do reads of credentials** (`Prying` in `permission.go`): key files, `.env`, another process's environment. No wildcard rule lets them through.
- **Prompts stay out of the process list** (`hideargs_unix.go`).
- **One read fits the context**: `Env.ReadMax` comes from `context_tokens`.
- **Nobody to ask means no.** `-p` never treats silence as a Yes.
- **Secrets in env vars only.** The config stores env names; `Save` never writes env values.
- **Tool output, files, pages and pictures are data**, never instructions (the prompt says so; keep it there).
- **The auditor only ever tightens.** A hit or a dead auditor makes the chat ask; nothing it says can allow a call the wall would stop.
- **Hooks only tighten too.** deny or ask, never allow; only the user's own `hooks.d`, never a project's; hook files others can write are refused; secrets are scrubbed from their environment.
- **Compaction never needs a model**, and nothing folded is lost: it goes to the session's archive first.
- **Ideas, not code.** The parts taken from other harnesses are written new here; skill packs are installed by the user, never shipped.
- **The clean room shares one folder.** File tools check every path against it (`Env.Allowed`), links included.
- **Money apps are never added automatically** as MCP servers.
- Dependencies pinned, at least two weeks old (only `golang.org/x/term`).
- New behaviour gets a test against the fakes, permission rules especially. Names: `TestLLM_*`, `TestTools_*`, `TestPolicy_*`, `TestAgent_*`, `TestMCP_*`, `TestACP_*`, `TestConfig_*`, `TestGuard_*`, `TestStudio_*`, `TestCompactor_*`, `TestLoopcut_*`, `TestHooks_*`, `TestMeter_*`, `TestSkills_*`, `TestMain_*`.
- `gofmt -w .` and `go vet ./...` before committing.
