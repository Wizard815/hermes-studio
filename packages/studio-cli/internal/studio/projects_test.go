package studio

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func fakeProjects(t *testing.T, got *[]string) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		*got = append(*got, r.Method+" "+r.URL.Path+" "+string(raw))
		switch {
		case r.Header.Get("Authorization") == "Bearer member":
			w.WriteHeader(403)
			fmt.Fprint(w, `{"error":"Forbidden"}`)
		case r.URL.Path == "/api/studio/projects":
			fmt.Fprint(w, `{"projects":[{"id":"p1","name":"Homelab","coordinatorSessionId":"s1","counts":{"needsYou":1,"working":2,"done":0}},{"id":"p2","name":"Truck","coordinatorSessionId":""}]}`)
		case r.URL.Path == "/api/studio/peers":
			fmt.Fprint(w, `{"self":{},"peers":[{"id":"hwui_b","label":"Codebox","approved":true},{"id":"hwui_c","label":"Laptop","approved":false}]}`)
		case r.URL.Path == "/api/studio/peers/hwui_b/projects":
			fmt.Fprint(w, `{"projects":[{"id":"q9","name":"Argos tests","counts":{"working":1}}]}`)
		case r.Method == "POST" && r.URL.Path == "/api/studio/projects/p2/message":
			w.WriteHeader(409)
			fmt.Fprint(w, `{"error":"This project has no coordinator chat"}`)
		case r.Method == "POST" && (r.URL.Path == "/api/studio/projects/Homelab/message" || r.URL.Path == "/api/studio/peers/hwui_b/projects/q9/message"):
			fmt.Fprint(w, `{"queued":true}`)
		default:
			w.WriteHeader(404)
			fmt.Fprint(w, `{"error":"Not found"}`)
		}
	}))
}

func TestStudio_ProjectsListsHereAndPairedStudios(t *testing.T) {
	var got []string
	srv := fakeProjects(t, &got)
	defer srv.Close()
	out, err := New(srv.URL, "admin").Projects(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"p1  Homelab  [coordinator, 1 need you, 2 working]", "p2  Truck  [no coordinator chat]", `"Codebox"`, "q9@Codebox  Argos tests  [1 working]"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in:\n%s", want, out)
		}
	}
	// A Studio that is paired but not approved is not asked for anything.
	if strings.Contains(out, "Laptop") || strings.Contains(strings.Join(got, "\n"), "hwui_c") {
		t.Errorf("the unapproved Studio was used:\n%s\n%v", out, got)
	}
}

func TestStudio_TellGoesToTheRightCoordinator(t *testing.T) {
	var got []string
	srv := fakeProjects(t, &got)
	defer srv.Close()
	ctx := context.Background()
	c := New(srv.URL, "admin")
	c.Name = "studio-cli@box"

	out, err := c.Tell(ctx, "Homelab", "the fan test passed")
	if err != nil || !strings.Contains(out, "not here") {
		t.Fatalf("here: %q %v", out, err)
	}
	var body map[string]string
	last := got[len(got)-1]
	_ = json.Unmarshal([]byte(last[strings.Index(last, "{"):]), &body)
	if body["app"] != "Studio-cli (studio-cli@box)" || body["text"] != "the fan test passed" {
		t.Errorf("body: %v", body)
	}

	if out, err := c.Tell(ctx, "q9@codebox", "rerun it"); err != nil || !strings.Contains(out, `"Codebox"`) {
		t.Fatalf("paired: %q %v", out, err)
	}
	if last := got[len(got)-1]; !strings.HasPrefix(last, "POST /api/studio/peers/hwui_b/projects/q9/message") {
		t.Errorf("paired call: %s", last)
	}

	for project, want := range map[string]string{"q9@Laptop": "not approved", "q9@Nowhere": "no paired Studio", "p2": "no coordinator chat", "": "needs a project"} {
		if _, err := c.Tell(ctx, project, "hi"); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: want %q, got %v", project, want, err)
		}
	}
	if _, err := c.Tell(ctx, "Homelab", strings.Repeat("x", 4001)); err == nil || !strings.Contains(err.Error(), "4000") {
		t.Errorf("long: %v", err)
	}
	if _, err := New(srv.URL, "member").Tell(ctx, "Homelab", "hi"); err == nil || !strings.Contains(err.Error(), "super admin") {
		t.Errorf("member: %v", err)
	}
}
