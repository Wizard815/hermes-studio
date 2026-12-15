// Package acp lets an editor or Hermes Studio drive Studio-cli over the Agent
// Client Protocol: JSON-RPC, one message per line, on stdin and stdout.
package acp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/agent"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/tools"
)

// Server is one ACP connection.
type Server struct {
	Cfg     *config.Config
	Version string
	// NewAgent builds an agent for a session (main supplies it; tests swap it).
	NewAgent func(ctx context.Context, cwd string, hooks agent.Hooks) (*agent.Agent, error)

	in  *bufio.Reader
	out io.Writer
	wmu sync.Mutex

	mu       sync.Mutex
	seq      int
	waiting  map[string]chan json.RawMessage
	sessions map[string]*session
}

type session struct {
	a      *agent.Agent
	cancel context.CancelFunc
	busy   bool
	shown  map[string]bool // tool calls already announced
}

type message struct {
	ID     json.RawMessage `json:"id,omitempty"`
	Method string          `json:"method,omitempty"`
	Params json.RawMessage `json:"params,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

func (s *Server) send(v map[string]any) {
	v["jsonrpc"] = "2.0"
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	s.out.Write(append(b, '\n'))
}

func (s *Server) reply(id json.RawMessage, result any) {
	if result == nil {
		result = map[string]any{}
	}
	s.send(map[string]any{"id": id, "result": result})
}

func (s *Server) fail(id json.RawMessage, code int, msg string) {
	s.send(map[string]any{"id": id, "error": map[string]any{"code": code, "message": msg}})
}

func (s *Server) update(sessionID string, update map[string]any) {
	s.send(map[string]any{"method": "session/update", "params": map[string]any{"sessionId": sessionID, "update": update}})
}

// request asks the client something and waits for its answer.
func (s *Server) request(ctx context.Context, method string, params any) (json.RawMessage, error) {
	s.mu.Lock()
	s.seq++
	id := fmt.Sprintf("s%d", s.seq)
	ch := make(chan json.RawMessage, 1)
	s.waiting[id] = ch
	s.mu.Unlock()
	s.send(map[string]any{"id": id, "method": method, "params": params})
	select {
	case raw := <-ch:
		return raw, nil
	case <-ctx.Done():
		s.mu.Lock()
		delete(s.waiting, id)
		s.mu.Unlock()
		return nil, ctx.Err()
	}
}

// Serve runs until stdin closes.
func (s *Server) Serve(in io.Reader, out io.Writer) error {
	s.in, s.out = bufio.NewReaderSize(in, 1<<20), out
	s.waiting, s.sessions = map[string]chan json.RawMessage{}, map[string]*session{}
	defer func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		for _, se := range s.sessions {
			if se.cancel != nil {
				se.cancel()
			}
			se.a.Close()
		}
	}()
	var wg sync.WaitGroup
	defer wg.Wait()
	for {
		line, err := s.in.ReadBytes('\n')
		if t := strings.TrimSpace(string(line)); t != "" {
			var m message
			if json.Unmarshal([]byte(t), &m) != nil {
				s.send(map[string]any{"id": nil, "error": map[string]any{"code": -32700, "message": "that line is not JSON"}})
			} else if m.Method == "" {
				// An answer to one of our requests.
				s.mu.Lock()
				ch := s.waiting[strings.Trim(string(m.ID), `"`)]
				delete(s.waiting, strings.Trim(string(m.ID), `"`))
				s.mu.Unlock()
				if ch != nil {
					ch <- m.Result
				}
			} else if m.Method == "session/prompt" {
				wg.Add(1)
				go func() { defer wg.Done(); s.prompt(m) }()
			} else {
				s.handle(m)
			}
		}
		if err != nil {
			return nil
		}
	}
}

type mcpParam struct {
	Name    string `json:"name"`
	Type    string `json:"type"`
	URL     string `json:"url"`
	Command string `json:"command"`
	Args    []string
	Headers []struct{ Name, Value string } `json:"headers"`
	Env     []struct{ Name, Value string } `json:"env"`
}

