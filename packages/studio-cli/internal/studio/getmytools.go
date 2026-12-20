package studio

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// GetMyTools is a Studio profile's getmytools card (Settings → Tools; config.yaml tools.getmytools).
type GetMyTools struct {
	On          bool
	Model       string
	Max         int
	Mode        string // full or lite
	RankerModel string
	RankerURL   string
	RankerCheck string
	EmbedModel  string
}

// GetMyTools reads that card for a profile ("" = the account's active profile).
func (c *Client) GetMyTools(ctx context.Context, profile string) (GetMyTools, error) {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.URL+"/api/hermes/config?section="+url.QueryEscape("tools"), nil)
	if err != nil {
		return GetMyTools{}, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	if profile != "" {
		req.Header.Set("X-Hermes-Profile", profile)
	}
	hc := c.HTTP
	if hc == nil {
		hc = http.DefaultClient
	}
	res, err := hc.Do(req)
	if err != nil {
		return GetMyTools{}, fmt.Errorf("Studio isn't answering at %s (%v)", c.URL, err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode >= 300 {
		return GetMyTools{}, fmt.Errorf("Studio said %d reading its tool settings", res.StatusCode)
	}
	var out struct {
		Tools struct {
			GetMyTools map[string]any `json:"getmytools"`
		} `json:"tools"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return GetMyTools{}, fmt.Errorf("Studio's tool settings are not JSON")
	}
	g := out.Tools.GetMyTools
	s := GetMyTools{Max: 3}
	switch v := g["enabled"].(type) {
	case bool:
		s.On = v
	case string:
		switch strings.ToLower(strings.TrimSpace(v)) {
		case "on", "true", "1", "yes":
			s.On = true
		}
	}
	line := func(key string) string {
		if m, ok := g[key].(string); ok && !strings.ContainsAny(m, "\r\n") {
			return strings.TrimSpace(m)
		}
		return ""
	}
	s.Model, s.RankerModel, s.RankerCheck, s.EmbedModel = line("model"), line("ranker_model"), line("ranker_check"), line("embed_model")
	if u := line("ranker_url"); strings.HasPrefix(u, "http://") || strings.HasPrefix(u, "https://") {
		s.RankerURL = u
	}
	s.Mode = "full"
	if strings.EqualFold(line("mode"), "lite") {
		s.Mode = "lite"
	}
	switch v := g["max"].(type) {
	case float64:
		s.Max = int(v)
	case string:
		if n, err := strconv.Atoi(v); err == nil {
			s.Max = n
		}
	}
	s.Max = max(1, min(5, s.Max))
	return s, nil
}
