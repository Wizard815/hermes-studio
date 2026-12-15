// Package runs is a client for the house's run gateway (run-gateway/1): the
// same small /v1/runs API in A.U.T.O, T.I.T.A.N, Overseer and Workshop. An
// app hands out named ops; Studio-cli starts one, follows it and reads the
// result. It never answers an app's Yes or No: that stays with the person,
// on the app's own page.
package runs

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strings"
	"time"
)

// App is one app's gateway.
type App struct {
	Name string
	URL  string // the app's address, without /v1
	Key  string
	From string // where the entry came from, for lists
	HTTP *http.Client
}

// Arg is one argument of an op. Every argument is a string.
type Arg struct {
	Name     string `json:"name"`
	Title    string `json:"title"`
	Required bool   `json:"required,omitempty"`
}

// Op is something the app lets this key start.
type Op struct {
	Name    string `json:"name"`
	Title   string `json:"title"`
	Changes bool   `json:"changes"`
	Args    []Arg  `json:"args,omitempty"`
}

// Ops is GET /v1/ops.
type Ops struct {
	Contract string `json:"contract"`
	App      string `json:"app"`
	Caller   struct {
		Name   string   `json:"name"`
		Scopes []string `json:"scopes"`
	} `json:"caller"`
	Ops []Op `json:"ops"`
}

// Run is one run as the app reports it.
type Run struct {
	ID      string            `json:"run_id"`
	App     string            `json:"app"`
	Op      string            `json:"op"`
	Args    map[string]string `json:"args,omitempty"`
	Changes bool              `json:"changes"`
	Status  string            `json:"status"`
	Output  string            `json:"output,omitempty"`
	Error   *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error,omitempty"`
	Approval *struct {
		Text  string `json:"text"`
		Where string `json:"where"`
	} `json:"approval,omitempty"`
	Created int64 `json:"created_at"`
	Updated int64 `json:"updated_at"`
}

// Done says whether the run has ended.
func (r Run) Done() bool {
	switch r.Status {
	case "completed", "failed", "cancelled", "interrupted":
		return true
	}
	return false
}

// Waiting says whether the run waits for a person's Yes in the app.
func (r Run) Waiting() bool { return r.Status == "waiting_for_approval" }

var plain = regexp.MustCompile(`[^A-Za-z0-9 ._@-]`)

// By is how this machine names itself to the apps.
func By() string {
	host, _ := os.Hostname()
	return plain.ReplaceAllString("studio-cli@"+host, "")
}

