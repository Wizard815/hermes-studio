package agent

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/runs"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/tools"
)

// fakeGateway speaks run-gateway/1 with two ops: board (a look) and fix (waits for a Yes).
func fakeRunGateway(t *testing.T, key string) (*httptest.Server, *[]map[string]any) {
	t.Helper()
	var mu sync.Mutex
	started := []map[string]any{}
	mux := http.NewServeMux()
	auth := func(w http.ResponseWriter, r *http.Request) bool {
		if r.Header.Get("Authorization") != "Bearer "+key {
			w.WriteHeader(401)
			_, _ = w.Write([]byte(`{"error":{"code":"unauthorized","message":"no"}}`))
			return false
		}
		return true
	}
	mux.HandleFunc("/v1/ops", func(w http.ResponseWriter, r *http.Request) {
		if !auth(w, r) {
			return
		}
		_, _ = w.Write([]byte(`{"contract":"run-gateway/1","app":"titan","caller":{"name":"studio-cli","scopes":["read","run"]},"ops":[{"name":"board","title":"The status board"},{"name":"fix","title":"Run a named fix","changes":true,"args":[{"name":"service","title":"which service","required":true}]}]}`))
	})
	mux.HandleFunc("/v1/runs", func(w http.ResponseWriter, r *http.Request) {
		if !auth(w, r) {
			return
		}
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		mu.Lock()
		started = append(started, req)
		mu.Unlock()
		w.WriteHeader(202)
		if req["op"] == "fix" {
			_, _ = w.Write([]byte(`{"run_id":"run_2","app":"titan","op":"fix","changes":true,"status":"waiting_for_approval","approval":{"text":"Restart plex","where":"http://titan/"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"run_id":"run_1","app":"titan","op":"board","status":"completed","output":"plex: up\nsonarr: down"}`))
	})
	mux.HandleFunc("/v1/runs/run_2/approval", func(w http.ResponseWriter, r *http.Request) {
		t.Error("Studio-cli must never answer an app's Yes")
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv, &started
}

func TestAgent_RunsLookStartAndTheAppsYes(t *testing.T) {
	srv, started := fakeRunGateway(t, "k-123456789012345678901234")
	apps := map[string]*runs.App{"titan": {Name: "titan", URL: srv.URL, Key: "k-123456789012345678901234", From: "STUDIO_CLI_RUNS_TITAN_URL"}}
	ctx := context.Background()

	out, err := RunsDo(ctx, apps, "ops", "", "", nil, "", "", 0)
	if err != nil || !strings.Contains(out, "board  [look]") || !strings.Contains(out, "fix  [start, changes something]") || !strings.Contains(out, "service (required)") {
		t.Fatalf("ops: %v\n%s", err, out)
	}
	out, err = RunsDo(ctx, apps, "look", "titan", "board", nil, "", "", 0)
	if err != nil || !strings.Contains(out, "sonarr: down") {
		t.Fatalf("look: %v\n%s", err, out)
	}
	// A changing op is never a look, whatever the model calls it.
	if _, err = RunsDo(ctx, apps, "look", "titan", "fix", map[string]string{"service": "plex"}, "", "", 0); err == nil || !strings.Contains(err.Error(), "changes something") {
		t.Fatalf("look on a changing op: %v", err)
	}
	if len(*started) != 1 {
		t.Fatalf("the refused look still reached the app: %v", *started)
	}
	if _, err = RunsDo(ctx, apps, "start", "titan", "fix", map[string]string{"service": "plex"}, "", "", 0); err == nil || !strings.Contains(err.Error(), "note") {
		t.Fatalf("start without a note: %v", err)
	}
	out, err = RunsDo(ctx, apps, "start", "titan", "fix", map[string]string{"service": "plex"}, "plex is down", "", 0)
	if err != nil || !strings.Contains(out, "waiting_for_approval") || !strings.Contains(out, "http://titan/") || !strings.Contains(out, "can't answer") {
		t.Fatalf("start: %v\n%s", err, out)
	}
	last := (*started)[len(*started)-1]
	if last["note"] != "plex is down" || !strings.HasPrefix(last["by"].(string), "studio-cli@") {
		t.Fatalf("what the app was told: %v", last)
	}
	if _, err = RunsDo(ctx, apps, "look", "nas", "board", nil, "", "", 0); err == nil || !strings.Contains(err.Error(), "titan") {
		t.Fatalf("unknown app: %v", err)
	}
	apps["titan"].Key = "wrong"
	if _, err = RunsDo(ctx, apps, "look", "titan", "board", nil, "", "", 0); err == nil || !strings.Contains(err.Error(), "refused the key") {
		t.Fatalf("wrong key: %v", err)
	}
	apps["titan"].Key = ""
	if _, err = RunsDo(ctx, apps, "look", "titan", "board", nil, "", "", 0); err == nil || !strings.Contains(err.Error(), "STUDIO_CLI_RUNS_TITAN_KEY") {
		t.Fatalf("no key: %v", err)
	}
}

func TestAgent_RunsLooksAreFreeAndStartsAreAsked(t *testing.T) {
	tool := &tools.Tool{Kind: tools.KindMCP}
	tool.Def.Name = "runs"
	for mode, want := range map[string]string{ModeAsk: Ask, ModeLite: Ask, ModeEdits: Ask} {
		p := NewPolicy(mode, nil, nil)
		for _, action := range []string{"ops", "look", "get", "list"} {
			if d := p.Decide(tool, json.RawMessage(`{"action":"`+action+`","app":"titan","op":"board"}`), "/w"); d.Verdict != Allow {
				t.Errorf("%s %s: %v, want allow", mode, action, d.Verdict)
			}
		}
		for _, action := range []string{"start", "stop"} {
			if d := p.Decide(tool, json.RawMessage(`{"action":"`+action+`","app":"titan","op":"fix"}`), "/w"); d.Verdict != want {
				t.Errorf("%s %s: %v, want %v", mode, action, d.Verdict, want)
			}
		}
	}
	if d := NewPolicy(ModePlan, nil, nil).Decide(tool, json.RawMessage(`{"action":"start","app":"titan","op":"fix"}`), "/w"); d.Verdict == Allow {
		t.Error("plan mode started a run")
	}
	if got := MCPSubject("runs", json.RawMessage(`{"action":"start","app":"Titan","op":"fix"}`)); got != "runs:start:titan/fix" {
		t.Errorf("subject %q", got)
	}
}

func TestRuns_FromEnv(t *testing.T) {
	apps := runs.FromEnv([]string{"STUDIO_CLI_RUNS_AUTO_URL=http://auto:8150/", "STUDIO_CLI_RUNS_AUTO_KEY=abc", "STUDIO_CLI_RUNS_MY_APP_URL=http://x", "STUDIO_CLI_RUNS_EMPTY_URL= ", "OTHER=1"})
	if len(apps) != 2 || apps["auto"].URL != "http://auto:8150" || apps["auto"].Key != "abc" || apps["my-app"].Key != "" {
		t.Fatalf("%+v", apps)
	}
}
