package studio

import (
	"context"
	"fmt"
	"net/url"
	"time"
)

// Studio's agent keys (docs/agent-keys.md): the same vault the web page and
// Studio's own agents use. Only a person's login token opens a value; the
// value goes into one command's environment, never into a message.

// KeyInfo is one key as Studio lists it, without its value.
type KeyInfo struct {
	Name  string
	Note  string
	Allow string
	Hosts []string
}

// Keys lists the keys this login owns.
func (c *Client) Keys(ctx context.Context) ([]KeyInfo, error) {
	out, err := c.do(ctx, "POST", "/api/studio/agent-keys/tool/list", map[string]any{"from": c.from()}, 15*time.Second)
	if err != nil {
		return nil, err
	}
	var list []KeyInfo
	items, _ := out["keys"].([]any)
	for _, it := range items {
		m, _ := it.(map[string]any)
		k := KeyInfo{Name: str(m["name"]), Note: str(m["note"]), Allow: str(m["allow"])}
		if hs, ok := m["hosts"].([]any); ok {
			for _, h := range hs {
				k.Hosts = append(k.Hosts, str(h))
			}
		}
		if k.Name != "" {
			list = append(list, k)
		}
	}
	return list, nil
}

// KeyValue opens one key for a command. allow is Studio's rule for it.
func (c *Client) KeyValue(ctx context.Context, name string) (value, allow string, err error) {
	out, err := c.do(ctx, "GET", "/api/studio/agent-keys/value?name="+url.QueryEscape(name)+"&from="+url.QueryEscape(c.from()), nil, 15*time.Second)
	if err != nil {
		return "", "", err
	}
	value, allow = str(out["value"]), str(out["allow"])
	if value == "" {
		return "", "", fmt.Errorf("Studio has no value for %s", name)
	}
	return value, allow, nil
}

// AskKey leaves a request on Studio's Keys page for the person to fill in.
func (c *Client) AskKey(ctx context.Context, name, why, where string) (string, error) {
	out, err := c.do(ctx, "POST", "/api/studio/agent-keys/tool/ask", map[string]any{"name": name, "why": why, "where": where, "from": c.from()}, 15*time.Second)
	if err != nil {
		return "", err
	}
	if s := str(out["message"]); s != "" {
		return s, nil
	}
	return "Asked in Studio: the person adds it under Settings → Keys.", nil
}
