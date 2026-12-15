package studio

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/mcp"
)

// fakeGateway answers like Studio's /api/studio/mcp-gateway routes.
func fakeGateway(t *testing.T, mode string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") != "Bearer good" {
			w.WriteHeader(401)
			fmt.Fprint(w, `{"error":"Unauthorized"}`)
			return
		}
		switch mode {
		case "off":
			w.WriteHeader(404)
			fmt.Fprint(w, `{"error":"off","code":"MCP_GATEWAY_OFF"}`)
			return
		case "old":
			w.WriteHeader(404)
			fmt.Fprint(w, `{"error":"Not Found"}`)
			return
		case "page":
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, `<html>Studio</html>`)
			return
		case "admin":
			w.WriteHeader(403)
			fmt.Fprint(w, `{"error":"Super administrator privileges are required"}`)
			return
		}
		if r.Method == "GET" && r.URL.Path == "/api/studio/mcp-gateway" {
			fmt.Fprint(w, `{"profile":"default","servers":[{"name":"house tools","description":"d","source":"Hermes profile default","transport":"stdio","tools":2},{"name":"web","description":"","source":"Hermes profile default","transport":"http","tools":null}]}`)
			return
		}
		if r.Method != "POST" || r.URL.EscapedPath() != "/api/studio/mcp-gateway/house%20tools" {
			w.WriteHeader(404)
			fmt.Fprint(w, `{"error":"unknown","code":"MCP_SERVER_UNKNOWN"}`)
			return
		}
		body, _ := io.ReadAll(r.Body)
		var msg map[string]any
		_ = json.Unmarshal(body, &msg)
		if _, ok := msg["id"]; !ok {
			w.WriteHeader(202)
			return
		}
		var result any
		switch msg["method"] {
		case "initialize":
			result = map[string]any{"protocolVersion": "2025-03-26", "capabilities": map[string]any{"tools": map[string]any{}}, "serverInfo": map[string]any{"name": "studio-gateway/house tools"}}
		case "tools/list":
			result = map[string]any{"tools": []any{map[string]any{"name": "echo", "inputSchema": map[string]any{"type": "object"}}}}
		case "tools/call":
			result = map[string]any{"content": []any{map[string]any{"type": "text", "text": "relayed"}}}
		}
		json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": msg["id"], "result": result})
	}))
}

func TestStudio_GatewayListsServers(t *testing.T) {
	srv := fakeGateway(t, "")
	defer srv.Close()
	list, err := New(srv.URL, "good").MCPServers(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].Name != "house tools" || list[0].Tools == nil || *list[0].Tools != 2 || list[1].Tools != nil || list[1].Transport != "http" {
		t.Fatalf("list: %+v", list)
	}
}

func TestStudio_GatewayErrorsSayWhatToDo(t *testing.T) {
	cases := map[string]string{"off": "STUDIO_MCP_GATEWAY=on", "old": "too old", "page": "no MCP gateway", "admin": "super admin"}
	for mode, want := range cases {
		srv := fakeGateway(t, mode)
		_, err := New(srv.URL, "good").MCPServers(context.Background())
		srv.Close()
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("%s: %v", mode, err)
		}
	}
	srv := fakeGateway(t, "")
	defer srv.Close()
	_, err := New(srv.URL, "bad").MCPServers(context.Background())
	if err == nil || !strings.Contains(err.Error(), "refused the token") || strings.Contains(err.Error(), "bad") {
		t.Fatalf("401: %v", err)
	}
}

func TestStudio_GatewaySpecWorksWithMCPClient(t *testing.T) {
	srv := fakeGateway(t, "")
	defer srv.Close()
	u, headers := New(srv.URL+"/", "good").MCPSpec("house tools")
	if u != srv.URL+"/api/studio/mcp-gateway/house%20tools" || headers["Authorization"] != "Bearer good" {
		t.Fatalf("spec: %s %v", u, headers)
	}
	c, err := mcp.Connect(context.Background(), mcp.Spec{Name: "studio:house tools", URL: u, Headers: headers})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	res, err := c.Call(context.Background(), "echo", nil)
	if err != nil || res.Text != "relayed" || len(c.Tools) != 1 {
		t.Fatalf("call: %+v %v %v", res, err, c.Tools)
	}
}

// Against a real Studio: STUDIO_GATEWAY_TEST_URL, STUDIO_GATEWAY_TEST_TOKEN
// and a server offered through its gateway.
func TestStudio_GatewayLive(t *testing.T) {
	base, token := os.Getenv("STUDIO_GATEWAY_TEST_URL"), os.Getenv("STUDIO_GATEWAY_TEST_TOKEN")
	if base == "" || token == "" {
		t.Skip("set STUDIO_GATEWAY_TEST_URL and STUDIO_GATEWAY_TEST_TOKEN to test a real Studio")
	}
	client := New(base, token)
	list, err := client.MCPServers(context.Background())
	if err != nil || len(list) == 0 {
		t.Fatalf("list: %v %v", list, err)
	}
	u, headers := client.MCPSpec(list[0].Name)
	c, err := mcp.Connect(context.Background(), mcp.Spec{Name: list[0].Name, URL: u, Headers: headers})
	if err != nil {
		t.Fatal(err)
	}
	c.Close()
}
