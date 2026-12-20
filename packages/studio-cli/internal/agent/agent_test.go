package agent

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/fakes"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
)

func testConfig(t *testing.T, modelURL string) *config.Config {
	t.Helper()
	t.Setenv("STUDIO_CLI_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir()) // the tester's own ~/.claude/skills must not leak in
	for _, k := range []string{"ARGOS_URL", "STUDIO_RADIO_URL", "STUDIO_WORKSHOP_URL", "HERMES_WEB_UI_URL", "STUDIO_CLI_MODE", "STUDIO_CLI_SEARCH_URL", "STUDIO_CLI_VISION_MODEL", "STUDIO_CLI_SKILLS", "STUDIO_URL", "STUDIO_TOKEN", "HERMES_WEB_UI_TOKEN", "STUDIO_CLI_GUARD_URL", "STUDIO_CLI_GUARD_COMMAND_MODEL", "STUDIO_CLI_STUDIO_GATEWAY", "STUDIO_CLI_COMPACT"} {
		t.Setenv(k, "")
	}
	t.Setenv("STUDIO_CLI_BASE_URL", modelURL+"/v1")
	t.Setenv("STUDIO_CLI_MODEL", "big")
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func newAgent(t *testing.T, cfg *config.Config, hooks Hooks) (*Agent, string) {
	t.Helper()
	dir := t.TempDir()
	a, err := New(context.Background(), Options{Cfg: cfg, Cwd: dir, Hooks: hooks})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(a.Close)
	return a, dir
}

func toolResults(msgs []llm.Message) []string {
	var out []string
	for _, m := range msgs {
		if m.Role == "tool" {
			out = append(out, m.Content)
		}
	}
	return out
}

func TestAgent_RunsToolsThenAnswers(t *testing.T) {
	m := fakes.NewModel(
		fakes.Reply{Text: "Looking.", Calls: []fakes.Call{{Name: "bash", Args: `{"command":"echo one; ls"}`}, {Name: "read_file", Args: `{"path":"note.txt"}`}}},
		fakes.Reply{Text: "The note says hello."},
	)
	defer m.Close()
	a, dir := newAgent(t, testConfig(t, m.URL), Hooks{})
	os.WriteFile(filepath.Join(dir, "note.txt"), []byte("hello\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "AGENTS.md"), []byte("@RULES.md\nUse tabs.\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "RULES.md"), []byte("Never push to main.\n"), 0o644)
	a.Rebuild()
	out, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "what does the note say?"})
	if err != nil || out != "The note says hello." {
		t.Fatalf("out %q err %v", out, err)
	}
	res := toolResults(a.Messages)
	if len(res) != 2 || !strings.Contains(res[0], "note.txt\n[exit 0") || !strings.Contains(res[1], "1\thello") {
		t.Fatalf("tool results: %q", res)
	}
	sys := a.Messages[0].Content
	if !strings.Contains(sys, "Never push to main.") || !strings.Contains(sys, "Use tabs.") || strings.Contains(sys, "@RULES.md") {
		t.Fatalf("project instructions missing from the prompt")
	}
	// The second request carried the tool results back.
	second := m.Seen()[1]["messages"].([]any)
	if last := second[len(second)-1].(map[string]any); last["role"] != "tool" {
		t.Fatalf("last message of 2nd request: %v", last)
	}
	// Saved, and a new agent can carry on from it.
	b, _ := newAgent(t, a.Cfg, Hooks{})
	if err := b.Resume(a.Meta.ID); err != nil || len(b.Messages) != len(a.Messages) || b.Meta.Title != "what does the note say?" {
		t.Fatalf("resume: %v, %d vs %d messages", err, len(b.Messages), len(a.Messages))
	}
	if list := b.Store.List(dir); len(list) != 1 {
		t.Fatalf("session list: %v", list)
	}
}