func (s *Server) handle(m message) {
	switch m.Method {
	case "initialize":
		s.reply(m.ID, map[string]any{
			"protocolVersion": 1,
			"agentCapabilities": map[string]any{
				"loadSession":        true,
				"promptCapabilities": map[string]any{"image": true, "audio": false, "embeddedContext": true},
				"mcpCapabilities":    map[string]any{"http": true, "sse": false},
			},
			"agentInfo":   map[string]any{"name": "studio-cli", "title": "Studio-cli", "version": s.Version},
			"authMethods": []any{},
		})
	case "authenticate":
		s.reply(m.ID, nil)
	case "session/new", "session/load":
		var p struct {
			SessionID  string     `json:"sessionId"`
			Cwd        string     `json:"cwd"`
			MCPServers []mcpParam `json:"mcpServers"`
		}
		_ = json.Unmarshal(m.Params, &p)
		if p.Cwd == "" {
			p.Cwd = "."
		}
		se := &session{shown: map[string]bool{}}
		a, err := s.NewAgent(context.Background(), p.Cwd, agent.Hooks{})
		if err != nil {
			s.fail(m.ID, -32603, err.Error())
			return
		}
		se.a = a
		if m.Method == "session/load" {
			if err := a.Resume(p.SessionID); err != nil {
				a.Close()
				s.fail(m.ID, -32602, err.Error())
				return
			}
		}
		// The client's own MCP servers (Studio passes its tools this way).
		extra := map[string]config.MCPServer{}
		for _, ms := range p.MCPServers {
			if ms.Type == "sse" || ms.Name == "" {
				continue
			}
			c := config.MCPServer{Raw: true, URL: ms.URL, Command: ms.Command, Args: ms.Args, Headers: map[string]string{}, Env: map[string]string{}}
			for _, h := range ms.Headers {
				c.Headers[h.Name] = h.Value
			}
			for _, e := range ms.Env {
				c.Env[e.Name] = e.Value
			}
			extra[ms.Name] = c
		}
		if len(extra) > 0 {
			a.ConnectMCP(context.Background(), extra)
			a.Rebuild()
		}
		id := a.Meta.ID
		a.Hooks = s.hooks(id, se)
		s.mu.Lock()
		s.sessions[id] = se
		s.mu.Unlock()
		if m.Method == "session/load" {
			s.reply(m.ID, nil)
		} else {
			s.reply(m.ID, map[string]any{"sessionId": id})
		}
	case "session/set_model":
		var p struct {
			SessionID string `json:"sessionId"`
			ModelID   string `json:"modelId"`
		}
		_ = json.Unmarshal(m.Params, &p)
		se := s.session(p.SessionID)
		if se == nil || p.ModelID == "" {
			s.fail(m.ID, -32602, "unknown session or empty model")
			return
		}
		se.a.Model = p.ModelID
		se.a.Rebuild()
		s.reply(m.ID, nil)
	case "session/set_mode":
		var p struct {
			SessionID string `json:"sessionId"`
			ModeID    string `json:"modeId"`
		}
		_ = json.Unmarshal(m.Params, &p)
		se := s.session(p.SessionID)
		if se == nil || !agent.ValidMode(p.ModeID) {
			s.fail(m.ID, -32602, "unknown session or mode (ask, edits, lite, full, plan)")
			return
		}
		se.a.Policy.SetMode(p.ModeID)
		se.a.Rebuild()
		s.reply(m.ID, nil)
	case "session/cancel":
		var p struct {
			SessionID string `json:"sessionId"`
		}
		_ = json.Unmarshal(m.Params, &p)
		s.mu.Lock()
		if se := s.sessions[p.SessionID]; se != nil && se.cancel != nil {
			se.cancel()
		}
		s.mu.Unlock()
	default:
		if len(m.ID) > 0 {
			s.fail(m.ID, -32601, "Studio-cli doesn't know "+m.Method)
		}
	}
}

func (s *Server) session(id string) *session {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sessions[id]
}

func acpKind(kind string) string {
	switch kind {
	case tools.KindRead:
		return "read"
	case tools.KindEdit:
		return "edit"
	case tools.KindExec:
		return "execute"
	case tools.KindNet:
		return "fetch"
	}
	return "other"
}

func title(name, summary string) string {
	first, _, _ := strings.Cut(strings.TrimSpace(summary), "\n")
	if len(first) > 120 {
		first = first[:120] + "…"
	}
	if first == "" {
		return name
	}
	return name + ": " + first
}

