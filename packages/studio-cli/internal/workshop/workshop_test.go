package workshop

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestWorkshop_PairWaitsForTheYesThenGivesTheKey(t *testing.T) {
	var polls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == "POST" && r.URL.Path == "/api/pair":
			var in map[string]string
			_ = json.NewDecoder(r.Body).Decode(&in)
			if in["name"] != "studiocli_orb" || !strings.Contains(in["limits"], "workspaces=2") {
				w.WriteHeader(400)
				return
			}
			_, _ = w.Write([]byte(`{"code":"K7Q2PX","poll":"p1","expires":1}`))
		case r.URL.Path == "/api/pair/p1":
			if polls.Add(1) < 3 {
				_, _ = w.Write([]byte(`{"state":"waiting","code":"K7Q2PX"}`))
				return
			}
			_, _ = w.Write([]byte(`{"state":"approved","caller":"studiocli_orb","key":"wks_abc"}`))
		case r.URL.Path == "/api/limits":
			if r.Header.Get("Authorization") != "Bearer wks_abc" {
				w.WriteHeader(401)
				return
			}
			_, _ = w.Write([]byte(`{"caller":"studiocli_orb","limits":{"cpus":4,"memory_mb":8192,"runs":3,"workspaces":2,"minutes":120,"network":true}}`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	c := Client{URL: srv.URL}
	ask, err := c.Pair(context.Background(), "studiocli_orb", "Studio-cli test", AgentLimits)
	if err != nil || ask.Code != "K7Q2PX" {
		t.Fatalf("pair: %+v %v", ask, err)
	}
	caller, key, err := c.Wait(context.Background(), ask, time.Millisecond)
	if err != nil || caller != "studiocli_orb" || key != "wks_abc" || polls.Load() != 3 {
		t.Fatalf("wait: %q %q %v (%d polls)", caller, key, err, polls.Load())
	}
	l, err := c.Check(context.Background(), key)
	if err != nil || !strings.Contains(l.Line(), "caller studiocli_orb: 4 CPU") {
		t.Fatalf("check: %+v %v", l, err)
	}
	if _, err := c.Check(context.Background(), "wrong"); err == nil || !strings.Contains(err.Error(), "refused the key") {
		t.Fatalf("a wrong key must say so: %v", err)
	}
}

func TestWorkshop_NoAndOldWorkshopSayWhy(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/pair/p1" {
			_, _ = w.Write([]byte(`{"state":"denied"}`))
			return
		}
		w.WriteHeader(404)
	}))
	defer srv.Close()
	c := Client{URL: srv.URL}
	if _, err := c.Pair(context.Background(), "x1", "", ""); err == nil || !strings.Contains(err.Error(), "too old") {
		t.Fatalf("an old Workshop: %v", err)
	}
	if _, _, err := c.Wait(context.Background(), Ask{Poll: "p1"}, time.Millisecond); err == nil || !strings.Contains(err.Error(), "said no") {
		t.Fatalf("a No: %v", err)
	}
	if n := DefaultName(); !strings.HasPrefix(n, "studiocli") || len(n) > 32 || strings.ContainsAny(n, "-. ") {
		t.Fatalf("name %q", n)
	}
}