func TestAgent_ChangesNeedAYesAndNoIsToldToTheModel(t *testing.T) {
	m := fakes.NewModel(
		fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"touch made-1"}`}}},
		fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"touch made-2"}`}}},
		fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"touch made-3"}`}, {Name: "write_file", Args: `{"path":"w.txt","content":"x"}`}}},
		fakes.Reply{Text: "done"},
	)
	defer m.Close()
	var asked []Question
	answers := []Answer{{Feedback: "use mkdir instead"}, {Allow: true, Always: true}, {}}
	a, dir := newAgent(t, testConfig(t, m.URL), Hooks{Ask: func(ctx context.Context, q Question) Answer {
		asked = append(asked, q)
		ans := answers[0]
		answers = answers[1:]
		return ans
	}})
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "go"}); err != nil {
		t.Fatal(err)
	}
	exists := func(name string) bool { _, err := os.Stat(filepath.Join(dir, name)); return err == nil }
	if exists("made-1") || !exists("made-2") || !exists("made-3") || exists("w.txt") {
		t.Fatalf("made-1 %v made-2 %v made-3 %v w.txt %v", exists("made-1"), exists("made-2"), exists("made-3"), exists("w.txt"))
	}
	// touch was asked twice (no, then always); the third touch ran on the remembered rule; write_file was asked and refused.
	if len(asked) != 3 || asked[1].Rule != "bash:touch *" || asked[2].Tool != "write_file" {
		t.Fatalf("asked: %+v", asked)
	}
	res := toolResults(a.Messages)
	if !strings.Contains(res[0], `Not run: the user said no and added: "use mkdir instead"`) || !strings.Contains(res[3], "Not run") {
		t.Fatalf("results: %q", res)
	}
}

func TestAgent_NobodyToAskMeansNo(t *testing.T) {
	m := fakes.NewModel(
		fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"touch x"}`}, {Name: "bash", Args: `{"command":"ls"}`}, {Name: "nope", Args: `{}`}, {Name: "bash", Args: `{bad json`}}},
		fakes.Reply{Text: "ok"},
	)
	defer m.Close()
	a, dir := newAgent(t, testConfig(t, m.URL), Hooks{})
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "go"}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "x")); err == nil {
		t.Fatal("a changing command ran with nobody to ask")
	}
	res := toolResults(a.Messages)
	if !strings.Contains(res[0], "needs the user's Yes") || !strings.Contains(res[1], "exit 0") || !strings.Contains(res[2], "no tool") || !strings.Contains(res[3], "not valid JSON") {
		t.Fatalf("results: %q", res)
	}
}

