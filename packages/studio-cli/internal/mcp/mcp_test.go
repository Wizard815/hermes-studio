package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/fakes"
)

// TestMain doubles as a tiny stdio MCP server when asked to.
func TestMain(m *testing.M) {
	if os.Getenv("STUDIO_CLI_FAKE_MCP") == "1" {
		sc := bufio.NewScanner(os.Stdin)
		fmt.Println("noise on stdout that is not JSON")
		for sc.Scan() {
			var req struct {
				ID     any    `json:"id"`
				Method string `json:"method"`
			}
			if json.Unmarshal(sc.Bytes(), &req) != nil || req.ID == nil {
				continue
			}
			var result any = map[string]any{}
			switch req.Method {
			case "tools/list":
				result = map[string]any{"tools": []any{map[string]any{"name": "whoami", "description": "Says who.", "inputSchema": map[string]any{"type": "object"}}}}
			case "tools/call":
				fmt.Println(`{"jsonrpc":"2.0","method":"notifications/progress","params":{}}`)
				result = map[string]any{"content": []any{map[string]any{"type": "text", "text": "token=" + os.Getenv("FAKE_TOKEN")}, map[string]any{"type": "image", "mimeType": "image/png", "data": "AAAA"}}}
			}
			b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": result})
			fmt.Println(string(b))
		}
		return
	}
	os.Exit(m.Run())
}

func TestMCP_LocalCommandListsAndCalls(t *testing.T) {
	c, err := Connect(context.Background(), Spec{Name: "local", Command: os.Args[0], Env: map[string]string{"STUDIO_CLI_FAKE_MCP": "1", "FAKE_TOKEN": "abc"}})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if len(c.Tools) != 1 || c.Tools[0].Name != "whoami" {
		t.Fatalf("tools: %+v", c.Tools)
	}
	res, err := c.Call(context.Background(), "whoami", nil)
	if err != nil || res.Text != "token=abc" || len(res.Images) != 1 || res.Images[0] != "data:image/png;base64,AAAA" {
		t.Fatalf("res %+v err %v", res, err)
	}
}

func TestMCP_HTTPJSONAndEventStream(t *testing.T) {
	for _, sse := range []bool{false, true} {
		f := fakes.NewMCP()
		f.SSE, f.Key = sse, "k1"
		c, err := Connect(context.Background(), Spec{Name: "radio", URL: f.URL, Headers: map[string]string{"Authorization": "Bearer k1"}})
		if err != nil {
			t.Fatalf("sse=%v: %v", sse, err)
		}
		if c.Instructions != "A fake radio: post news, read rooms." {
			t.Fatalf("sse=%v: the server's instructions were not kept: %q", sse, c.Instructions)
		}
		res, err := c.Call(context.Background(), "post", json.RawMessage(`{"room":"office"}`))
		if err != nil || res.Text != "done: post" {
			t.Fatalf("sse=%v: res %+v err %v", sse, res, err)
		}
		f.Close()
	}
}

func TestMCP_WrongKeyAndMissingServerSayWhy(t *testing.T) {
	f := fakes.NewMCP()
	defer f.Close()
	f.Key = "right"
	if _, err := Connect(context.Background(), Spec{Name: "radio", URL: f.URL, Headers: map[string]string{"Authorization": "Bearer wrong"}}); err == nil || !strings.Contains(err.Error(), "refused the key") {
		t.Fatalf("got %v", err)
	}
	if _, err := Connect(context.Background(), Spec{Name: "gone", Command: "/no/such/program"}); err == nil || !strings.Contains(err.Error(), "didn't start") {
		t.Fatalf("got %v", err)
	}
}

func TestMCP_FitArgsMendsSmallModelSlips(t *testing.T) {
	schema := json.RawMessage(`{"type":"object","properties":{"network":{"type":"boolean"},"cpus":{"type":"number"},"minutes":{"type":"integer"},"files":{"type":"object"},"command":{"type":"string"}}}`)
	got := FitArgs(schema, json.RawMessage(`{"network":"true","cpus":"0.5","minutes":"10","files":"{\"a.py\":\"print(1)\"}","command":"true"}`))
	var m map[string]any
	if err := json.Unmarshal(got, &m); err != nil {
		t.Fatal(err)
	}
	if m["network"] != true || m["cpus"] != 0.5 || m["minutes"] != float64(10) || m["command"] != "true" {
		t.Fatalf("got %s", got)
	}
	if f, ok := m["files"].(map[string]any); !ok || f["a.py"] != "print(1)" {
		t.Fatalf("files not mended: %s", got)
	}
	// Things that aren't slips are left alone for the server to refuse.
	same := json.RawMessage(`{"network":"maybe","minutes":"2.5","files":"not json"}`)
	if got := FitArgs(schema, same); string(got) != string(same) {
		t.Fatalf("changed what it shouldn't: %s", got)
	}
}
