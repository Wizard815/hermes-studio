package llm_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/fakes"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
)

func TestLLM_StreamJoinsTextReasoningAndToolCalls(t *testing.T) {
	m := fakes.NewModel(fakes.Reply{Text: "hello there", Reasoning: "hmm", Calls: []fakes.Call{{Name: "bash", Args: `{"command":"ls -la"}`}, {Name: "read_file", Args: `{"path":"a"}`}}})
	defer m.Close()
	c := &llm.Client{BaseURL: m.URL + "/v1", Key: "k", Headers: map[string]string{"X-Argos-Priority": "low"}}
	var text, think strings.Builder
	msg, usage, err := c.Chat(context.Background(), llm.Request{Model: "big", Messages: []llm.Message{{Role: "user", Content: "hi"}},
		Tools: []llm.ToolDef{{Name: "bash", Description: "d", Schema: json.RawMessage(`{"type":"object"}`)}}},
		llm.Events{Text: func(s string) { text.WriteString(s) }, Reasoning: func(s string) { think.WriteString(s) }})
	if err != nil {
		t.Fatal(err)
	}
	if msg.Content != "hello there" || text.String() != "hello there" || think.String() != "hmm" || msg.Reasoning != "hmm" {
		t.Fatalf("text %q stream %q think %q", msg.Content, text.String(), think.String())
	}
	if len(msg.ToolCalls) != 2 || msg.ToolCalls[0].Function.Arguments != `{"command":"ls -la"}` || msg.ToolCalls[1].Function.Name != "read_file" || msg.ToolCalls[0].ID == "" {
		t.Fatalf("tool calls: %+v", msg.ToolCalls)
	}
	if usage.Prompt != 100 {
		t.Fatalf("usage: %+v", usage)
	}
	req := m.Seen()[0]
	if req["stream"] != true || len(req["tools"].([]any)) != 1 {
		t.Fatalf("request: %v", req)
	}
}

func TestLLM_ErrorsSayWhatToDo(t *testing.T) {
	m := fakes.NewModel(fakes.Reply{Status: 401})
	defer m.Close()
	c := &llm.Client{BaseURL: m.URL + "/v1"}
	_, _, err := c.Chat(context.Background(), llm.Request{Model: "big"}, llm.Events{})
	if err == nil || !strings.Contains(err.Error(), "Check the API key") {
		t.Fatalf("got %v", err)
	}
	c = &llm.Client{BaseURL: "http://127.0.0.1:1/v1"}
	_, err = c.Models(context.Background())
	if err == nil || !strings.Contains(err.Error(), "isn't answering") {
		t.Fatalf("got %v", err)
	}
}

func TestLLM_MessageKeepsPicturesThroughJSON(t *testing.T) {
	in := llm.Message{Role: "user", Parts: []llm.Part{{Type: "text", Text: "look"}, {Type: "image_url", ImageURL: &llm.ImageURL{URL: "data:image/png;base64,AAAA"}}}}
	raw, _ := json.Marshal(in)
	var out llm.Message
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	if !out.HasImage() || out.Text() != "look" {
		t.Fatalf("lost parts: %s", raw)
	}
	raw, _ = json.Marshal(llm.Message{Role: "assistant", Content: "x", Reasoning: "r"})
	_ = json.Unmarshal(raw, &out)
	if out.Content != "x" || out.Reasoning != "r" || out.HasImage() {
		t.Fatalf("plain message: %s", raw)
	}
}