func TestAgent_FullModeStillStopsWreckingCommandsWithNobodyToAsk(t *testing.T) {
	m := fakes.NewModel(fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"echo would-run; reboot"}`}}}, fakes.Reply{Text: "ok"})
	defer m.Close()
	cfg := testConfig(t, m.URL)
	cfg.Mode = ModeFull
	a, _ := newAgent(t, cfg, Hooks{})
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "go"}); err != nil {
		t.Fatal(err)
	}
	if res := toolResults(a.Messages); !strings.Contains(res[0], "Not run") || strings.Contains(res[0], "would-run") {
		t.Fatalf("results: %q", res)
	}
}

func TestAgent_PicturesRideInAUserMessage(t *testing.T) {
	m := fakes.NewModel(fakes.Reply{Calls: []fakes.Call{{Name: "view_image", Args: `{"path":"p.png"}`}}}, fakes.Reply{Text: "a dot"})
	defer m.Close()
	a, dir := newAgent(t, testConfig(t, m.URL), Hooks{})
	// A 1x1 PNG.
	png := []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 'I', 'H', 'D', 'R', 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 0x0d, 'I', 'D', 'A', 'T', 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0, 0x1f, 0, 5, 0, 1, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0, 0, 0, 0, 'I', 'E', 'N', 'D', 0xae, 0x42, 0x60, 0x82}
	os.WriteFile(filepath.Join(dir, "p.png"), png, 0o644)
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "look"}); err != nil {
		t.Fatal(err)
	}
	msgs := m.Seen()[1]["messages"].([]any)
	last := msgs[len(msgs)-1].(map[string]any)
	parts, ok := last["content"].([]any)
	if last["role"] != "user" || !ok || len(parts) != 2 || !strings.HasPrefix(parts[1].(map[string]any)["image_url"].(map[string]any)["url"].(string), "data:image/png;base64,") {
		t.Fatalf("last message: %v", last)
	}
	// A user message with a picture attached.
	msg, err := UserMessage("see", []string{filepath.Join(dir, "p.png")})
	if err != nil || !msg.HasImage() {
		t.Fatalf("user message: %v", err)
	}
}

func TestAgent_VisionModelDescribesForABlindModel(t *testing.T) {
	m := fakes.NewModel()
	defer m.Close()
	m.Pick = func(req map[string]any) *fakes.Reply {
		if req["model"] == "eyes" {
			return &fakes.Reply{Text: "a red dot"}
		}
		if len(req["messages"].([]any)) <= 2 {
			return &fakes.Reply{Calls: []fakes.Call{{Name: "view_image", Args: `{"path":"p.gif"}`}}}
		}
		return &fakes.Reply{Text: "done"}
	}
	cfg := testConfig(t, m.URL)
	cfg.VisionModel = "eyes"
	a, dir := newAgent(t, cfg, Hooks{})
	os.WriteFile(filepath.Join(dir, "p.gif"), []byte("GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\x00\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"), 0o644)
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "look"}); err != nil {
		t.Fatal(err)
	}
	res := toolResults(a.Messages)
	if len(res) != 1 || !strings.Contains(res[0], "a red dot") {
		t.Fatalf("results: %q", res)
	}
	for _, msg := range a.Messages {
		if msg.HasImage() {
			t.Fatal("the picture went to the main model")
		}
	}
}

func TestAgent_EmptyReplyIsNudgedOnce(t *testing.T) {
	m := fakes.NewModel(fakes.Reply{Reasoning: "thinking only"}, fakes.Reply{Text: "here"})
	defer m.Close()
	a, _ := newAgent(t, testConfig(t, m.URL), Hooks{})
	out, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "hi"})
	if err != nil || out != "here" || len(m.Seen()) != 2 {
		t.Fatalf("out %q err %v calls %d", out, err, len(m.Seen()))
	}
}

func TestAgent_StopsAfterMaxTurns(t *testing.T) {
	m := fakes.NewModel()
	defer m.Close()
	m.Pick = func(map[string]any) *fakes.Reply {
		return &fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"ls"}`}}}
	}
	cfg := testConfig(t, m.URL)
	cfg.MaxTurns = 3
	a, _ := newAgent(t, cfg, Hooks{})
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "loop"}); err == nil || !strings.Contains(err.Error(), "3 model turns") {
		t.Fatalf("got %v", err)
	}
}

