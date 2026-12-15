package studio

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// GatewayServer is one MCP server Studio offers through its gateway
// (docs/mcp-directory.md#gateway). Studio never sends commands, addresses,
// headers or keys: only what is needed to pick a server.
type GatewayServer struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Source      string `json:"source"`    // e.g. "Hermes profile default"
	Transport   string `json:"transport"` // how Studio reaches it: http, sse or stdio
	Tools       *int   `json:"tools"`     // nil until Studio has listed its tools
}

const gatewayPath = "/api/studio/mcp-gateway"

// MCPServers lists the MCP servers Studio lets this token use.
func (c *Client) MCPServers(ctx context.Context) ([]GatewayServer, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", c.URL+gatewayPath, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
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
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	var out struct {
		Servers *[]GatewayServer `json:"servers"`
		Error   string           `json:"error"`
		Code    string           `json:"code"`
	}
	jsonErr := json.Unmarshal(raw, &out)
	switch {
	case res.StatusCode == 401:
		return nil, fmt.Errorf("Studio refused the token (401). Sign in again and update the token")
	case res.StatusCode == 403:
		if out.Code == "MCP_GATEWAY_LOGIN" {
			return nil, fmt.Errorf("Studio's MCP gateway needs a login token, not a chat run token. Use a token from Studio's sign-in")
		}
		return nil, fmt.Errorf("Studio's MCP gateway is for Studio's super admin only (403). Use the super admin's token")
	case res.StatusCode == 404 && out.Code == "MCP_GATEWAY_OFF":
		return nil, fmt.Errorf("Studio's MCP gateway is off. Set STUDIO_MCP_GATEWAY=on on Studio and restart it")
	case res.StatusCode == 404:
		return nil, fmt.Errorf("this Studio is too old for the MCP gateway (404). Update Studio")
	case res.StatusCode >= 300:
		msg := out.Error
		if msg == "" {
			msg = strings.TrimSpace(string(raw))
		}
		if len(msg) > 300 {
			msg = msg[:300] + "…"
		}
		return nil, fmt.Errorf("Studio's MCP gateway said %d: %s", res.StatusCode, msg)
	case jsonErr != nil || out.Servers == nil:
		// An old Studio can answer an unknown path with its web page.
		return nil, fmt.Errorf("Studio at %s has no MCP gateway (it did not send a server list). Update Studio, or check the address is Studio's own", c.URL)
	}
	return *out.Servers, nil
}

// MCPSpec is where internal/mcp reaches one gateway server: an ordinary
// streamable-HTTP MCP address with the Studio token as its bearer key.
func (c *Client) MCPSpec(name string) (string, map[string]string) {
	return c.URL + gatewayPath + "/" + url.PathEscape(name), map[string]string{"Authorization": "Bearer " + c.Token}
}
