package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/fakes"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/getmytools"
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

func TestAgent_GetMyToolsFollowsTheLinkedStudioUntilSetHere(t *testing.T) {
	model := fakes.NewModel()
	defer model.Close()
	var profile string
	st := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/hermes/config" || r.Header.Get("Authorization") != "Bearer studio-login" {
			http.Error(w, "no", 404)
			return
		}
		profile = r.Header.Get("X-Hermes-Profile")
		fmt.Fprint(w, `{"tools":{"getmytools":{"enabled":"on","model":"gemma-4-26b-a4b","max":2,"mode":"lite","ranker_model":"qwen3-reranker-0.6b","ranker_url":"file:///x"}}}`)
	}))
	defer st.Close()
	radio := fakes.NewMCP()
	defer radio.Close()
	cfg := testConfig(t, model.URL)
	t.Setenv("STUDIO_CLI_GETMYTOOLS", "")
	t.Setenv("GMT_TEST_STUDIO_TOKEN", "studio-login")
	cfg.MCP["radio"] = config.MCPServer{URL: radio.URL}
	cfg.Studio = config.StudioLink{URL: st.URL, TokenEnv: "GMT_TEST_STUDIO_TOKEN", Profile: "rea"}
	a, _ := newAgent(t, cfg, Hooks{})
	if profile != "rea" || a.GetMyToolsFrom != "Studio (rea)" || !a.GetMyToolsOn() || cfg.GetMyTools.Model != "gemma-4-26b-a4b" || cfg.GetMyToolsMax() != 2 {
		t.Fatalf("didn't follow Studio: from %q on %v %+v", a.GetMyToolsFrom, a.GetMyToolsOn(), cfg.GetMyTools)
	}
	if !cfg.GetMyToolsLite() || cfg.GetMyTools.RankerModel != "qwen3-reranker-0.6b" || cfg.GetMyTools.RankerURL != "" {
		t.Fatalf("Studio's lite picker (and only an http address) should follow: %+v", cfg.GetMyTools)
	}
	if a.tool("get_tool") == nil {
		t.Fatal("Studio says on: get_tool should be in the list")
	}
	// Set here: it wins and stops following.
	if err := a.SetGetMyTools(false); err != nil {
		t.Fatal(err)
	}
	b, _ := newAgent(t, cfg, Hooks{})
	if b.GetMyToolsFrom != "" || b.GetMyToolsOn() {
		t.Fatal("a setting made here should win over Studio's")
	}
	if err := b.FollowStudio(context.Background()); err != nil || !b.GetMyToolsOn() || b.GetMyToolsFrom == "" {
		t.Fatalf("follow again: %v", err)
	}
}

func TestAgent_GetMyToolsLiteAsksTheRankerNotAChatModel(t *testing.T) {
	model := fakes.NewModel()
	defer model.Close()
	var asked []string
	ranker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Model     string   `json:"model"`
			Query     string   `json:"query"`
			Documents []string `json:"documents"`
		}
		if r.URL.Path != "/v1/rerank" || json.NewDecoder(r.Body).Decode(&body) != nil {
			http.Error(w, "bad", 400)
			return
		}
		asked = append(asked, body.Model+": "+body.Query)
		var res []map[string]any
		for i, d := range body.Documents {
			s := 0.001 + float64(i%3)*0.0001
			if strings.Contains(d, "/ post:") || strings.Contains(d, "/ post [") {
				s = 0.07 // a Nemotron-sized best score
			}
			res = append(res, map[string]any{"index": i, "relevance_score": s})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"results": res})
	}))
	defer ranker.Close()
	step := 0
	model.Pick = func(req map[string]any) *fakes.Reply {
		msgs := req["messages"].([]any)
		if sys, _ := msgs[0].(map[string]any)["content"].(string); strings.Contains(sys, "You are the tool helper") {
			t.Error("lite mode must not ask a chat model to pick")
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
	a.Cfg.GetMyTools.Mode, a.Cfg.GetMyTools.RankerModel, a.Cfg.GetMyTools.RankerURL = "lite", "rank-small", ranker.URL
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "post hi"}); err != nil {
		t.Fatal(err)
	}
	if len(asked) != 1 || asked[0] != "rank-small: post hi to the office room" {
		t.Fatalf("ranker asks: %v", asked)
	}
	if got := radio.Seen(); len(got) != 1 || !strings.HasPrefix(got[0], "post ") {
		t.Fatalf("radio saw %v", got)
	}
}

