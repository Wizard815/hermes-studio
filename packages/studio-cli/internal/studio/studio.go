// Package studio is the link to a Hermes Studio on this or another machine,
// over Studio's own HTTP API: see your chats, read them, ask one, start one.
package studio

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"
)

// Client talks to one Studio.
type Client struct {
	URL   string // http://studio:8648
	Token string // a Studio login token
	Name  string // how this machine names itself to Studio's chats
	HTTP  *http.Client
}

var plain = regexp.MustCompile(`[^A-Za-z0-9 ._@-]`)

// New makes a client; the name defaults to studio-cli@<host>.
func New(url, token string) *Client {
	host, _ := os.Hostname()
	return &Client{URL: strings.TrimRight(url, "/"), Token: token, Name: plain.ReplaceAllString("studio-cli@"+host, "")}
}

func (c *Client) do(ctx context.Context, method, path string, body any, timeout time.Duration) (map[string]any, error) {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		rd = bytes.NewReader(b)
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, c.URL+path, rd)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.Token)
	hc := c.HTTP
	if hc == nil {
		hc = http.DefaultClient
	}
	res, err := hc.Do(req)
	if err != nil {
		return nil, fmt.Errorf("Studio isn't answering at %s (%v). Check the address and that its container is running", c.URL, err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	if res.StatusCode >= 300 {
		msg := strings.TrimSpace(string(raw))
		if e, ok := out["error"].(string); ok {
			msg = e
		}
		if len(msg) > 400 {
			msg = msg[:400] + "…"
		}
		if res.StatusCode == 401 {
			return nil, fmt.Errorf("Studio refused the token (401). Sign in again and update the token")
		}
		return nil, fmt.Errorf("Studio said %d: %s", res.StatusCode, msg)
	}
	if out == nil {
		return nil, fmt.Errorf("Studio at %s sent something that is not JSON. Is the address Studio's own (port 8648)?", c.URL)
	}
	return out, nil
}

func (c *Client) from() string { return "client:" + c.Name }

func str(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

// Chats lists your Studio chats, newest first.
func (c *Client) Chats(ctx context.Context, folder string, limit int) (string, error) {
	if limit <= 0 {
		limit = 30
	}
	out, err := c.do(ctx, "POST", "/api/studio/chats/messages/list", map[string]any{"from": c.from(), "folder": folder, "limit": limit}, 30*time.Second)
	if err != nil {
		return "", err
	}
	list, _ := out["chats"].([]any)
	if len(list) == 0 {
		return "No chats.", nil
	}
	var b strings.Builder
	for _, x := range list {
		m, _ := x.(map[string]any)
		state := "idle"
		if m["busy"] == true {
			state = "busy"
		}
		fmt.Fprintf(&b, "%s  %s  [%s, %s", str(m["id"]), str(m["title"]), str(m["profile"]), state)
		if f := str(m["folder"]); f != "" {
			fmt.Fprintf(&b, ", folder %s", f)
		}
		b.WriteString("]\n")
	}
	return b.String(), nil
}

// Read shows a chat's latest messages and notes without running anything in it.
func (c *Client) Read(ctx context.Context, chat string, last int) (string, error) {
	if last <= 0 {
		last = 10
	}
	out, err := c.do(ctx, "POST", "/api/studio/chats/messages/read", map[string]any{"from": c.from(), "chat": chat, "last": last}, 30*time.Second)
	if err != nil {
		return "", err
	}
	b, _ := json.MarshalIndent(out, "", " ")
	return string(b), nil
}

// Ask runs one turn in a chat on Studio and waits for its answer.
func (c *Client) Ask(ctx context.Context, chat, text string, timeout time.Duration) (string, error) {
	if timeout <= 0 {
		timeout = 10 * time.Minute
	}
	out, err := c.do(ctx, "POST", "/api/studio/chats/messages/ask", map[string]any{"from": c.from(), "chat": chat, "text": text, "timeout_s": int(timeout.Seconds())}, timeout+30*time.Second)
	if err != nil {
		if strings.Contains(err.Error(), "No chat client:") || strings.Contains(err.Error(), "Name the sending chat") {
			return "", fmt.Errorf("this Studio is too old to be asked from outside. Update Studio, then try again (reading chats and starting chats still work)")
		}
		return "", err
	}
	if out["ok"] != true {
		return "", fmt.Errorf("the chat \"%s\" could not answer: %s", str(out["title"]), str(out["error"]))
	}
	return str(out["reply"]), nil
}

// Start opens a new chat on Studio with a first message; it runs there.
func (c *Client) Start(ctx context.Context, title, prompt, agent, workspace, profile string) (string, error) {
	body := map[string]any{"title": title, "prompt": prompt}
	if agent != "" {
		body["agentId"] = agent
	}
	if workspace != "" {
		body["workspace"] = workspace
	}
	if profile != "" {
		body["profile"] = profile
	}
	out, err := c.do(ctx, "POST", "/api/studio/orb/work", body, 2*time.Minute)
	if err != nil {
		return "", err
	}
	w, _ := out["work"].(map[string]any)
	return fmt.Sprintf("Started the chat \"%s\" on Studio (id %s, %s). Read it later with action read.", str(w["title"]), str(w["sessionId"]), str(w["status"])), nil
}
