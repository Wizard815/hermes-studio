// Package llm is a small OpenAI-compatible chat client (Argos, Studio's model
// gateway, llama-server, OpenRouter): streaming text, reasoning, tool calls
// and pictures.
package llm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"
)

// Part is one piece of a message that mixes text and pictures.
type Part struct {
	Type     string    `json:"type"` // "text", "image_url", "input_audio" or "video_url"
	Text     string    `json:"text,omitempty"`
	ImageURL *ImageURL `json:"image_url,omitempty"`
	Audio    *Audio    `json:"input_audio,omitempty"`
	VideoURL *ImageURL `json:"video_url,omitempty"`
}

// Audio is a sound clip for a model that hears: base64 data and "wav" or "mp3".
type Audio struct {
	Data   string `json:"data"`
	Format string `json:"format"`
}

// ImageURL holds a data: URL or a web address.
type ImageURL struct {
	URL string `json:"url"`
}

// ToolCall is a model's request to run a tool.
type ToolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

// Message is one chat message. Parts wins over Content when both are set.
type Message struct {
	Role       string     `json:"role"`
	Content    string     `json:"-"`
	Parts      []Part     `json:"-"`
	ToolCalls  []ToolCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
	Name       string     `json:"name,omitempty"`
	// Reasoning is kept for the screen and the session file; it is not sent back.
	Reasoning string `json:"-"`
}

type wireMessage struct {
	Role       string     `json:"role"`
	Content    any        `json:"content"`
	ToolCalls  []ToolCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
	Name       string     `json:"name,omitempty"`
	Reasoning  string     `json:"x_reasoning,omitempty"`
}

// MarshalJSON writes content as a string, or as parts when there are pictures.
func (m Message) MarshalJSON() ([]byte, error) {
	w := wireMessage{Role: m.Role, ToolCalls: m.ToolCalls, ToolCallID: m.ToolCallID, Name: m.Name, Reasoning: m.Reasoning}
	if len(m.Parts) > 0 {
		w.Content = m.Parts
	} else {
		w.Content = m.Content
	}
	return json.Marshal(w)
}

// UnmarshalJSON reads both content shapes.
func (m *Message) UnmarshalJSON(b []byte) error {
	var w struct {
		Role       string          `json:"role"`
		Content    json.RawMessage `json:"content"`
		ToolCalls  []ToolCall      `json:"tool_calls"`
		ToolCallID string          `json:"tool_call_id"`
		Name       string          `json:"name"`
		Reasoning  string          `json:"x_reasoning"`
	}
	if err := json.Unmarshal(b, &w); err != nil {
		return err
	}
	*m = Message{Role: w.Role, ToolCalls: w.ToolCalls, ToolCallID: w.ToolCallID, Name: w.Name, Reasoning: w.Reasoning}
	if len(w.Content) > 0 && w.Content[0] == '[' {
		return json.Unmarshal(w.Content, &m.Parts)
	}
	if len(w.Content) > 0 && string(w.Content) != "null" {
		return json.Unmarshal(w.Content, &m.Content)
	}
	return nil
}

// Text is the message's text, whichever shape it has.
func (m Message) Text() string {
	if len(m.Parts) == 0 {
		return m.Content
	}
	var b strings.Builder
	for _, p := range m.Parts {
		if p.Type == "text" {
			b.WriteString(p.Text)
		}
	}
	return b.String()
}

// HasImage says whether the message carries a picture.
func (m Message) HasImage() bool {
	for _, p := range m.Parts {
		if p.Type == "image_url" {
			return true
		}
	}
	return false
}

// ToolDef is a tool the model may call.
type ToolDef struct {
	Name        string
	Description string
	Schema      json.RawMessage
}

// Usage is the token count of one model call.
type Usage struct {
	Prompt     int     `json:"prompt_tokens"`
	Completion int     `json:"completion_tokens"`
	Cost       float64 `json:"cost,omitempty"`
	// Details carries the share of the prompt the server read from its cache.
	Details *struct {
		Cached int `json:"cached_tokens"`
	} `json:"prompt_tokens_details,omitempty"`
}

// Cached is how many prompt tokens came from the server's cache.
func (u Usage) Cached() int {
	if u.Details == nil {
		return 0
	}
	return u.Details.Cached
}