func TestAgent_GetMyToolsLiteShortlistsWithEmbeddingsAndKeepsThem(t *testing.T) {
	model := fakes.NewModel()
	defer model.Close()
	var ranked []int
	embedded := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/embeddings":
			var body struct {
				Input []string `json:"input"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			embedded += len(body.Input)
			var data []map[string]any
			for i, s := range body.Input {
				v := []float64{0, 1}
				if strings.Contains(s, "post") {
					v = []float64{1, 0}
				}
				data = append(data, map[string]any{"index": i, "embedding": v})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
		case "/v1/rerank":
			var body struct {
				Documents []string `json:"documents"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			ranked = append(ranked, len(body.Documents))
			var res []map[string]any
			for i, d := range body.Documents {
				s := 0.01
				if strings.Contains(d, "/ post:") || strings.Contains(d, "/ post [") {
					s = 0.9
				}
				res = append(res, map[string]any{"index": i, "relevance_score": s})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"results": res})
		default:
			http.Error(w, "no", 404)
		}
	}))
	defer srv.Close()
	step := 0
	model.Pick = func(req map[string]any) *fakes.Reply {
		step++
		if step == 1 {
			return &fakes.Reply{Calls: []fakes.Call{{Name: "get_tool", Args: `{"want":"post hi to the office room"}`}}}
		}
		return &fakes.Reply{Text: "ok"}
	}
	a, radio := gmtSetup(t, model)
	g := &a.Cfg.GetMyTools
	g.Mode, g.RankerModel, g.RankerURL, g.EmbedModel, g.Shortlist = "lite", "rank-small", srv.URL, "embed/small", 2
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "post hi"}); err != nil {
		t.Fatal(err)
	}
	total := a.MCPToolCount()
	_ = radio
	// One rerank call: the shortlist plus the yardstick (with 7 tools the yardstick is the rest).
	if len(ranked) != 1 || ranked[0] > total {
		t.Fatalf("one rerank call over at most %d tools: %v", total, ranked)
	}
	if !has(a.GetMyToolsHeld(), "mcp__radio__post") {
		t.Fatalf("held: %v", a.GetMyToolsHeld())
	}
	if _, err := os.Stat(filepath.Join(a.Cfg.Home, "getmytools", "vectors-embed_small.json")); err != nil {
		t.Fatalf("tool vectors should be kept on disk: %v", err)
	}
}

func TestAgent_GetMyToolsNarrowsByAppAndTagAndPutsBackAnApp(t *testing.T) {
	model := fakes.NewModel()
	defer model.Close()
	var picked []string
	step := 0
	model.Pick = func(req map[string]any) *fakes.Reply {
		msgs := req["messages"].([]any)
		if sys, _ := msgs[0].(map[string]any)["content"].(string); strings.Contains(sys, "You are the tool helper") {
			picked = append(picked, sys)
			if strings.Contains(sys, "mcp__wiki__") {
				t.Errorf("app radio: the picker should not see the wiki's tools")
			}
			return &fakes.Reply{Text: `{"tools": ["mcp__radio__post", "mcp__radio__read"]}`}
		}
		step++
		switch step {
		case 1:
			return &fakes.Reply{Calls: []fakes.Call{{Name: "get_tool", Args: `{"want":"post and read the office room","app":"radio"}`}}}
		case 2:
			return &fakes.Reply{Calls: []fakes.Call{{Name: "get_tool", Args: `{"want":"anything","app":"nope"}`}}}
		case 3:
			return &fakes.Reply{Calls: []fakes.Call{{Name: "put_back", Args: `{"app":"radio"}`}}}
		}
		return &fakes.Reply{Text: "done"}
	}
	radio, wiki := fakes.NewMCP(), fakes.NewMCP()
	t.Cleanup(radio.Close)
	t.Cleanup(wiki.Close)
	cfg := testConfig(t, model.URL)
	t.Setenv("STUDIO_CLI_GETMYTOOLS", "")
	cfg.MCP["radio"] = config.MCPServer{URL: radio.URL}
	cfg.MCP["wiki"] = config.MCPServer{URL: wiki.URL}
	cfg.Mode = ModeFull
	cfg.GetMyTools.On = true
	cfg.GetMyTools.Tags = map[string]string{"radio__post": "office, news"}
	a, _ := newAgent(t, cfg, Hooks{})
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "go"}); err != nil {
		t.Fatal(err)
	}
	if len(picked) != 1 {
		t.Fatalf("one pick (the unknown app asks nobody): %d", len(picked))
	}
	var handed, missing, back string
	for _, m := range a.Messages {
		switch {
		case strings.HasPrefix(m.Content, "Handed"):
			handed = m.Content
		case strings.HasPrefix(m.Content, "No tool matches"):
			missing = m.Content
		case strings.HasPrefix(m.Content, "Put back"):
			back = m.Content
		}
	}
	if !strings.Contains(handed, "radio:\n- mcp__radio__post [does, messages, news, office]") || !strings.Contains(handed, "- mcp__radio__read [reads, messages]") {
		t.Fatalf("handed tools should be grouped by app with their tags:\n%s", handed)
	}
	if !strings.Contains(missing, "app nope") || !strings.Contains(missing, "radio, wiki") {
		t.Fatalf("an unknown app should list the apps: %q", missing)
	}
	if !strings.Contains(back, "mcp__radio__post") || !strings.Contains(back, "mcp__radio__read") || len(a.GetMyToolsHeld()) != 0 {
		t.Fatalf("put_back app radio: %q, held %v", back, a.GetMyToolsHeld())
	}
}

