package studio

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestStudio_ErrorsSayWhatToDo(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Header.Get("Authorization") != "Bearer good":
			w.WriteHeader(401)
			fmt.Fprint(w, `{"error":"Unauthorized"}`)
		case strings.HasSuffix(r.URL.Path, "/ask"):
			// A Studio from before outside senders were added.
			w.WriteHeader(404)
			fmt.Fprint(w, `{"error":"No chat client:studio-cli@box"}`)
		case strings.HasSuffix(r.URL.Path, "/list"):
			fmt.Fprint(w, `<html>a login page</html>`)
		}
	}))
	defer srv.Close()
	ctx := context.Background()
	if _, err := New(srv.URL, "bad").Chats(ctx, "", 0); err == nil || !strings.Contains(err.Error(), "refused the token") {
		t.Fatalf("401: %v", err)
	}
	if _, err := New(srv.URL, "good").Ask(ctx, "c1", "hello", 0); err == nil || !strings.Contains(err.Error(), "too old") {
		t.Fatalf("old Studio: %v", err)
	}
	if _, err := New(srv.URL, "good").Chats(ctx, "", 0); err == nil || !strings.Contains(err.Error(), "not JSON") {
		t.Fatalf("not Studio: %v", err)
	}
	srv.Close()
	if _, err := New(srv.URL, "good").Chats(ctx, "", 0); err == nil || !strings.Contains(err.Error(), "isn't answering") || strings.Contains(err.Error(), "good") {
		t.Fatalf("down: %v", err)
	}
}

func TestStudio_NameIsPlain(t *testing.T) {
	c := New("http://x/", "t")
	if c.URL != "http://x" || !strings.HasPrefix(c.from(), "client:studio-cli@") || plain.MatchString(c.Name) {
		t.Fatalf("%q %q", c.URL, c.from())
	}
}