func TestAgent_CompactKeepsTheTailAndAValidHistory(t *testing.T) {
	m := fakes.NewModel()
	defer m.Close()
	m.Pick = func(req map[string]any) *fakes.Reply {
		msgs := req["messages"].([]any)
		if strings.Contains(msgs[0].(map[string]any)["content"].(string), "hand-over notes") {
			return &fakes.Reply{Text: "NOTES: the user wants X; file a.go was changed."}
		}
		return &fakes.Reply{Text: "ok"}
	}
	cfg := testConfig(t, m.URL)
	cfg.ContextTokens = 4000
	cfg.Compact = "model"
	a, _ := newAgent(t, cfg, Hooks{})
	big := strings.Repeat("line of tool output\n", 400)
	for i := 0; i < 6; i++ {
		a.Messages = append(a.Messages,
			llm.Message{Role: "user", Content: "step"},
			llm.Message{Role: "assistant", ToolCalls: []llm.ToolCall{{ID: "c", Type: "function"}}},
			llm.Message{Role: "tool", ToolCallID: "c", Content: big},
			llm.Message{Role: "assistant", Content: "did it"})
	}
	before := len(a.Messages)
	if err := a.Compact(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	if len(a.Messages) >= before || a.Messages[0].Role != "system" || !strings.Contains(a.Messages[1].Content, "NOTES: the user wants X") {
		t.Fatalf("%d -> %d messages; second: %.80q", before, len(a.Messages), a.Messages[1].Content)
	}
	// No tool result may be left without the call before it.
	for i, msg := range a.Messages {
		if msg.Role == "tool" && a.Messages[i-1].Role != "assistant" && a.Messages[i-1].Role != "tool" {
			t.Fatalf("orphan tool result at %d", i)
		}
	}
	if a.Messages[2].Role == "tool" {
		t.Fatal("the kept tail starts with a tool result")
	}
}

func TestAgent_ManyMCPToolsGoBehindTwoTools(t *testing.T) {
	model := fakes.NewModel(
		fakes.Reply{Calls: []fakes.Call{{Name: "mcp_tools", Args: `{"server":"radio","query":"post"}`}}},
		fakes.Reply{Calls: []fakes.Call{{Name: "mcp_call", Args: `{"server":"radio","tool":"post","arguments":{"room":"office","text":"hi"}}`}}},
		fakes.Reply{Text: "posted"},
	)
	defer model.Close()
	radio := fakes.NewMCP()
	defer radio.Close()
	radio.Key, radio.Tools = "desk-key", 20
	t.Setenv("RADIO_KEY_FOR_TEST", "desk-key")
	cfg := testConfig(t, model.URL)
	cfg.MCP["radio"] = config.MCPServer{URL: radio.URL, Headers: map[string]string{"Authorization": "Bearer ${RADIO_KEY_FOR_TEST}"}}
	var asked []string
	a, _ := newAgent(t, cfg, Hooks{Ask: func(ctx context.Context, q Question) Answer {
		asked = append(asked, q.Rule)
		return Answer{Allow: true}
	}})
	if a.tool("mcp_call") == nil || a.tool("mcp__radio__post") != nil {
		t.Fatal("22 MCP tools should sit behind mcp_tools/mcp_call")
	}
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "post hi"}); err != nil {
		t.Fatal(err)
	}
	if got := radio.Seen(); len(got) != 1 || got[0] != `post {"room":"office","text":"hi"}` {
		t.Fatalf("radio saw %v", got)
	}
	if len(asked) != 1 || asked[0] != "mcp:radio/post" {
		t.Fatalf("asked %v", asked)
	}
	if res := toolResults(a.Messages); !strings.Contains(res[0], "radio / post") || !strings.Contains(res[0], `"room"`) {
		t.Fatalf("mcp_tools result: %q", res[0])
	}
	if !strings.Contains(a.Messages[0].Content, "- radio: post, read") {
		t.Fatal("the prompt doesn't list the server")
	}
}

func TestAgent_FewMCPToolsAreDirectAndABadServerIsSkipped(t *testing.T) {
	model := fakes.NewModel(fakes.Reply{Calls: []fakes.Call{{Name: "mcp__radio__read", Args: `{}`}}}, fakes.Reply{Text: "read"})
	defer model.Close()
	radio := fakes.NewMCP()
	defer radio.Close()
	radio.SSE = true
	cfg := testConfig(t, model.URL)
	cfg.MCP["radio"] = config.MCPServer{URL: radio.URL}
	cfg.MCP["down"] = config.MCPServer{URL: "http://127.0.0.1:1/mcp"}
	cfg.Mode = ModeFull
	var notes []string
	a, _ := newAgent(t, cfg, Hooks{Note: func(s string) { notes = append(notes, s) }})
	if len(notes) != 1 || !strings.Contains(notes[0], "MCP down is off") {
		t.Fatalf("notes: %v", notes)
	}
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "read"}); err != nil {
		t.Fatal(err)
	}
	if got := radio.Seen(); len(got) != 1 || !strings.HasPrefix(got[0], "read") {
		t.Fatalf("radio saw %v", got)
	}
}

