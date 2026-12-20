package workshop

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWorkshop_CheckSaysWhoTheKeyIs(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/limits" || r.Header.Get("Authorization") != "Bearer wks_abc" {
			w.WriteHeader(401)
			return
		}
		_, _ = w.Write([]byte(`{"caller":"api","limits":{"cpus":4,"memory_mb":8192,"runs":3,"workspaces":2,"minutes":120,"network":true}}`))
	}))
	defer srv.Close()
	c := Client{URL: srv.URL}
	l, err := c.Check(context.Background(), "wks_abc")
	if err != nil || !strings.Contains(l.Line(), "caller api: 4 CPU") {
		t.Fatalf("check: %+v %v", l, err)
	}
	if _, err := c.Check(context.Background(), "wrong"); err == nil || !strings.Contains(err.Error(), "refused the key") {
		t.Fatalf("a wrong key must say so: %v", err)
	}
	if _, err := c.Check(context.Background(), ""); err == nil || !strings.Contains(err.Error(), "API key") {
		t.Fatalf("no key must say where to get one: %v", err)
	}
}
