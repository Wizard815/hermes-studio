// Package fakes holds stand-ins for tests: a model server and an MCP server.
package fakes

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
)

// Call is one tool call a fake model reply asks for.
type Call struct {
	Name string
	Args string
}

// Reply is one scripted model answer.
type Reply struct {
	Text      string
	Reasoning string
	Calls     []Call
	Status    int // non-zero: answer with this HTTP status instead
}

// Model is a fake OpenAI-compatible server that plays replies in order.
type Model struct {
	*httptest.Server
	mu       sync.Mutex
	Replies  []Reply
	Requests []map[string]any
	// Pick, when set, chooses the reply from the request instead of the script.
	Pick func(req map[string]any) *Reply
}

// NewModel starts the fake.
func NewModel(replies ...Reply) *Model {
	m := &Model{Replies: replies}
	m.Server = httptest.NewServer(http.HandlerFunc(m.serve))
	return m
}

// Seen returns the requests so far.
func (m *Model) Seen() []map[string]any {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]map[string]any{}, m.Requests...)
}

func (m *Model) serve(w http.ResponseWriter, r *http.Request) {
	if strings.HasSuffix(r.URL.Path, "/models") {
		fmt.Fprint(w, `{"data":[{"id":"big"},{"id":"eyes"}]}`)
		return
	}
	raw, _ := io.ReadAll(r.Body)
	var req map[string]any
	_ = json.Unmarshal(raw, &req)
	m.mu.Lock()
	m.Requests = append(m.Requests, req)
	var rep Reply
	if m.Pick != nil {
		if p := m.Pick(req); p != nil {
			rep = *p
		}
	} else if len(m.Replies) > 0 {
		rep = m.Replies[0]
		m.Replies = m.Replies[1:]
	} else {
		rep = Reply{Text: "(the script ran out)"}
	}
	n := len(m.Requests)
	m.mu.Unlock()
	if rep.Status != 0 {
		w.WriteHeader(rep.Status)
		fmt.Fprint(w, `{"error":{"message":"fake failure"}}`)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	send := func(delta map[string]any) {
		b, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": delta}}})
		fmt.Fprintf(w, "data: %s\n\n", b)
	}
	if rep.Reasoning != "" {
		send(map[string]any{"reasoning_content": rep.Reasoning})
	}
	// Text in two pieces, to exercise joining.
	if t := rep.Text; t != "" {
		send(map[string]any{"content": t[:len(t)/2]})
		send(map[string]any{"content": t[len(t)/2:]})
	}
	for i, c := range rep.Calls {
		send(map[string]any{"tool_calls": []any{map[string]any{"index": i, "id": fmt.Sprintf("call_%d_%d", n, i), "function": map[string]any{"name": c.Name, "arguments": c.Args[:len(c.Args)/2]}}}})
		send(map[string]any{"tool_calls": []any{map[string]any{"index": i, "function": map[string]any{"arguments": c.Args[len(c.Args)/2:]}}}})
	}
	fmt.Fprintf(w, "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":%d,\"completion_tokens\":5}}\n\ndata: [DONE]\n\n", 100*n)
}

// MCP is a fake streamable-HTTP MCP server with two tools.
type MCP struct {
	*httptest.Server
	mu    sync.Mutex
	Calls []string
	Key   string // when set, requests need this Bearer key
	SSE   bool   // answer as an event stream
	Tools int    // how many extra filler tools to list
}

// NewMCP starts the fake.
func NewMCP() *MCP {
	m := &MCP{}
	m.Server = httptest.NewServer(http.HandlerFunc(m.serve))
	return m
}

// Seen returns the tool calls so far, as "name args".
func (m *MCP) Seen() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]string{}, m.Calls...)
}

func (m *MCP) serve(w http.ResponseWriter, r *http.Request) {
	if m.Key != "" && r.Header.Get("Authorization") != "Bearer "+m.Key {
		w.WriteHeader(401)
		return
	}
	var req struct {
		ID     any    `json:"id"`
		Method string `json:"method"`
		Params struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		} `json:"params"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	if req.ID == nil {
		w.WriteHeader(202)
		return
	}
	var result any
	switch req.Method {
	case "initialize":
		w.Header().Set("Mcp-Session-Id", "s1")
		result = map[string]any{"protocolVersion": "2025-03-26", "capabilities": map[string]any{}, "serverInfo": map[string]any{"name": "fake"}, "instructions": "A fake radio: post news, read rooms."}
	case "tools/list":
		list := []any{
			map[string]any{"name": "post", "description": "Post news into a room.", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{"room": map[string]any{"type": "string"}, "text": map[string]any{"type": "string"}}}},
			map[string]any{"name": "read", "description": "Read a room.", "inputSchema": map[string]any{"type": "object"}},
		}
		for i := 0; i < m.Tools; i++ {
			list = append(list, map[string]any{"name": fmt.Sprintf("filler_%d", i), "description": "Filler.", "inputSchema": map[string]any{"type": "object"}})
		}
		result = map[string]any{"tools": list}
	case "tools/call":
		m.mu.Lock()
		m.Calls = append(m.Calls, req.Params.Name+" "+string(req.Params.Arguments))
		m.mu.Unlock()
		result = map[string]any{"content": []any{map[string]any{"type": "text", "text": "done: " + req.Params.Name}}}
	}
	b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": result})
	if m.SSE {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "event: message\ndata: %s\n\n", b)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(b)
}
