// Package workshop is the little of Workshop's API that Studio-cli's
// settings need: check a key (GET /api/limits). The key is an API key
// made on Workshop's page (API keys card).
package workshop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Client talks to one Workshop.
type Client struct {
	URL  string
	HTTP *http.Client
}

func (c Client) http() *http.Client {
	if c.HTTP != nil {
		return c.HTTP
	}
	return &http.Client{Timeout: 20 * time.Second}
}

func (c Client) do(ctx context.Context, method, path, key string, in, out any) error {
	var body io.Reader
	if in != nil {
		raw, _ := json.Marshal(in)
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(c.URL, "/")+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, err := c.http().Do(req)
	if err != nil {
		return fmt.Errorf("Workshop isn't answering at %s (%v). Check the address and that its container is running", c.URL, err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode == http.StatusUnauthorized {
		return errors.New("Workshop refused the key: paste the API key from Workshop's page (API keys card; make another there if it is lost)")
	}
	if res.StatusCode/100 != 2 {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(raw, &e)
		if e.Error == "" {
			e.Error = res.Status
		}
		return fmt.Errorf("Workshop: %s", e.Error)
	}
	if out != nil && json.Unmarshal(raw, out) != nil {
		return fmt.Errorf("%s answered something that isn't Workshop", c.URL)
	}
	return nil
}

// Limits is what a key may do, as Workshop says.
type Limits struct {
	Caller string `json:"caller"`
	Owner  bool   `json:"owner"`
	Limits struct {
		CPUs       float64 `json:"cpus"`
		MemoryMB   int64   `json:"memory_mb"`
		Runs       int     `json:"runs"`
		Workspaces int     `json:"workspaces"`
		Minutes    int     `json:"minutes"`
		Network    bool    `json:"network"`
	} `json:"limits"`
}

// Line is the limits in a few words.
func (l Limits) Line() string {
	if l.Owner {
		return "the owner's key (everything). Use the API key from Workshop's page instead"
	}
	net := "network when asked"
	if !l.Limits.Network {
		net = "no network"
	}
	return fmt.Sprintf("caller %s: %g CPU, %d MB, %d at once, %d workspaces, %d min jobs, %s", l.Caller, l.Limits.CPUs, l.Limits.MemoryMB, l.Limits.Runs, l.Limits.Workspaces, l.Limits.Minutes, net)
}

// Check asks Workshop who a key is.
func (c Client) Check(ctx context.Context, key string) (Limits, error) {
	var l Limits
	if key == "" {
		return l, errors.New("no key yet: make an API key on Workshop's page (API keys card) and paste it")
	}
	err := c.do(ctx, http.MethodGet, "/api/limits", key, nil, &l)
	return l, err
}