func (a *App) call(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(a.URL, "/")+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+a.Key)
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	hc := a.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 30 * time.Second}
	}
	res, err := hc.Do(req)
	if err != nil {
		return fmt.Errorf("%s isn't answering at %s (%v). Check the address and that its container is running", a.Name, a.URL, err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if res.StatusCode >= 300 {
		var e struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(raw, &e)
		switch {
		case res.StatusCode == http.StatusNotFound && e.Error.Code == "":
			return fmt.Errorf("%s has no run gateway at %s (404). It is off until the app has a key for this caller", a.Name, a.URL)
		case res.StatusCode == http.StatusUnauthorized:
			return fmt.Errorf("%s refused the key. Check it matches the app's gateway key for this caller", a.Name)
		case e.Error.Message != "":
			return fmt.Errorf("%s: %s (%s)", a.Name, e.Error.Message, e.Error.Code)
		}
		return fmt.Errorf("%s answered %d", a.Name, res.StatusCode)
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("%s answered something that is not a run gateway answer", a.Name)
	}
	return nil
}

// Ops lists what this key may start.
func (a *App) Ops(ctx context.Context) (Ops, error) {
	var o Ops
	err := a.call(ctx, "GET", "/v1/ops", nil, &o)
	return o, err
}

// Op finds one op by name.
func (a *App) Op(ctx context.Context, name string) (Op, error) {
	o, err := a.Ops(ctx)
	if err != nil {
		return Op{}, err
	}
	var names []string
	for _, op := range o.Ops {
		if op.Name == name {
			return op, nil
		}
		names = append(names, op.Name)
	}
	return Op{}, fmt.Errorf("%s has no op %q. It has: %s", a.Name, name, strings.Join(names, ", "))
}

// Start starts a run.
func (a *App) Start(ctx context.Context, op string, args map[string]string, note string) (Run, error) {
	var r Run
	if args == nil {
		args = map[string]string{}
	}
	err := a.call(ctx, "POST", "/v1/runs", map[string]any{"op": op, "args": args, "note": note, "by": By()}, &r)
	return r, err
}

// Get polls a run.
func (a *App) Get(ctx context.Context, id string) (Run, error) {
	var r Run
	err := a.call(ctx, "GET", "/v1/runs/"+url.PathEscape(id), nil, &r)
	return r, err
}

// List is this key's recent runs.
func (a *App) List(ctx context.Context) ([]Run, error) {
	var o struct {
		Runs []Run `json:"runs"`
	}
	err := a.call(ctx, "GET", "/v1/runs", nil, &o)
	return o.Runs, err
}

// Stop stops a run, or takes back one that waits for a Yes.
func (a *App) Stop(ctx context.Context, id string) (Run, error) {
	var r Run
	err := a.call(ctx, "POST", "/v1/runs/"+url.PathEscape(id)+"/stop", struct{}{}, &r)
	return r, err
}

// Wait polls a run until it ends, waits for a Yes, or the time is up.
func (a *App) Wait(ctx context.Context, id string, d time.Duration) (Run, error) {
	deadline := time.Now().Add(d)
	step := 300 * time.Millisecond
	for {
		r, err := a.Get(ctx, id)
		if err != nil || r.Done() || r.Waiting() || !time.Now().Before(deadline) {
			return r, err
		}
		select {
		case <-ctx.Done():
			return r, ctx.Err()
		case <-time.After(step):
		}
		if step < 2*time.Second {
			step *= 2
		}
	}
}

// Text is a run in words for the model and the person.
func (r Run) Text() string {
	var b strings.Builder
	fmt.Fprintf(&b, "run %s (%s %s): %s", r.ID, r.App, r.Op, r.Status)
	if r.Waiting() {
		b.WriteString("\nIt waits for the person's Yes in the app")
		if r.Approval != nil {
			if r.Approval.Text != "" {
				b.WriteString(": " + r.Approval.Text)
			}
			if r.Approval.Where != "" {
				b.WriteString("\nWhere to answer: " + r.Approval.Where)
			}
		}
		b.WriteString("\nStudio-cli can't answer it. Tell the person, and read the run again later.")
	}
	if r.Error != nil {
		fmt.Fprintf(&b, "\nerror: %s (%s)", r.Error.Message, r.Error.Code)
	}
	if r.Output != "" {
		b.WriteString("\n" + r.Output)
	}
	return b.String()
}

// FromEnv finds gateways named in the environment:
// STUDIO_CLI_RUNS_<NAME>_URL and STUDIO_CLI_RUNS_<NAME>_KEY.
func FromEnv(environ []string) map[string]*App {
	const pre, suf = "STUDIO_CLI_RUNS_", "_URL"
	out := map[string]*App{}
	env := map[string]string{}
	for _, kv := range environ {
		if k, v, ok := strings.Cut(kv, "="); ok {
			env[k] = v
		}
	}
	for k, v := range env {
		if !strings.HasPrefix(k, pre) || !strings.HasSuffix(k, suf) || strings.TrimSpace(v) == "" {
			continue
		}
		mid := strings.TrimSuffix(strings.TrimPrefix(k, pre), suf)
		name := strings.ToLower(strings.ReplaceAll(mid, "_", "-"))
		if name == "" {
			continue
		}
		out[name] = &App{Name: name, URL: strings.TrimRight(strings.TrimSpace(v), "/"), Key: env[pre+mid+"_KEY"], From: k}
	}
	return out
}

// Names is the apps' names in order.
func Names(apps map[string]*App) []string {
	names := make([]string, 0, len(apps))
	for n := range apps {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}
