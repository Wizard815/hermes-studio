// Package mcp is a small MCP client: streamable HTTP and local commands
// (stdio). It lists tools and calls them; nothing else.
package mcp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
)

// Tool is one tool a server offers.
type Tool struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"inputSchema"`
}

// Result is a tool's answer: text, and pictures as data URLs.
type Result struct {
	Text    string
	Images  []string
	IsError bool
}

// Spec says how to reach a server. Header and env values are already filled in.
type Spec struct {
	Name    string
	URL     string
	Headers map[string]string
	Command string
	Args    []string
	Env     map[string]string
}

// Client is one connected server.
type Client struct {
	Spec  Spec
	Tools []Tool
	// Instructions is what the server said about itself when it started (initialize's instructions).
	Instructions string

	mu      sync.Mutex
	id      int
	session string
	http    *http.Client
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	out     *bufio.Reader
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcReply struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Result json.RawMessage `json:"result"`
	Error  *rpcError       `json:"error"`
}

// Connect starts the server (or opens the address) and lists its tools.
func Connect(ctx context.Context, spec Spec) (*Client, error) {
	c := &Client{Spec: spec, http: &http.Client{Timeout: 10 * time.Minute}}
	if spec.URL == "" {
		if spec.Command == "" {
			return nil, fmt.Errorf("MCP server %q has no url and no command", spec.Name)
		}
		cmd := exec.Command(spec.Command, spec.Args...)
		cmd.Env = os.Environ()
		for k, v := range spec.Env {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
		in, err := cmd.StdinPipe()
		if err != nil {
			return nil, err
		}
		out, err := cmd.StdoutPipe()
		if err != nil {
			return nil, err
		}
		if err := cmd.Start(); err != nil {
			return nil, fmt.Errorf("MCP server %q didn't start (%v). Check that %s is installed", spec.Name, err, spec.Command)
		}
		c.cmd, c.stdin, c.out = cmd, in, bufio.NewReaderSize(out, 1<<20)
	}
	ictx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	init, err := c.call(ictx, "initialize", map[string]any{
		"protocolVersion": "2025-03-26",
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]any{"name": "studio-cli", "version": "1"},
	})
	if err != nil {
		c.Close()
		return nil, err
	}
	var hello struct {
		Instructions string `json:"instructions"`
	}
	if json.Unmarshal(init, &hello) == nil {
		c.Instructions = hello.Instructions
	}
	_ = c.notify(ictx, "notifications/initialized")
	raw, err := c.call(ictx, "tools/list", map[string]any{})
	if err != nil {
		c.Close()
		return nil, err
	}
	var list struct {
		Tools []Tool `json:"tools"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		c.Close()
		return nil, fmt.Errorf("MCP server %q sent a tool list this program can't read", spec.Name)
	}
	c.Tools = list.Tools
	return c, nil
}

// Close stops a local server.
func (c *Client) Close() {
	if c.cmd != nil {
		c.stdin.Close()
		done := make(chan struct{})
		go func() { c.cmd.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			c.cmd.Process.Kill()
		}
	}
}