func (s *Server) hooks(id string, se *session) agent.Hooks {
	text := func(kind string) func(string) {
		return func(t string) {
			s.update(id, map[string]any{"sessionUpdate": kind, "content": map[string]any{"type": "text", "text": t}})
		}
	}
	announce := func(callID, name, kind, summary string, args json.RawMessage, status string) {
		var raw any
		_ = json.Unmarshal(args, &raw)
		event := "tool_call"
		if se.shown[callID] {
			event = "tool_call_update"
		}
		se.shown[callID] = true
		s.update(id, map[string]any{"sessionUpdate": event, "toolCallId": callID, "title": title(name, summary), "kind": acpKind(kind), "status": status, "rawInput": raw,
			"_meta": map[string]any{"tool": name}})
	}
	return agent.Hooks{
		Text:      text("agent_message_chunk"),
		Reasoning: text("agent_thought_chunk"),
		Note:      func(n string) { text("agent_thought_chunk")(n + "\n") },
		ToolStart: func(callID, name, kind, summary string, args json.RawMessage) {
			announce(callID, name, kind, summary, args, "in_progress")
		},
		ToolEnd: func(callID, name string, res tools.Result, took time.Duration) {
			status := "completed"
			if res.IsError {
				status = "failed"
			}
			s.update(id, map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": callID, "status": status,
				"content":   []any{map[string]any{"type": "content", "content": map[string]any{"type": "text", "text": res.Text}}},
				"rawOutput": res.Text})
		},
		Todos: func(list []tools.Todo) {
			entries := make([]any, 0, len(list))
			for _, t := range list {
				st := map[string]string{"done": "completed", "doing": "in_progress"}[t.Status]
				if st == "" {
					st = "pending"
				}
				entries = append(entries, map[string]any{"content": t.Text, "priority": "medium", "status": st})
			}
			s.update(id, map[string]any{"sessionUpdate": "plan", "entries": entries})
		},
		Ask: func(ctx context.Context, q agent.Question) agent.Answer {
			announce(q.ID, q.Tool, q.Kind, q.Summary, q.Args, "pending")
			var raw any
			_ = json.Unmarshal(q.Args, &raw)
			options := []any{map[string]any{"optionId": "once", "name": "Allow", "kind": "allow_once"}}
			if q.Rule != "" {
				options = append(options, map[string]any{"optionId": "always", "name": "Always allow " + q.Rule, "kind": "allow_always"})
			}
			options = append(options, map[string]any{"optionId": "no", "name": "Reject", "kind": "reject_once"})
			res, err := s.request(ctx, "session/request_permission", map[string]any{
				"sessionId": id,
				"toolCall":  map[string]any{"toolCallId": q.ID, "title": title(q.Tool, q.Summary), "kind": acpKind(q.Kind), "status": "pending", "rawInput": raw},
				"options":   options,
				// Why Studio-cli asks ("this command can wreck the machine"), for the client's card.
				"_meta": map[string]any{"tool": q.Tool, "reason": q.Reason, "summary": q.Summary},
			})
			if err != nil {
				return agent.Answer{}
			}
			var out struct {
				Outcome struct {
					Outcome  string `json:"outcome"`
					OptionID string `json:"optionId"`
				} `json:"outcome"`
			}
			_ = json.Unmarshal(res, &out)
			if out.Outcome.Outcome != "selected" {
				return agent.Answer{}
			}
			return agent.Answer{Allow: out.Outcome.OptionID == "once" || out.Outcome.OptionID == "always", Always: out.Outcome.OptionID == "always"}
		},
	}
}

func (s *Server) prompt(m message) {
	var p struct {
		SessionID string `json:"sessionId"`
		Prompt    []struct {
			Type     string `json:"type"`
			Text     string `json:"text"`
			Data     string `json:"data"`
			MimeType string `json:"mimeType"`
			URI      string `json:"uri"`
			Name     string `json:"name"`
			Resource struct {
				URI  string `json:"uri"`
				Text string `json:"text"`
			} `json:"resource"`
		} `json:"prompt"`
	}
	_ = json.Unmarshal(m.Params, &p)
	s.mu.Lock()
	se := s.sessions[p.SessionID]
	if se == nil || se.busy {
		s.mu.Unlock()
		if se == nil {
			s.fail(m.ID, -32602, "unknown session")
		} else {
			s.fail(m.ID, -32600, "this session is still answering the last message")
		}
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	se.busy, se.cancel = true, cancel
	s.mu.Unlock()
	// Free the session before the answer goes out: the client may send the
	// next message the moment it reads it.
	free := func() {
		cancel()
		s.mu.Lock()
		se.busy, se.cancel = false, nil
		s.mu.Unlock()
	}

	var text strings.Builder
	var images []string
	for _, b := range p.Prompt {
		switch b.Type {
		case "text":
			text.WriteString(b.Text)
		case "image":
			images = append(images, "data:"+b.MimeType+";base64,"+b.Data)
		case "resource_link":
			fmt.Fprintf(&text, "\n[Attached: %s %s]", b.Name, strings.TrimPrefix(b.URI, "file://"))
		case "resource":
			fmt.Fprintf(&text, "\n[Attached %s]\n%s\n", strings.TrimPrefix(b.Resource.URI, "file://"), b.Resource.Text)
		}
	}
	msg, err := agent.UserMessage(text.String(), images)
	if err != nil {
		free()
		s.fail(m.ID, -32602, err.Error())
		return
	}
	before := se.a.Total
	_, err = se.a.Run(ctx, msg)
	free()
	// What this message cost, for clients that show it (Studio's chat).
	spent := map[string]any{"usage": map[string]any{
		"inputTokens":  se.a.Total.Prompt - before.Prompt,
		"outputTokens": se.a.Total.Completion - before.Completion,
		"costUsd":      se.a.Total.Cost - before.Cost,
	}}
	switch {
	case errors.Is(err, context.Canceled):
		s.reply(m.ID, map[string]any{"stopReason": "cancelled", "_meta": spent})
	case err != nil && strings.Contains(err.Error(), "model turns"):
		s.update(p.SessionID, map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": "\n" + err.Error()}})
		s.reply(m.ID, map[string]any{"stopReason": "max_turn_requests", "_meta": spent})
	case err != nil:
		s.fail(m.ID, -32603, err.Error())
	default:
		s.reply(m.ID, map[string]any{"stopReason": "end_turn", "_meta": spent})
	}
}
