package agent

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
)

// Meta is the first line of a session file.
type Meta struct {
	ID      string    `json:"id"`
	Cwd     string    `json:"cwd"`
	Model   string    `json:"model"`
	Title   string    `json:"title"`
	Created time.Time `json:"created"`
	Updated time.Time `json:"updated"`
	Tokens  int       `json:"tokens,omitempty"`
}

// Store keeps chats as JSON-lines files under <home>/sessions.
type Store struct{ Dir string }

// NewID makes a session id.
func NewID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return time.Now().Format("20060102-150405") + "-" + hex.EncodeToString(b)
}

func (s Store) path(id string) string { return filepath.Join(s.Dir, filepath.Base(id)+".jsonl") }

// Save writes the whole chat (it can shrink when the chat is compacted).
func (s Store) Save(meta Meta, msgs []llm.Message) error {
	if s.Dir == "" {
		return nil
	}
	if err := os.MkdirAll(s.Dir, 0o700); err != nil {
		return err
	}
	tmp := s.path(meta.ID) + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	w := bufio.NewWriter(f)
	enc := json.NewEncoder(w)
	meta.Updated = time.Now()
	if err := enc.Encode(meta); err != nil {
		f.Close()
		return err
	}
	for _, m := range msgs {
		if err := enc.Encode(m); err != nil {
			f.Close()
			return err
		}
	}
	if err := w.Flush(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, s.path(meta.ID))
}

// Load reads one chat.
func (s Store) Load(id string) (Meta, []llm.Message, error) {
	var meta Meta
	f, err := os.Open(s.path(id))
	if err != nil {
		return meta, nil, fmt.Errorf("no saved chat %q. `studio-cli sessions` lists them", id)
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 1<<20), 256<<20)
	var msgs []llm.Message
	first := true
	for sc.Scan() {
		if first {
			first = false
			if err := json.Unmarshal(sc.Bytes(), &meta); err != nil {
				return meta, nil, fmt.Errorf("saved chat %q is damaged", id)
			}
			continue
		}
		var m llm.Message
		if err := json.Unmarshal(sc.Bytes(), &m); err != nil {
			return meta, nil, fmt.Errorf("saved chat %q is damaged", id)
		}
		msgs = append(msgs, m)
	}
	return meta, msgs, sc.Err()
}

// List returns saved chats, newest first; cwd "" means every folder.
func (s Store) List(cwd string) []Meta {
	entries, _ := os.ReadDir(s.Dir)
	var out []Meta
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".jsonl") {
			continue
		}
		f, err := os.Open(filepath.Join(s.Dir, e.Name()))
		if err != nil {
			continue
		}
		r := bufio.NewReaderSize(f, 64*1024)
		line, _ := r.ReadBytes('\n')
		f.Close()
		var m Meta
		if json.Unmarshal(line, &m) != nil || m.ID == "" {
			continue
		}
		if cwd == "" || m.Cwd == cwd {
			out = append(out, m)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Updated.After(out[j].Updated) })
	return out
}
