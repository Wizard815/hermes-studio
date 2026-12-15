package ui

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

// savedContext is /ctx: Argos keeps a chat's prompt cache under a name
// (the same saves Hermes Studio's /ctx makes).
func (r *REPL) savedContext(rest string) {
	a := r.A
	say := func(format string, args ...any) { fmt.Fprintf(r.Out, format+"\n", args...) }
	base := a.Cfg.ArgosURL
	if base == "" {
		say("%s", r.red("Saved contexts need Argos. Set ARGOS_URL (or argos_url in the config)."))
		return
	}
	action, name, _ := strings.Cut(rest, " ")
	name = strings.TrimSpace(name)
	first := ""
	for _, m := range a.Messages {
		if m.Role == "user" {
			first = m.Text()
			break
		}
	}
	if name == "" {
		name = "cli-" + a.Meta.ID
	}
	do := func(method, path string, body any) (map[string]any, error) {
		var rd io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rd = bytes.NewReader(b)
		}
		req, err := http.NewRequest(method, strings.TrimRight(base, "/")+path, rd)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		if k := os.Getenv("ARGOS_API_KEY"); k != "" {
			req.Header.Set("Authorization", "Bearer "+k)
		} else if a.Client.Key != "" {
			req.Header.Set("Authorization", "Bearer "+a.Client.Key)
		}
		res, err := (&http.Client{Timeout: 3 * time.Minute}).Do(req)
		if err != nil {
			return nil, fmt.Errorf("Argos isn't answering at %s (%v)", base, err)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
		var out map[string]any
		_ = json.Unmarshal(raw, &out)
		if res.StatusCode >= 300 {
			msg := strings.TrimSpace(string(raw))
			if e, ok := out["error"].(string); ok {
				msg = e
			}
			return nil, fmt.Errorf("Argos said %d: %s", res.StatusCode, msg)
		}
		return out, nil
	}
	switch action {
	case "list", "":
		out, err := do("GET", "/api/ctx", nil)
		if err != nil {
			say("%s", r.red(err.Error()))
			return
		}
		list, _ := out["contexts"].([]any)
		if len(list) == 0 {
			say("No saved contexts. /ctx save [name] makes one from this chat.")
		}
		for _, c := range list {
			m, _ := c.(map[string]any)
			say("  %v  %s", m["name"], r.dim(fmt.Sprintf("%v %v", m["model"], m["chat"])))
		}
	case "save":
		if first == "" {
			say("Nothing to save yet: send a message first.")
			return
		}
		if _, err := do("POST", "/api/ctx/save", map[string]any{"name": name, "model": a.Model, "match": first, "chat": a.Meta.Title}); err != nil {
			say("%s", r.red(err.Error()))
			return
		}
		say("Saved this chat's context as %s.", name)
	case "restore", "load":
		if _, err := do("POST", "/api/ctx/restore", map[string]any{"name": name, "if_needed": true, "match": first}); err != nil {
			say("%s", r.red(err.Error()))
			return
		}
		say("Loaded %s. The next message won't re-read the chat.", name)
	case "delete":
		if _, err := do("DELETE", "/api/ctx/"+name, nil); err != nil {
			say("%s", r.red(err.Error()))
			return
		}
		say("Forgot %s.", name)
	default:
		say("Usage: /ctx list | save [name] | restore [name] | delete name")
	}
}