func TestAgent_GetMyToolsWritesExampleAsksOnceAndPicksByThem(t *testing.T) {
	model := fakes.NewModel()
	defer model.Close()
	writes := 0
	model.Pick = func(req map[string]any) *fakes.Reply {
		msgs := req["messages"].([]any)
		if c, _ := msgs[0].(map[string]any)["content"].(string); strings.Contains(c, "write 6 different short requests") {
			writes++
			return &fakes.Reply{Text: `Sure: {"post": ["tell the office the backup is done", "drop a note in the kitchen room"], "read": ["what's new in the office room"]}`}
		}
		return &fakes.Reply{Text: "ok"}
	}
	var embedded []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Input []string `json:"input"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		embedded = append(embedded, body.Input...)
		var data []map[string]any
		for i, s := range body.Input {
			v := []float64{0.1, 0.1, 1}
			if strings.Contains(s, "backup is done") || strings.Contains(s, "kitchen room") {
				v = []float64{1, 0, 0}
			}
			data = append(data, map[string]any{"index": i, "embedding": v})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
	}))
	defer srv.Close()
	a, _ := gmtSetup(t, model)
	n, err := a.GetMyToolsExamples(context.Background(), nil)
	if err != nil || n != 2 || writes != 1 {
		t.Fatalf("examples: n=%d writes=%d err=%v", n, writes, err)
	}
	if n, _ := a.GetMyToolsExamples(context.Background(), nil); n != 0 || writes != 2 {
		// the fillers got none, so they are asked again; post and read are kept
		if n != 0 {
			t.Fatalf("kept examples were written again: %d", n)
		}
	}
	var post getmytools.Tool
	for _, tl := range a.GetMyToolsShelf() {
		if tl.Orig == "post" {
			post = tl
		}
	}
	if len(post.Examples) != 2 {
		t.Fatalf("shelf examples: %+v", post)
	}
	// Embedding only (no ranker model): the ask matches post's example asks.
	g := &a.Cfg.GetMyTools
	g.Mode, g.EmbedModel, g.EmbedURL = "lite", "embed/small", srv.URL
	all, _ := a.shelf()
	pick := a.gmtPicker().Choose(context.Background(), "tell everyone the backup is done", all, nil, 3)
	if len(pick.Tools) != 1 || pick.Tools[0] != "mcp__radio__post" || pick.By != "embedding" {
		t.Fatalf("pick: %+v", pick)
	}
	found := false
	for _, s := range embedded {
		found = found || strings.Contains(s, "Query: drop a note in the kitchen room")
	}
	if !found {
		t.Fatalf("example asks should be embedded as asks: %v", embedded)
	}
}
