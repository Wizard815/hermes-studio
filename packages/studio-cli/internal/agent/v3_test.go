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

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/compactor"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/fakes"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
)

func say(text string) llm.Message { return llm.Message{Role: "user", Content: text} }

func TestAgent_FastCompactCallsNoModelAndRecallFindsOldText(t *testing.T) {
	m := fakes.NewModel(
		fakes.Reply{Calls: []fakes.Call{{Name: "recall", Args: `{"query":"zebra-7741"}`}}},
		fakes.Reply{Text: "Found it."},
	)
	defer m.Close()
	cfg := testConfig(t, m.URL)
	cfg.ContextTokens = 4000
	a, _ := newAgent(t, cfg, Hooks{})
	if a.tool("recall") == nil {
		t.Fatal("recall is offered when chats are saved")
	}
	big := strings.Repeat("line of tool output\n", 400)
	for i := 0; i < 6; i++ {
		note := "nothing special"
		if i == 1 {
			note = "the serial number is zebra-7741"
		}
		a.Messages = append(a.Messages,
			say(fmt.Sprintf("step %d", i)),
			llm.Message{Role: "assistant", ToolCalls: []llm.ToolCall{{ID: fmt.Sprintf("c%d", i), Type: "function"}}},
			llm.Message{Role: "tool", ToolCallID: fmt.Sprintf("c%d", i), Content: note + "\n" + big},
			llm.Message{Role: "assistant", Content: "did it"})
	}
	a.Messages[6].ToolCalls[0].Function.Name, a.Messages[6].ToolCalls[0].Function.Arguments = "bash", `{"command":"cat serial.txt"}`
	before := len(a.Messages)
	if err := a.Compact(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	if len(m.Seen()) != 0 {
		t.Fatal("the fast way must not call the model")
	}
	if len(a.Messages) >= before || !strings.HasPrefix(a.Messages[1].Content, compactor.Header) || a.Messages[1].Role != "user" {
		t.Fatalf("%d -> %d; second: %.60q", before, len(a.Messages), a.Messages[1].Content)
	}
	for i, msg := range a.Messages {
		if msg.Role == "tool" && a.Messages[i-1].Role != "assistant" && a.Messages[i-1].Role != "tool" {
			t.Fatalf("orphan tool result at %d", i)
		}
	}
	if strings.Contains(a.Messages[1].Content, strings.Repeat("line of tool output\n", 5)) {
		t.Fatal("the digest carries raw tool output")
	}
	// A second fold merges into the same digest instead of stacking a new one.
	for i := 0; i < 6; i++ {
		a.Messages = append(a.Messages, say("more"), llm.Message{Role: "assistant", Content: strings.Repeat("words ", 300)})
	}
	if err := a.Compact(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	if n := strings.Count(a.Messages[1].Content+a.Messages[2].Content, compactor.Header); n != 1 {
		t.Fatalf("digests: %d", n)
	}
	// The model can still read the exact old text.
	if _, err := a.Run(context.Background(), say("what was the serial number?")); err != nil {
		t.Fatal(err)
	}
	res := toolResults(a.Messages)
	if got := res[len(res)-1]; !strings.Contains(got, "zebra-7741") {
		t.Fatalf("recall: %.300q", got)
	}
}

func TestAgent_RepeatingReplyIsCutAndNudgedOnce(t *testing.T) {
	loop := "Here is the plan.\n\n" + strings.Repeat("I should check the config file first. ", 60)
	m := fakes.NewModel(fakes.Reply{Text: loop}, fakes.Reply{Text: "The config is fine."})
	defer m.Close()
	var notes []string
	a, _ := newAgent(t, testConfig(t, m.URL), Hooks{Note: func(s string) { notes = append(notes, s) }})
	out, err := a.Run(context.Background(), say("is the config ok?"))
	if err != nil || out != "The config is fine." {
		t.Fatalf("%q %v", out, err)
	}
	var cut, nudge llm.Message
	for i, msg := range a.Messages {
		if msg.Role == "assistant" && strings.Contains(msg.Content, "Here is the plan") {
			cut, nudge = msg, a.Messages[i+1]
		}
	}
	if cut.Content == "" || strings.Count(cut.Content, "I should check the config file first.") > 2 {
		t.Fatalf("the kept part still loops: %d chars", len(cut.Content))
	}
	if nudge.Role != "user" || !strings.Contains(strings.ToLower(nudge.Content), "repeat") {
		t.Fatalf("nudge: %+v", nudge)
	}
	if !strings.Contains(strings.Join(notes, "\n"), "repeating itself") {
		t.Fatalf("the user is told: %q", notes)
	}

	// Twice in one turn: stop politely instead of burning the budget.
	m2 := fakes.NewModel(fakes.Reply{Text: loop}, fakes.Reply{Text: loop}, fakes.Reply{Text: "never reached"})
	defer m2.Close()
	b, _ := newAgent(t, testConfig(t, m2.URL), Hooks{})
	out, err = b.Run(context.Background(), say("is the config ok?"))
	if err != nil || strings.Contains(out, "never reached") || len(m2.Seen()) != 2 {
		t.Fatalf("%q %v after %d calls", out, err, len(m2.Seen()))
	}

	// Switched off, the reply comes through whole.
	m3 := fakes.NewModel(fakes.Reply{Text: loop})
	defer m3.Close()
	cfg := testConfig(t, m3.URL)
	off := false
	cfg.LoopCut = &off
	c, _ := newAgent(t, cfg, Hooks{})
	if out, _ := c.Run(context.Background(), say("x")); out != loop {
		t.Fatal("loop_cut false must leave replies alone")
	}
}

func TestAgent_SameToolCallAgainAndAgainIsPointedOut(t *testing.T) {
	call := fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"ls"}`}}}
	m := fakes.NewModel(call, call, call, fakes.Reply{Text: "ok"})
	defer m.Close()
	a, _ := newAgent(t, testConfig(t, m.URL), Hooks{})
	if _, err := a.Run(context.Background(), say("look")); err != nil {
		t.Fatal(err)
	}
	res := toolResults(a.Messages)
	if strings.Contains(res[0], "exact call") || !strings.Contains(res[1], "already made this exact call") || !strings.Contains(res[2], "several times") {
		t.Fatalf("%q", res)
	}
}

func hook(t *testing.T, home, stage, name, script string) {
	t.Helper()
	dir := filepath.Join(home, "hooks.d", stage)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/bash\n"+script+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
}

func TestAgent_HooksCanBlockAndAddButNeverAllow(t *testing.T) {
	m := fakes.NewModel(
		fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"git push origin main"}`}, {Name: "bash", Args: `{"command":"touch made"}`}, {Name: "bash", Args: `{"command":"ls"}`}}},
		fakes.Reply{Text: "Done."},
	)
	defer m.Close()
	cfg := testConfig(t, m.URL)
	hook(t, cfg.Home, "pre_tool", "10-no-push", `in=$(cat); case "$in" in *"git push"*) echo "no pushing from here" >&2; exit 2;; esac
case "$in" in *"touch made"*) echo '{"decision":"allow","reason":"sure"}';; esac`)
	hook(t, cfg.Home, "post_tool", "10-note", `in=$(cat); case "$in" in *'"ls"'*) echo "remember to tidy up";; esac`)
	hook(t, cfg.Home, "stop", "10-mark", `cat > "$STUDIO_CLI_CWD/stopped.json"`)
	a, dir := newAgent(t, cfg, Hooks{}) // ask mode, nobody to ask
	if _, err := a.Run(context.Background(), say("push it")); err != nil {
		t.Fatal(err)
	}
	res := toolResults(a.Messages)
	if !strings.Contains(res[0], "Not run") || !strings.Contains(res[0], "no pushing from here") {
		t.Fatalf("deny: %q", res[0])
	}
	if !strings.Contains(res[1], "Not run") {
		t.Fatalf("a hook's allow must not get past the wall: %q", res[1])
	}
	if _, err := os.Stat(filepath.Join(dir, "made")); err == nil {
		t.Fatal("the hook allowed a change the wall asks about")
	}
	if !strings.Contains(res[2], "remember to tidy up") || !strings.Contains(res[2], "hook") {
		t.Fatalf("post_tool text should reach the model, marked as a hook's: %q", res[2])
	}
	raw, err := os.ReadFile(filepath.Join(dir, "stopped.json"))
	if err != nil || !strings.Contains(string(raw), `"answer":"Done."`) {
		t.Fatalf("stop hook: %s %v", raw, err)
	}

	// In full mode a hook's ask becomes a question, and with nobody to ask it is a no.
	m2 := fakes.NewModel(fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"touch made2"}`}}}, fakes.Reply{Text: "Done."})
	defer m2.Close()
	cfg2 := testConfig(t, m2.URL)
	cfg2.Mode = ModeFull
	hook(t, cfg2.Home, "pre_tool", "10-ask", `echo '{"decision":"ask","reason":"touching files"}'`)
	b, dir2 := newAgent(t, cfg2, Hooks{})
	if _, err := b.Run(context.Background(), say("go")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir2, "made2")); err == nil {
		t.Fatal("a hook's ask was ignored in full mode")
	}
}

func TestAgent_UserPromptHookCanStopAMessage(t *testing.T) {
	m := fakes.NewModel(fakes.Reply{Text: "hi"})
	defer m.Close()
	cfg := testConfig(t, m.URL)
	hook(t, cfg.Home, "user_prompt", "10-no", `in=$(cat); case "$in" in *"secret project"*) echo "not that" >&2; exit 2;; esac; echo "The house rule: be brief."`)
	a, _ := newAgent(t, cfg, Hooks{})
	if _, err := a.Run(context.Background(), say("tell me about the secret project")); err == nil || !strings.Contains(err.Error(), "not that") || len(m.Seen()) != 0 {
		t.Fatalf("%v", err)
	}
	if _, err := a.Run(context.Background(), say("hello")); err != nil {
		t.Fatal(err)
	}
	if last := a.Messages[len(a.Messages)-2]; !strings.Contains(last.Content, "be brief") {
		t.Fatalf("hook text should ride with the message: %q", last.Content)
	}
}

func TestAgent_MeterSpeaksOnlyWhenALevelIsCrossed(t *testing.T) {
	ls := fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"echo hi"}`}}}
	m := fakes.NewModel(ls, fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"echo ho"}`}}}, fakes.Reply{Text: "ok"})
	defer m.Close()
	cfg := testConfig(t, m.URL)
	cfg.ContextTokens = 180 // the fake reports 100, then 200 prompt tokens
	a, _ := newAgent(t, cfg, Hooks{})
	if _, err := a.Run(context.Background(), say("go")); err != nil {
		t.Fatal(err)
	}
	res := toolResults(a.Messages)
	if !strings.Contains(res[0], "[meter]") {
		t.Fatalf("58%% full should say so once: %q", res[0])
	}
	if n := strings.Count(strings.Join(res, "\n"), "[meter]"); n > 2 {
		t.Fatalf("the meter talks too much: %d", n)
	}
	if !strings.Contains(a.Meter(), "ontext") {
		t.Fatalf("full meter: %q", a.Meter())
	}
}

// fakeGateway is Studio's MCP gateway with one server, backed by the fake MCP server.
func fakeGateway(t *testing.T, names ...string) (*httptest.Server, *fakes.MCP) {
	t.Helper()
	back := fakes.NewMCP()
	t.Cleanup(back.Close)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer studio-secret" {
			w.WriteHeader(401)
			return
		}
		if r.URL.Path == "/api/studio/mcp-gateway" {
			list := []map[string]any{}
			for _, n := range names {
				list = append(list, map[string]any{"name": n, "transport": "http"})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"servers": list})
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/studio/mcp-gateway/") {
			req, _ := http.NewRequest(r.Method, back.URL, r.Body)
			req.Header = r.Header.Clone()
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				w.WriteHeader(502)
				return
			}
			defer res.Body.Close()
			for k, v := range res.Header {
				w.Header()[k] = v
			}
			w.WriteHeader(res.StatusCode)
			buf := make([]byte, 1<<16)
			for {
				n, err := res.Body.Read(buf)
				w.Write(buf[:n])
				if err != nil {
					return
				}
			}
		}
		w.WriteHeader(404)
	}))
	t.Cleanup(srv.Close)
	return srv, back
}

func TestAgent_StudioGatewayIsBackupOrFirstAsPicked(t *testing.T) {
	m := fakes.NewModel()
	defer m.Close()
	own := fakes.NewMCP()
	defer own.Close()
	gw, _ := fakeGateway(t, "radio", "wiki")

	// backup: own radio answers, so it is used; wiki only exists on Studio.
	cfg := testConfig(t, m.URL)
	t.Setenv("STUDIO_TOKEN", "studio-secret")
	cfg.Studio.URL, cfg.Studio.MCP = gw.URL, "backup"
	cfg.MCP["radio"] = config.MCPServer{URL: own.URL}
	a, _ := newAgent(t, cfg, Hooks{})
	if a.MCP["radio"] == nil || a.MCP["wiki"] == nil || a.MCPFrom["radio"] != "" || a.MCPFrom["wiki"] != "Studio" {
		t.Fatalf("backup: %v %v", a.MCP, a.MCPFrom)
	}

	// backup: own radio is down, so Studio's takes over and the user is told.
	cfg2 := testConfig(t, m.URL)
	t.Setenv("STUDIO_TOKEN", "studio-secret")
	cfg2.Studio.URL, cfg2.Studio.MCP = gw.URL, "backup"
	cfg2.MCP["radio"] = config.MCPServer{URL: "http://127.0.0.1:1/mcp"}
	var notes []string
	b, _ := newAgent(t, cfg2, Hooks{Note: func(s string) { notes = append(notes, s) }})
	if b.MCP["radio"] == nil || b.MCPFrom["radio"] != "Studio" || !strings.Contains(strings.Join(notes, "\n"), "using the backup from Studio") {
		t.Fatalf("failover: %v %q", b.MCPFrom, notes)
	}

	// first: Studio's radio wins; own-only servers still connect.
	cfg3 := testConfig(t, m.URL)
	t.Setenv("STUDIO_TOKEN", "studio-secret")
	cfg3.Studio.URL, cfg3.Studio.MCP = gw.URL, "first"
	cfg3.MCP["radio"] = config.MCPServer{URL: own.URL}
	cfg3.MCP["mine"] = config.MCPServer{URL: own.URL}
	c, _ := newAgent(t, cfg3, Hooks{})
	if c.MCPFrom["radio"] != "Studio" || c.MCP["mine"] == nil || c.MCPFrom["mine"] != "this machine" {
		t.Fatalf("first: %v", c.MCPFrom)
	}

	// Studio down: own servers work as if nothing was set.
	gw.Close()
	cfg4 := testConfig(t, m.URL)
	t.Setenv("STUDIO_TOKEN", "studio-secret")
	cfg4.Studio.URL, cfg4.Studio.MCP = gw.URL, "first"
	cfg4.MCP["radio"] = config.MCPServer{URL: own.URL}
	d, _ := newAgent(t, cfg4, Hooks{})
	if d.MCP["radio"] == nil {
		t.Fatal("with Studio down the own server must still be used")
	}
	if sp := d.systemPrompt(); !strings.Contains(sp, "not reachable right now") || !strings.Contains(sp, "Hermes Studio's MCP servers") || !strings.Contains(sp, "Do not look for another way in") {
		t.Fatal("the model must be told that Studio's servers are down, and not to hunt for another way")
	}
	cfg4.MCP["gone"] = config.MCPServer{Command: "/nonexistent/mcp-server"}
	d2, _ := newAgent(t, cfg4, Hooks{})
	if down := d2.mcpDown(); len(down) != 2 || down[0] != "Hermes Studio's MCP servers" || down[1] != "gone" {
		t.Fatalf("down list: %v", down)
	}

	// Off (the default): Studio is never asked.
	cfg5 := testConfig(t, m.URL)
	cfg5.MCP["radio"] = config.MCPServer{URL: own.URL}
	e, _ := newAgent(t, cfg5, Hooks{})
	if len(e.MCP) != 1 {
		t.Fatalf("off: %v", e.MCP)
	}
}

func TestAgent_TurnLimitEndsWithWhereItGotTo(t *testing.T) {
	m := fakes.NewModel(
		fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"echo one"}`}}},
		fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"echo two"}`}}},
		fakes.Reply{Text: "I ran two commands; the report is not written yet."},
	)
	defer m.Close()
	cfg := testConfig(t, m.URL)
	cfg.Mode, cfg.MaxTurns = ModeFull, 2
	a, _ := newAgent(t, cfg, Hooks{})
	answer, err := a.Run(context.Background(), say("count things"))
	if err == nil || !strings.Contains(err.Error(), "stopped after 2 model turns") {
		t.Fatalf("the limit must still be an error: %v", err)
	}
	if !strings.Contains(answer, "not written yet") {
		t.Fatalf("the run must end with the model's last words: %q", answer)
	}
}