// Call runs one tool.
func (c *Client) Call(ctx context.Context, tool string, args json.RawMessage) (Result, error) {
	if len(args) == 0 {
		args = json.RawMessage("{}")
	}
	for _, t := range c.Tools {
		if t.Name == tool {
			args = FitArgs(t.InputSchema, args)
		}
	}
	raw, err := c.call(ctx, "tools/call", map[string]any{"name": tool, "arguments": args})
	if err != nil {
		return Result{}, err
	}
	var out struct {
		Content []struct {
			Type     string `json:"type"`
			Text     string `json:"text"`
			Data     string `json:"data"`
			MimeType string `json:"mimeType"`
		} `json:"content"`
		Structured json.RawMessage `json:"structuredContent"`
		IsError    bool            `json:"isError"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return Result{Text: string(raw)}, nil
	}
	res := Result{IsError: out.IsError}
	var parts []string
	for _, p := range out.Content {
		switch p.Type {
		case "text":
			parts = append(parts, p.Text)
		case "image":
			res.Images = append(res.Images, "data:"+p.MimeType+";base64,"+p.Data)
		}
	}
	res.Text = strings.Join(parts, "\n")
	if res.Text == "" && len(out.Structured) > 0 {
		res.Text = string(out.Structured)
	}
	return res, nil
}

func (c *Client) notify(ctx context.Context, method string) error {
	msg, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": method})
	if c.cmd != nil {
		c.mu.Lock()
		defer c.mu.Unlock()
		_, err := c.stdin.Write(append(msg, '\n'))
		return err
	}
	res, err := c.post(ctx, msg)
	if err != nil {
		return err
	}
	res.Body.Close()
	return nil
}

func (c *Client) post(ctx context.Context, body []byte) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, "POST", c.Spec.URL, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	for k, v := range c.Spec.Headers {
		req.Header.Set(k, v)
	}
	if c.session != "" {
		req.Header.Set("Mcp-Session-Id", c.session)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("MCP server %q isn't answering at %s (%v)", c.Spec.Name, c.Spec.URL, err)
	}
	return res, nil
}

func (c *Client) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.id++
	id := c.id
	msg, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
	if err != nil {
		return nil, err
	}
	want := fmt.Sprint(id)
	if c.cmd != nil {
		if _, err := c.stdin.Write(append(msg, '\n')); err != nil {
			return nil, fmt.Errorf("MCP server %q stopped (%v)", c.Spec.Name, err)
		}
		type got struct {
			raw json.RawMessage
			err error
		}
		ch := make(chan got, 1)
		go func() {
			for {
				line, err := c.out.ReadBytes('\n')
				if len(bytes.TrimSpace(line)) > 0 {
					if r, ok := c.match(line, want); ok {
						ch <- got{r.Result, rpcErr(c.Spec.Name, r.Error)}
						return
					}
				}
				if err != nil {
					ch <- got{nil, fmt.Errorf("MCP server %q stopped before answering", c.Spec.Name)}
					return
				}
			}
		}()
		select {
		case g := <-ch:
			return g.raw, g.err
		case <-ctx.Done():
			// The reader keeps going; kill the server so the next call fails cleanly.
			c.cmd.Process.Kill()
			return nil, ctx.Err()
		}
	}
	res, err := c.post(ctx, msg)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if s := res.Header.Get("Mcp-Session-Id"); s != "" {
		c.session = s
	}
	if res.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		if res.StatusCode == 401 || res.StatusCode == 403 {
			return nil, fmt.Errorf("MCP server %q refused the key (%d). Check its key", c.Spec.Name, res.StatusCode)
		}
		return nil, fmt.Errorf("MCP server %q answered %d: %s", c.Spec.Name, res.StatusCode, strings.TrimSpace(string(b)))
	}
	if strings.Contains(res.Header.Get("Content-Type"), "event-stream") {
		sc := bufio.NewScanner(res.Body)
		sc.Buffer(make([]byte, 0, 64*1024), 64<<20)
		for sc.Scan() {
			data, ok := strings.CutPrefix(sc.Text(), "data:")
			if !ok {
				continue
			}
			if r, ok := c.match([]byte(strings.TrimSpace(data)), want); ok {
				return r.Result, rpcErr(c.Spec.Name, r.Error)
			}
		}
		return nil, fmt.Errorf("MCP server %q closed the stream before answering", c.Spec.Name)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, 64<<20))
	if err != nil {
		return nil, err
	}
	r, ok := c.match(b, want)
	if !ok {
		return nil, fmt.Errorf("MCP server %q sent an answer this program can't read", c.Spec.Name)
	}
	return r.Result, rpcErr(c.Spec.Name, r.Error)
}

// match reads one JSON-RPC message and says whether it answers request id.
func (c *Client) match(line []byte, id string) (rpcReply, bool) {
	var r rpcReply
	if json.Unmarshal(line, &r) != nil || r.Method != "" {
		return r, false
	}
	return r, strings.Trim(string(r.ID), `"`) == id
}

func rpcErr(name string, e *rpcError) error {
	if e == nil {
		return nil
	}
	return fmt.Errorf("MCP server %q: %s", name, e.Message)
}

// FitArgs mends the slips small models make in a tool call's top-level
// arguments, going by the tool's own schema: "true"/"false" for a boolean,
// "4" for a number, and an object or list sent as a JSON string. Anything else
// is sent as the model wrote it, and the server still checks it.
func FitArgs(schema, args json.RawMessage) json.RawMessage {
	var sc struct {
		Properties map[string]struct {
			Type any `json:"type"`
		} `json:"properties"`
	}
	var in map[string]json.RawMessage
	if json.Unmarshal(schema, &sc) != nil || len(sc.Properties) == 0 || json.Unmarshal(args, &in) != nil {
		return args
	}
	changed := false
	for k, v := range in {
		p, ok := sc.Properties[k]
		if !ok {
			continue
		}
		kind, _ := p.Type.(string)
		var str string
		if json.Unmarshal(v, &str) != nil {
			continue // only strings are mended
		}
		t := strings.TrimSpace(str)
		var fixed json.RawMessage
		switch kind {
		case "boolean":
			switch strings.ToLower(t) {
			case "true", "yes", "on":
				fixed = json.RawMessage("true")
			case "false", "no", "off":
				fixed = json.RawMessage("false")
			}
		case "integer", "number":
			var n json.Number
			if json.Unmarshal([]byte(t), &n) == nil {
				if _, err := n.Int64(); err == nil || kind == "number" {
					fixed = json.RawMessage(n.String())
				}
			}
		case "object", "array":
			var x any
			if json.Unmarshal([]byte(t), &x) == nil {
				_, isObj := x.(map[string]any)
				_, isList := x.([]any)
				if (kind == "object" && isObj) || (kind == "array" && isList) {
					fixed = json.RawMessage(t)
				}
			}
		}
		if fixed != nil {
			in[k], changed = fixed, true
		}
	}
	if !changed {
		return args
	}
	out, err := json.Marshal(in)
	if err != nil {
		return args
	}
	return out
}