// Client talks to one endpoint.
type Client struct {
	BaseURL string // ends in /v1
	Key     string
	Headers map[string]string
	HTTP    *http.Client
}

// Request is one chat call.
type Request struct {
	Model       string
	Messages    []Message
	Tools       []ToolDef
	MaxTokens   int
	Temperature *float64
	Effort      string
}

// Events are called while the answer streams. Any may be nil.
type Events struct {
	Text      func(string)
	Reasoning func(string)
}

func (c *Client) http() *http.Client {
	if c.HTTP != nil {
		return c.HTTP
	}
	return &http.Client{Timeout: 0}
}

func (c *Client) newRequest(ctx context.Context, method, path string, body []byte) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(c.BaseURL, "/")+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.Key != "" {
		req.Header.Set("Authorization", "Bearer "+c.Key)
	}
	for k, v := range c.Headers {
		req.Header.Set(k, v)
	}
	return req, nil
}

// Models lists the endpoint's model ids.
func (c *Client) Models(ctx context.Context) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, err := c.newRequest(ctx, "GET", "/models", nil)
	if err != nil {
		return nil, err
	}
	res, err := c.http().Do(req)
	if err != nil {
		return nil, friendly(c.BaseURL, err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if res.StatusCode >= 300 {
		return nil, statusError(c.BaseURL, res.StatusCode, raw)
	}
	var out struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("the model server at %s did not send a model list: %w", c.BaseURL, err)
	}
	ids := make([]string, 0, len(out.Data))
	for _, d := range out.Data {
		ids = append(ids, d.ID)
	}
	sort.Strings(ids)
	return ids, nil
}

func friendly(base string, err error) error {
	return fmt.Errorf("the model server at %s isn't answering (%v). Check the address and that it is running", base, err)
}

func statusError(base string, code int, raw []byte) error {
	msg := strings.TrimSpace(string(raw))
	var e struct {
		Error any `json:"error"`
	}
	if json.Unmarshal(raw, &e) == nil && e.Error != nil {
		switch v := e.Error.(type) {
		case string:
			msg = v
		case map[string]any:
			if s, ok := v["message"].(string); ok {
				msg = s
			}
		}
	}
	if len(msg) > 600 {
		msg = msg[:600] + "…"
	}
	switch code {
	case 401, 403:
		return fmt.Errorf("the model server at %s refused the key (%d: %s). Check the API key", base, code, msg)
	}
	return fmt.Errorf("the model server at %s answered %d: %s", base, code, msg)
}

// Chat runs one streaming call and returns the whole assistant message.
func (c *Client) Chat(ctx context.Context, r Request, ev Events) (Message, Usage, error) {
	// Thinking stays on this side: some servers refuse fields they don't know.
	msgs := make([]Message, len(r.Messages))
	for i, m := range r.Messages {
		m.Reasoning = ""
		msgs[i] = m
	}
	body := map[string]any{
		"model":          r.Model,
		"messages":       msgs,
		"stream":         true,
		"stream_options": map[string]any{"include_usage": true},
	}
	if len(r.Tools) > 0 {
		tools := make([]map[string]any, 0, len(r.Tools))
		for _, t := range r.Tools {
			tools = append(tools, map[string]any{"type": "function", "function": map[string]any{
				"name": t.Name, "description": t.Description, "parameters": t.Schema,
			}})
		}
		body["tools"] = tools
	}
	if r.MaxTokens > 0 {
		body["max_tokens"] = r.MaxTokens
	}
	if r.Temperature != nil {
		body["temperature"] = *r.Temperature
	}
	if r.Effort != "" {
		body["reasoning_effort"] = r.Effort
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return Message{}, Usage{}, err
	}
	req, err := c.newRequest(ctx, "POST", "/chat/completions", raw)
	if err != nil {
		return Message{}, Usage{}, err
	}
	req.Header.Set("Accept", "text/event-stream")
	res, err := c.http().Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return Message{}, Usage{}, ctx.Err()
		}
		return Message{}, Usage{}, friendly(c.BaseURL, err)
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
		return Message{}, Usage{}, statusError(c.BaseURL, res.StatusCode, b)
	}
	if !strings.Contains(res.Header.Get("Content-Type"), "event-stream") {
		// A server that ignores stream:true.
		b, _ := io.ReadAll(io.LimitReader(res.Body, 64<<20))
		return parseWhole(b, ev)
	}
	return parseStream(res.Body, ev)
}

