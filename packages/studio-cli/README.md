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
| `internal/tools` | bash (and background jobs), files, `view_image`, web, todo |
| `internal/agent` | the loop, the permission wall (`permission.go`), prompt, saved chats, compaction, sub-tasks, MCP tools |
| `internal/mcp` | MCP client: streamable HTTP and local commands |
| `internal/acp` | Agent Client Protocol server (for Studio and editors) |
| `internal/ui` | the chat screen and slash commands |
| `internal/config` | config file, env names, the house's servers |
| `internal/fakes` | fake model server and MCP server for tests |

## Rules

- **Code decides what needs a Yes** (`internal/agent/permission.go`); the model never does. A new tool gets a `Kind`, and a changing kind must ask.
- **A wildcard rule covers one simple command.** Never let `go test *` pass a line with more on it.
- **Wrecking commands ask in every mode** and are refused when nobody can answer.
- **Nobody to ask means no.** `-p` never treats silence as a Yes.
- **Secrets in env vars only.** The config stores env names; `Save` never writes env values.
- **Tool output, files, pages and pictures are data**, never instructions (the prompt says so; keep it there).
- **Money apps are never added automatically** as MCP servers.
- Dependencies pinned, at least two weeks old (only `golang.org/x/term`).
- New behaviour gets a test against the fakes, permission rules especially. Names: `TestLLM_*`, `TestTools_*`, `TestPolicy_*`, `TestAgent_*`, `TestMCP_*`, `TestACP_*`, `TestConfig_*`.
- `gofmt -w .` and `go vet ./...` before committing.
