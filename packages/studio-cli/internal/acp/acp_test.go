package acp

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/agent"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/fakes"
)

type client struct {
	t   *testing.T
	in  io.Writer
	out *bufio.Reader
}

func (c *client) send(v map[string]any) {
	v["jsonrpc"] = "2.0"
	b, _ := json.Marshal(v)
	c.in.Write(append(b, '\n'))
}

func (c *client) next() map[string]any {
	c.t.Helper()
	type got struct {
		line []byte
		err  error
	}
	ch := make(chan got, 1)
	go func() { l, err := c.out.ReadBytes('\n'); ch <- got{l, err} }()
	select {
	case g := <-ch:
		if g.err != nil {
			c.t.Fatalf("read: %v", g.err)
		}
		var m map[string]any
		if err := json.Unmarshal(g.line, &m); err != nil {
			c.t.Fatalf("not JSON: %s", g.line)
		}
		return m
	case <-time.After(10 * time.Second):
		c.t.Fatal("no message from the agent")
		return nil
	}
}

func start(t *testing.T, modelURL, mode string) (*client, string) {
	t.Helper()
	t.Setenv("STUDIO_CLI_HOME", t.TempDir())
	for _, k := range []string{"ARGOS_URL", "STUDIO_RADIO_URL", "STUDIO_WORKSHOP_URL", "HERMES_WEB_UI_URL", "STUDIO_CLI_MODE"} {
		t.Setenv(k, "")
	}
	t.Setenv("STUDIO_CLI_BASE_URL", modelURL+"/v1")
	t.Setenv("STUDIO_CLI_MODEL", "big")
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	cfg.Mode = mode
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	srv := &Server{Cfg: cfg, Version: "test", NewAgent: func(ctx context.Context, cwd string, hooks agent.Hooks) (*agent.Agent, error) {
		return agent.New(ctx, agent.Options{Cfg: cfg, Cwd: cwd, Hooks: hooks})
	}}
	done := make(chan struct{})
	go func() { srv.Serve(inR, outW); close(done) }()
	t.Cleanup(func() { inW.Close(); <-done })
	return &client{t: t, in: inW, out: bufio.NewReaderSize(outR, 1<<20)}, t.TempDir()
}

func TestACP_PromptStreamsUpdatesAndAsksBeforeChanging(t *testing.T) {
	m := fakes.NewModel(
		fakes.Reply{Text: "On it.", Reasoning: "plan", Calls: []fakes.Call{{Name: "bash", Args: `{"command":"touch made"}`}}},
		fakes.Reply{Text: "Made it."},
	)
	defer m.Close()
	c, dir := start(t, m.URL, agent.ModeAsk)
	c.send(map[string]any{"id": 1, "method": "initialize", "params": map[string]any{"protocolVersion": 1}})
	init := c.next()["result"].(map[string]any)
	caps := init["agentCapabilities"].(map[string]any)
	if init["protocolVersion"] != float64(1) || caps["loadSession"] != true || caps["promptCapabilities"].(map[string]any)["image"] != true {
		t.Fatalf("initialize: %v", init)
	}
	c.send(map[string]any{"id": 2, "method": "session/new", "params": map[string]any{"cwd": dir, "mcpServers": []any{}}})
	sid := c.next()["result"].(map[string]any)["sessionId"].(string)
	if sid == "" {
		t.Fatal("no session id")
	}
	c.send(map[string]any{"id": 3, "method": "session/set_model", "params": map[string]any{"sessionId": sid, "modelId": "big"}})
	if c.next()["error"] != nil {
		t.Fatal("set_model failed")
	}
	c.send(map[string]any{"id": 4, "method": "session/prompt", "params": map[string]any{"sessionId": sid, "prompt": []any{map[string]any{"type": "text", "text": "make the file"}}}})

	var kinds []string
	var text string
	for {
		msg := c.next()
		if msg["method"] == "session/request_permission" {
			p := msg["params"].(map[string]any)
			call := p["toolCall"].(map[string]any)
			if call["kind"] != "execute" || call["rawInput"].(map[string]any)["command"] != "touch made" {
				t.Fatalf("permission request: %v", p)
			}
			if _, err := os.Stat(filepath.Join(dir, "made")); err == nil {
				t.Fatal("the command ran before the answer")
			}
			var opts []string
			for _, o := range p["options"].([]any) {
				opts = append(opts, o.(map[string]any)["kind"].(string))
			}
			if strings.Join(opts, ",") != "allow_once,allow_always,reject_once" {
				t.Fatalf("options: %v", opts)
			}
			kinds = append(kinds, "ASK")
			c.send(map[string]any{"id": msg["id"], "result": map[string]any{"outcome": map[string]any{"outcome": "selected", "optionId": "once"}}})
			continue
		}
		if msg["method"] == "session/update" {
			u := msg["params"].(map[string]any)["update"].(map[string]any)
			kind := u["sessionUpdate"].(string)
			if kind == "agent_message_chunk" {
				text += u["content"].(map[string]any)["text"].(string)
			}
			if kind == "tool_call" || kind == "tool_call_update" {
				kind += ":" + u["status"].(string)
			}
			if len(kinds) == 0 || kinds[len(kinds)-1] != kind {
				kinds = append(kinds, kind)
			}
			continue
		}
		if msg["id"] == float64(4) {
			if msg["result"].(map[string]any)["stopReason"] != "end_turn" {
				t.Fatalf("result: %v", msg)
			}
			use, _ := msg["result"].(map[string]any)["_meta"].(map[string]any)["usage"].(map[string]any)
			if use["inputTokens"].(float64) <= 0 || use["outputTokens"].(float64) <= 0 {
				t.Fatalf("the answer doesn't say what the message cost: %v", msg)
			}
			break
		}
	}
	want := "agent_thought_chunk,agent_message_chunk,tool_call:pending,ASK,tool_call_update:in_progress,tool_call_update:completed,agent_message_chunk"
	if strings.Join(kinds, ",") != want {
		t.Fatalf("events:\n got %s\nwant %s", strings.Join(kinds, ","), want)
	}
	if text != "On it.Made it." {
		t.Fatalf("text %q", text)
	}
	if _, err := os.Stat(filepath.Join(dir, "made")); err != nil {
		t.Fatal("the allowed command did not run")
	}

	// The same chat can be loaded again by its id.
	c.send(map[string]any{"id": 5, "method": "session/load", "params": map[string]any{"sessionId": sid, "cwd": dir}})
	if msg := c.next(); msg["error"] != nil {
		t.Fatalf("load: %v", msg)
	}
	c.send(map[string]any{"id": 6, "method": "nope/nope"})
	if msg := c.next(); msg["error"] == nil {
		t.Fatalf("unknown method answered: %v", msg)
	}
}