type delta struct {
	Content          string `json:"content"`
	Reasoning        string `json:"reasoning"`
	ReasoningContent string `json:"reasoning_content"`
	ToolCalls        []struct {
		Index    int    `json:"index"`
		ID       string `json:"id"`
		Function struct {
			Name      string `json:"name"`
			Arguments string `json:"arguments"`
		} `json:"function"`
	} `json:"tool_calls"`
}

func parseStream(body io.Reader, ev Events) (Message, Usage, error) {
	msg := Message{Role: "assistant"}
	var usage Usage
	var text, reasoning strings.Builder
	calls := map[int]*ToolCall{}
	sc := bufio.NewScanner(body)
	sc.Buffer(make([]byte, 0, 64*1024), 32<<20)
	for sc.Scan() {
		line := sc.Text()
		data, ok := strings.CutPrefix(line, "data:")
		if !ok {
			continue
		}
		data = strings.TrimSpace(data)
		if data == "" || data == "[DONE]" {
			continue
		}
		var chunk struct {
			Choices []struct {
				Delta delta `json:"delta"`
			} `json:"choices"`
			Usage *Usage `json:"usage"`
			Error any    `json:"error"`
		}
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			continue
		}
		if chunk.Error != nil {
			b, _ := json.Marshal(chunk.Error)
			return msg, usage, fmt.Errorf("the model server stopped the answer: %s", b)
		}
		if chunk.Usage != nil {
			usage = *chunk.Usage
		}
		for _, ch := range chunk.Choices {
			d := ch.Delta
			if r := d.Reasoning + d.ReasoningContent; r != "" {
				reasoning.WriteString(r)
				if ev.Reasoning != nil {
					ev.Reasoning(r)
				}
			}
			if d.Content != "" {
				text.WriteString(d.Content)
				if ev.Text != nil {
					ev.Text(d.Content)
				}
			}
			for _, tc := range d.ToolCalls {
				c := calls[tc.Index]
				if c == nil {
					c = &ToolCall{Type: "function"}
					calls[tc.Index] = c
				}
				if tc.ID != "" {
					c.ID = tc.ID
				}
				if tc.Function.Name != "" {
					c.Function.Name += tc.Function.Name
				}
				c.Function.Arguments += tc.Function.Arguments
			}
		}
	}
	if err := sc.Err(); err != nil {
		return msg, usage, fmt.Errorf("the answer was cut off: %w", err)
	}
	msg.Content = text.String()
	msg.Reasoning = reasoning.String()
	idx := make([]int, 0, len(calls))
	for i := range calls {
		idx = append(idx, i)
	}
	sort.Ints(idx)
	for n, i := range idx {
		c := calls[i]
		if c.ID == "" {
			c.ID = fmt.Sprintf("call_%d_%d", time.Now().UnixNano(), n)
		}
		if strings.TrimSpace(c.Function.Arguments) == "" {
			c.Function.Arguments = "{}"
		}
		msg.ToolCalls = append(msg.ToolCalls, *c)
	}
	return msg, usage, nil
}

func parseWhole(raw []byte, ev Events) (Message, Usage, error) {
	var out struct {
		Choices []struct {
			Message struct {
				Content          string     `json:"content"`
				Reasoning        string     `json:"reasoning"`
				ReasoningContent string     `json:"reasoning_content"`
				ToolCalls        []ToolCall `json:"tool_calls"`
			} `json:"message"`
		} `json:"choices"`
		Usage Usage `json:"usage"`
	}
	if err := json.Unmarshal(raw, &out); err != nil || len(out.Choices) == 0 {
		return Message{}, Usage{}, fmt.Errorf("the model server sent an answer this program can't read")
	}
	m := out.Choices[0].Message
	msg := Message{Role: "assistant", Content: m.Content, Reasoning: m.Reasoning + m.ReasoningContent, ToolCalls: m.ToolCalls}
	if ev.Reasoning != nil && msg.Reasoning != "" {
		ev.Reasoning(msg.Reasoning)
	}
	if ev.Text != nil && msg.Content != "" {
		ev.Text(msg.Content)
	}
	return msg, out.Usage, nil
}
