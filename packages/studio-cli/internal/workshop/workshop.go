// Package workshop is the little of Workshop's API that Studio-cli's
// settings need: check a key (GET /api/limits) and pair for a new one
// (POST /api/pair, then GET /api/pair/<poll> until Workshop's owner says Yes).
package workshop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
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
	if res.StatusCode == http.StatusNotFound && path == "/api/pair" {
		return errors.New("this Workshop is too old to pair: update it, or add a caller on its Callers card and paste the key")
	}
	if res.StatusCode == http.StatusUnauthorized {
		return errors.New("Workshop refused the key: make a new one on Workshop's Callers card, or pair again")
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
		return "the owner's key (everything). Give Studio-cli its own caller instead"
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
		return l, errors.New("no key yet: pair with Workshop, or paste a key from its Callers card")
	}
	err := c.do(ctx, http.MethodGet, "/api/limits", key, nil, &l)
	return l, err
}

// Ask is a pairing ask.
type Ask struct {
	Code    string `json:"code"`
	Poll    string `json:"poll"`
	Expires int64  `json:"expires"`
}

// Pair asks Workshop for a key. The owner sees Code on Workshop's Callers card.
func (c Client) Pair(ctx context.Context, name, app, limits string) (Ask, error) {
	var a Ask
	err := c.do(ctx, http.MethodPost, "/api/pair", "", map[string]string{"name": name, "app": app, "limits": limits}, &a)
	return a, err
}

// Wait polls until the owner answers (or the ask runs out) and gives the key.
func (c Client) Wait(ctx context.Context, a Ask, every time.Duration) (caller, key string, err error) {
	if every <= 0 {
		every = 2 * time.Second
	}
	for {
		var r struct {
			State, Why, Caller, Key string
		}
		if err := c.do(ctx, http.MethodGet, "/api/pair/"+a.Poll, "", nil, &r); err != nil {
			return "", "", err
		}
		switch r.State {
		case "approved":
			if r.Key == "" {
				return "", "", errors.New("Workshop said yes but sent no key")
			}
			return r.Caller, r.Key, nil
		case "denied":
			return "", "", errors.New("Workshop's owner said no")
		case "gone":
			return "", "", fmt.Errorf("the ask ran out: %s", r.Why)
		}
		select {
		case <-ctx.Done():
			return "", "", errors.New("stopped waiting; the ask runs out by itself in 10 minutes")
		case <-time.After(every):
		}
	}
}

// DefaultName is a caller name for this machine: studiocli_<host>.
func DefaultName() string {
	h, _ := os.Hostname()
	h = strings.Trim(regexp.MustCompile(`[^a-z0-9]+`).ReplaceAllString(strings.ToLower(h), "_"), "_")
	n := "studiocli"
	if h != "" {
		n += "_" + h
	}
	if len(n) > 32 {
		n = strings.TrimRight(n[:32], "_")
	}
	return n
}

// AgentLimits is what Studio-cli asks for; the owner can change it before saying Yes.
const AgentLimits = "cpus=4,memory_mb=8192,runs=3,workspaces=2,hours=48,minutes=120,network=on"
