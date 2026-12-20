// Package prompts is the spot for add-on system prompts: Markdown files in
// <home>/prompts that are added to every chat's system prompt, after
// Studio-cli's own and before the project's AGENTS.md. One file per topic
// (a house, a team, a way of working); each can be turned off by name.
package prompts

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// MaxBytes is the most one add-on may hold, and the most all of them together add to a prompt.
const MaxBytes = 24000

// sourceMark is the first line of an add-on fetched from an address, so `update` can fetch it again.
const sourceMark = "<!-- studio-cli source: "

// Prompt is one add-on prompt.
type Prompt struct {
	Name   string // the file name without .md
	Path   string
	Source string // the https address it came from, or ""
	On     bool
	Bytes  int
}

// Dir is where add-on prompts live.
func Dir(home string) string { return filepath.Join(home, "prompts") }

var nameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,47}$`)

// CleanName makes a safe file name from what was given ("Homelab Stack.md" -> "homelab-stack").
func CleanName(s string) (string, error) {
	s = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(s)), ".md")
	s = strings.Join(strings.FieldsFunc(s, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '.' || r == '_' || r == '-')
	}), "-")
	s = strings.Trim(s, ".-_")
	if !nameRe.MatchString(s) {
		return "", errors.New("a prompt's name is letters, digits, dots, dashes or underscores (at most 48)")
	}
	return s, nil
}

// List reads the add-on prompts, sorted by name. off names the ones turned off.
func List(home string, off []string) []Prompt {
	entries, err := os.ReadDir(Dir(home))
	if err != nil {
		return nil
	}
	isOff := map[string]bool{}
	for _, n := range off {
		isOff[n] = true
	}
	var out []Prompt
	for _, e := range entries {
		n := e.Name()
		if e.IsDir() || !strings.HasSuffix(n, ".md") || strings.HasPrefix(n, ".") {
			continue
		}
		path := filepath.Join(Dir(home), n)
		info, err := os.Stat(path) // follows a link: a prompt may be a link to a checked-out wiki file
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		name := strings.TrimSuffix(n, ".md")
		p := Prompt{Name: name, Path: path, On: !isOff[name], Bytes: int(info.Size())}
		if raw, err := readCapped(path); err == nil {
			p.Source = source(raw)
		}
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func readCapped(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, MaxBytes+1))
	return string(raw), err
}

func source(raw string) string {
	first, _, _ := strings.Cut(raw, "\n")
	if strings.HasPrefix(first, sourceMark) && strings.HasSuffix(strings.TrimSpace(first), "-->") {
		return strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(first), sourceMark), "-->"))
	}
	return ""
}

// Text is the add-on part of the system prompt: every prompt that is on, under its name.
func Text(home string, off []string) string {
	var b strings.Builder
	for _, p := range List(home, off) {
		if !p.On {
			continue
		}
		raw, err := readCapped(p.Path)
		if err != nil {
			continue
		}
		if s := source(raw); s != "" {
			_, raw, _ = strings.Cut(raw, "\n")
		}
		body := strings.TrimSpace(raw)
		if body == "" {
			continue
		}
		if len(body) > MaxBytes {
			body = body[:MaxBytes] + "\n[… cut here: the file is longer than Studio-cli adds]"
		}
		if b.Len()+len(body) > MaxBytes {
			fmt.Fprintf(&b, "\n## %s\n\n[left out: the add-on prompts together are longer than %d bytes. Read %s if you need it.]\n", p.Name, MaxBytes, p.Path)
			continue
		}
		fmt.Fprintf(&b, "\n## %s\n\n%s\n", p.Name, body)
	}
	return b.String()
}

// Add copies a file, or fetches an https address, into the prompts folder.
// name may be empty: the file's own name is used.
func Add(ctx context.Context, home, from, name string) (Prompt, error) {
	var body, src string
	if strings.HasPrefix(from, "https://") || strings.HasPrefix(from, "http://") {
		text, err := fetch(ctx, from)
		if err != nil {
			return Prompt{}, err
		}
		body, src = text, from
		if name == "" {
			u, _ := url.Parse(from)
			name = filepath.Base(u.Path)
		}
	} else {
		raw, err := readCapped(from)
		if err != nil {
			return Prompt{}, fmt.Errorf("can't read %s: %v", from, err)
		}
		body = raw
		if name == "" {
			name = filepath.Base(from)
		}
	}
	if len(body) > MaxBytes {
		return Prompt{}, fmt.Errorf("%s is longer than %d bytes; an add-on prompt should be a page, not a book", from, MaxBytes)
	}
	n, err := CleanName(name)
	if err != nil {
		return Prompt{}, err
	}
	if err := os.MkdirAll(Dir(home), 0o700); err != nil {
		return Prompt{}, err
	}
	out := strings.TrimLeft(body, "\n")
	if s := source(out); s != "" { // a copied file keeps its own source line
		src = s
		_, out, _ = strings.Cut(out, "\n")
	}
	if src != "" {
		out = sourceMark + src + " -->\n" + out
	}
	path := filepath.Join(Dir(home), n+".md")
	if err := os.WriteFile(path, []byte(out), 0o600); err != nil {
		return Prompt{}, err
	}
	return Prompt{Name: n, Path: path, Source: src, On: true, Bytes: len(out)}, nil
}

// Update fetches an add-on prompt again from where it came from.
func Update(ctx context.Context, home, name string) (Prompt, error) {
	for _, p := range List(home, nil) {
		if p.Name != name {
			continue
		}
		if p.Source == "" {
			return Prompt{}, fmt.Errorf("%s was copied from a file, not fetched; add it again to change it, or edit %s", name, p.Path)
		}
		return Add(ctx, home, p.Source, name)
	}
	return Prompt{}, fmt.Errorf("there is no add-on prompt named %s (studio-cli prompts lists them)", name)
}

// Remove deletes an add-on prompt.
func Remove(home, name string) error {
	n, err := CleanName(name)
	if err != nil {
		return err
	}
	path := filepath.Join(Dir(home), n+".md")
	if _, err := os.Lstat(path); err != nil {
		return fmt.Errorf("there is no add-on prompt named %s", n)
	}
	return os.Remove(path)
}

func fetch(ctx context.Context, addr string) (string, error) {
	u, err := url.Parse(addr)
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("%s is not an address", addr)
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && isLocal(u.Hostname())) {
		return "", errors.New("fetch add-on prompts over https (http only from this machine)")
	}
	if u.User != nil {
		return "", errors.New("put no user name or password in the address")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, addr, nil)
	if err != nil {
		return "", err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("couldn't fetch %s: %v", addr, err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("%s answered %s. For a GitHub file use its raw address (raw.githubusercontent.com/...)", addr, res.Status)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, MaxBytes+1))
	if err != nil {
		return "", err
	}
	if len(raw) > MaxBytes {
		return "", fmt.Errorf("%s is longer than %d bytes", addr, MaxBytes)
	}
	text := string(raw)
	if strings.Contains(strings.ToLower(text[:min(len(text), 512)]), "<html") {
		return "", fmt.Errorf("%s sent a web page, not a Markdown file. For a GitHub file use its raw address", addr)
	}
	return text, nil
}

func isLocal(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}