func TestACP_RejectAndCancel(t *testing.T) {
	m := fakes.NewModel(
		fakes.Reply{Calls: []fakes.Call{{Name: "write_file", Args: `{"path":"x.txt","content":"x"}`}}},
		fakes.Reply{Text: "ok, not written"},
		fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"sleep 30"}`}}},
	)
	defer m.Close()
	c, dir := start(t, m.URL, agent.ModeAsk)
	c.send(map[string]any{"id": 1, "method": "session/new", "params": map[string]any{"cwd": dir}})
	sid := c.next()["result"].(map[string]any)["sessionId"].(string)
	c.send(map[string]any{"id": 2, "method": "session/prompt", "params": map[string]any{"sessionId": sid, "prompt": []any{map[string]any{"type": "text", "text": "write"}}}})
	failed := false
	for {
		msg := c.next()
		if msg["method"] == "session/request_permission" {
			c.send(map[string]any{"id": msg["id"], "result": map[string]any{"outcome": map[string]any{"outcome": "cancelled"}}})
		}
		if msg["method"] == "session/update" {
			u := msg["params"].(map[string]any)["update"].(map[string]any)
			failed = failed || u["status"] == "failed"
		}
		if msg["id"] == float64(2) {
			break
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "x.txt")); err == nil || !failed {
		t.Fatalf("rejected write: file exists=%v, failed update=%v", err == nil, failed)
	}
	// A running command is stopped by session/cancel.
	c.send(map[string]any{"id": 3, "method": "session/prompt", "params": map[string]any{"sessionId": sid, "prompt": []any{map[string]any{"type": "text", "text": "sleep"}}}})
	start := time.Now()
	for {
		msg := c.next()
		if msg["method"] == "session/request_permission" {
			c.send(map[string]any{"id": msg["id"], "result": map[string]any{"outcome": map[string]any{"outcome": "selected", "optionId": "once"}}})
			time.Sleep(300 * time.Millisecond)
			c.send(map[string]any{"method": "session/cancel", "params": map[string]any{"sessionId": sid}})
		}
		if msg["id"] == float64(3) {
			if r, _ := msg["result"].(map[string]any); r["stopReason"] != "cancelled" {
				t.Fatalf("result: %v", msg)
			}
			break
		}
	}
	if time.Since(start) > 10*time.Second {
		t.Fatal("cancel did not stop the command")
	}
}