func TestAgent_SubTaskAnswersWithItsLastMessageOnly(t *testing.T) {
	m := fakes.NewModel()
	defer m.Close()
	m.Pick = func(req map[string]any) *fakes.Reply {
		msgs := req["messages"].([]any)
		sys := msgs[0].(map[string]any)["content"].(string)
		last := msgs[len(msgs)-1].(map[string]any)
		switch {
		case strings.Contains(sys, "You are a sub-task") && last["role"] == "user":
			return &fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"echo secret-detail"}`}}}
		case strings.Contains(sys, "You are a sub-task"):
			return &fakes.Reply{Text: "found it in a.go"}
		case last["role"] == "user":
			return &fakes.Reply{Calls: []fakes.Call{{Name: "task", Args: `{"description":"find it","prompt":"find where X is"}`}}}
		}
		return &fakes.Reply{Text: "it is in a.go"}
	}
	a, _ := newAgent(t, testConfig(t, m.URL), Hooks{})
	out, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "where is X"})
	if err != nil || out != "it is in a.go" {
		t.Fatalf("out %q err %v", out, err)
	}
	res := toolResults(a.Messages)
	if len(res) != 1 || res[0] != "found it in a.go" {
		t.Fatalf("results: %q", res)
	}
	// The sub-task has no task tool of its own.
	for _, req := range m.Seen() {
		sys := req["messages"].([]any)[0].(map[string]any)["content"].(string)
		raw, _ := json.Marshal(req["tools"])
		if strings.Contains(sys, "You are a sub-task") && strings.Contains(string(raw), `"name":"task"`) {
			t.Fatal("a sub-task can start sub-tasks")
		}
	}
}

func TestAgent_StopLeavesAHistoryTheModelAccepts(t *testing.T) {
	m := fakes.NewModel(fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"sleep 20"}`}, {Name: "bash", Args: `{"command":"ls"}`}}})
	defer m.Close()
	ctx, cancel := context.WithCancel(context.Background())
	a, _ := newAgent(t, testConfig(t, m.URL), Hooks{ToolStart: func(id, name, kind, summary string, args json.RawMessage) { cancel() }})
	a.Policy.SetMode(ModeFull)
	if _, err := a.Run(ctx, llm.Message{Role: "user", Content: "go"}); err == nil {
		t.Fatal("want a stop")
	}
	// Every tool call has its result, so the next message can be sent.
	if res := toolResults(a.Messages); len(res) != 2 || !strings.Contains(res[0], "stopped by the user") || !strings.Contains(res[1], "Not run") {
		t.Fatalf("results: %q", res)
	}
	if last := a.Messages[len(a.Messages)-1]; last.Role != "user" || !strings.Contains(last.Content, "stopped you") {
		t.Fatalf("last: %+v", last)
	}
}

func TestAgent_SkillsAreListedByPath(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", t.TempDir())
	t.Setenv("STUDIO_CLI_SKILLS", "")
	os.MkdirAll(filepath.Join(home, "skills", "caveman"), 0o755)
	os.WriteFile(filepath.Join(home, "skills", "caveman", "SKILL.md"), []byte("---\nname: caveman\ndescription: Short words only.\n---\nbody"), 0o644)
	skills := FindSkills(home, t.TempDir())
	if len(skills) != 1 || skills[0].Description != "Short words only." {
		t.Fatalf("got %+v", skills)
	}
	p := SystemPrompt(PromptInput{Home: home, Cwd: t.TempDir(), Skills: skills, Mode: ModePlan})
	if !strings.Contains(p, "caveman: Short words only.") || !strings.Contains(p, "skills/<name>/SKILL.md") || !strings.Contains(p, "Mode: plan") {
		t.Fatal("the prompt doesn't list the skill or the mode")
	}
}

func TestAgent_PromptCarriesAddOnsAndWhatEachServerIsFor(t *testing.T) {
	home, cwd := t.TempDir(), t.TempDir()
	t.Setenv("HOME", t.TempDir())
	os.WriteFile(filepath.Join(cwd, "AGENTS.md"), []byte("Project rule: run go vet."), 0o644)
	p := SystemPrompt(PromptInput{
		Home: home, Cwd: cwd, Mode: ModeAsk,
		Servers: map[string][]string{"workshop": {"run_job", "start_workspace"}},
		About:   map[string]string{"workshop": "Workshop runs throwaway jobs\nand keeps workspaces."},
		Addons:  "\n## house\n\nUse Workshop for package tries.\n",
	})
	for _, want := range []string{
		"Where to run things",
		"What it says it is for: Workshop runs throwaway jobs and keeps workspaces.",
		"# The user's add-on prompts",
		"Use Workshop for package tries.",
		"Project rule: run go vet.",
	} {
		if !strings.Contains(p, want) {
			t.Fatalf("missing %q", want)
		}
	}
	if strings.Index(p, "Use Workshop for package tries.") > strings.Index(p, "Project rule") {
		t.Fatal("add-ons go before the project's own rules, which win")
	}
}
