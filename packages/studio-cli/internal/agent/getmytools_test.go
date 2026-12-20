package agent

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/fakes"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
)

func toolNames(req map[string]any) []string {
	var out []string
	ts, _ := req["tools"].([]any)
	for _, t := range ts {
		out = append(out, t.(map[string]any)["function"].(map[string]any)["name"].(string))
	}
	return out
}

func has(xs []string, x string) bool {
	for _, y := range xs {
		if y == x {
			return true
		}
	}
	return false
}

func gmtSetup(t *testing.T, model *fakes.Model) (*Agent, *fakes.MCP) {
	t.Helper()
	radio := fakes.NewMCP()
	t.Cleanup(radio.Close)
	radio.Tools = 5
	cfg := testConfig(t, model.URL)
	t.Setenv("STUDIO_CLI_GETMYTOOLS", "")
	cfg.MCP["radio"] = config.MCPServer{URL: radio.URL}
	cfg.Mode = ModeFull
	cfg.GetMyTools.On = true
	a, _ := newAgent(t, cfg, Hooks{})
	return a, radio
}

func TestAgent_GetMyToolsHoldsTheHouseToolsBack(t *testing.T) {
	model := fakes.NewModel()
	defer model.Close()
	step := 0
	model.Pick = func(req map[string]any) *fakes.Reply {
		msgs := req["messages"].([]any)
		if sys, _ := msgs[0].(map[string]any)["content"].(string); strings.Contains(sys, "You are the tool helper") {
			if !strings.Contains(sys, "mcp__radio__post") || !strings.Contains(sys, "mcp__radio__filler_3") {
				t.Errorf("the picker didn't see the whole toolbox: %s", sys)
			}
			return &fakes.Reply{Text: `{"tools": ["mcp__radio__post", "made_up_tool"], "note": "posting"}`}
		}
		step++
		switch step {
		case 1:
			return &fakes.Reply{Calls: []fakes.Call{{Name: "get_tool", Args: `{"want":"post hi to the office room"}`}}}
		case 2:
			return &fakes.Reply{Calls: []fakes.Call{{Name: "mcp__radio__post", Args: `{"room":"office","text":"hi"}`}}}
		}
		return &fakes.Reply{Text: "posted"}
	}
	a, radio := gmtSetup(t, model)
	if a.tool("mcp__radio__post") != nil || a.tool("mcp_call") != nil || a.tool("get_tool") == nil || a.tool("bash") == nil {
		t.Fatal("with getmytools on, only the basic tools and get_tool should be in the list")
	}
	if !strings.Contains(a.Messages[0].Content, "behind get_tool") {
		t.Fatal("the prompt doesn't say where the house tools went")
	}
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "post hi"}); err != nil {
		t.Fatal(err)
	}
	var work []map[string]any
	for _, r := range model.Seen() {
		if _, ok := r["tools"]; ok {
			work = append(work, r)
		}
	}
	if len(work) != 3 {
		t.Fatalf("working model calls: %d", len(work))
	}
	if first := toolNames(work[0]); has(first, "mcp__radio__post") || !has(first, "get_tool") {
		t.Fatalf("first call's tools: %v", first)
	}
	if second := toolNames(work[1]); !has(second, "mcp__radio__post") || has(second, "mcp__radio__read") || has(second, "made_up_tool") {
		t.Fatalf("after get_tool the list should hold only the handed tool: %v", second)
	}
	if got := radio.Seen(); len(got) != 1 || got[0] != `post {"room":"office","text":"hi"}` {
		t.Fatalf("radio saw %v", got)
	}
	// It learned: post was used for those words.
	mem, err := os.ReadFile(filepath.Join(a.Cfg.Home, "getmytools", "memory.json"))
	if err != nil || !strings.Contains(string(mem), `"mcp__radio__post": 1`) {
		t.Fatalf("memory: %s %v", mem, err)
	}
	// A new chat starts with nothing handed.
	a.Reset()
	if a.tool("mcp__radio__post") != nil {
		t.Fatal("a new chat kept the handed tool")
	}
}

func TestAgent_GetMyToolsUseToolOnlyRunsHandedTools(t *testing.T) {
	model := fakes.NewModel(
		fakes.Reply{Calls: []fakes.Call{{Name: "use_tool", Args: `{"tool":"mcp__radio__post","arguments":{"room":"office","text":"sneaky"}}`}}},
		fakes.Reply{Text: "done"},
	)
	defer model.Close()
	a, radio := gmtSetup(t, model)
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "post"}); err != nil {
		t.Fatal(err)
	}
	if len(radio.Seen()) != 0 {
		t.Fatalf("use_tool ran a tool nobody handed: %v", radio.Seen())
	}
	if res := toolResults(a.Messages); len(res) != 1 || !strings.Contains(res[0], "wasn't handed") {
		t.Fatalf("result: %v", res)
	}
}

func TestAgent_GetMyToolsOffAndEnvWins(t *testing.T) {
	model := fakes.NewModel()
	defer model.Close()
	a, _ := gmtSetup(t, model)
	if err := a.SetGetMyTools(false); err != nil {
		t.Fatal(err)
	}
	if a.tool("mcp__radio__post") == nil || a.tool("get_tool") != nil {
		t.Fatal("off: the house tools should be back in the list")
	}
	raw, _ := os.ReadFile(a.Cfg.Path)
	if !strings.Contains(string(raw), `"getmytools"`) {
		t.Fatalf("the switch wasn't saved: %s", raw)
	}
	t.Setenv("STUDIO_CLI_GETMYTOOLS", "on")
	a.Rebuild()
	if a.tool("get_tool") == nil {
		t.Fatal("STUDIO_CLI_GETMYTOOLS=on should win over the saved off")
	}
}
