// Package tools holds the tools the model can call. Bash is the main one;
// the rest are small helpers around it.
package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/vault"
)

// Kinds decide what needs Wizard's Yes (see agent/permission.go).
const (
	KindRead = "read" // looks only
	KindEdit = "edit" // changes files
	KindExec = "exec" // runs a shell command
	KindNet  = "net"  // fetches from the network
	KindMCP  = "mcp"  // a tool on an MCP server
	KindSelf = "self" // only touches the chat (todo, sub-task)
)

// Result is what a tool gives back to the model.
type Result struct {
	Text    string
	Images  []string // data: URLs
	IsError bool
}

// Errorf makes a failed result.
func Errorf(format string, a ...any) Result {
	return Result{Text: fmt.Sprintf(format, a...), IsError: true}
}

// Tool is one callable tool.
type Tool struct {
	Def  llm.ToolDef
	Kind string
	// Summary is the one line shown on screen and in permission questions.
	Summary func(args json.RawMessage) string
	Run     func(ctx context.Context, args json.RawMessage) Result
}

// Todo is one line of the model's task list.
type Todo struct {
	Text   string `json:"text"`
	Status string `json:"status"` // pending, doing, done
}

// Env is the state tools share during one chat.
type Env struct {
	mu      sync.Mutex
	cwd     string
	TmpDir  string
	Timeout int // seconds, default for bash
	jobs    map[string]*job
	jobSeq  int
	outSeq  int
	Todos   []Todo
	OnTodos func([]Todo)
	// OnJobEnd is called, from another goroutine, when a background job ends.
	OnJobEnd func(id string)
	// Box, when set, is the clean room bash runs in.
	Box *Box
	// ReadMax caps one read_file result in bytes. 0 means 120,000. The agent
	// sets it from the model's context size: one read must not fill a local
	// model's whole context.
	ReadMax int
	// ReadAlso lists folders the file tools may read even when a clean room confines them (skills).
	ReadAlso []string
	// Keys opens vault keys for one command (bash's "keys"): the agent asks the
	// person when it must and returns name -> value. nil means there is no vault.
	Keys   func(ctx context.Context, names []string, command string) (map[string]string, error)
	handed map[string]string // every key handed out this chat, scrubbed from what the model sees
}

// Hand notes keys handed to a command, so their values are masked in output.
func (e *Env) Hand(keys map[string]string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.handed == nil {
		e.handed = map[string]string{}
	}
	for k, v := range keys {
		e.handed[k] = v
	}
}

// Scrub masks every key handed out this chat in text.
func (e *Env) Scrub(text string) string {
	e.mu.Lock()
	h := make(map[string]string, len(e.handed))
	for k, v := range e.handed {
		h[k] = v
	}
	e.mu.Unlock()
	if len(h) == 0 {
		return text
	}
	return vault.Scrub(text, h)
}

// NewEnv starts in dir.
func NewEnv(dir, tmp string, timeout int) *Env {
	if timeout <= 0 {
		timeout = 120
	}
	return &Env{cwd: dir, TmpDir: tmp, Timeout: timeout, jobs: map[string]*job{}}
}

// Cwd is the folder commands run in.
func (e *Env) Cwd() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.cwd
}

// SetCwd moves the working folder.
func (e *Env) SetCwd(dir string) {
	e.mu.Lock()
	e.cwd = dir
	e.mu.Unlock()
}

// Abs resolves a path the model gave against the working folder.
func (e *Env) Abs(p string) string {
	p = strings.TrimSpace(p)
	if strings.HasPrefix(p, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			p = filepath.Join(home, p[2:])
		}
	}
	if !filepath.IsAbs(p) {
		p = filepath.Join(e.Cwd(), p)
	}
	return filepath.Clean(p)
}

func schema(s string) json.RawMessage { return json.RawMessage(s) }

func decode(args json.RawMessage, into any) error {
	if len(args) == 0 {
		args = json.RawMessage("{}")
	}
	if err := json.Unmarshal(args, into); err != nil {
		return fmt.Errorf("the arguments aren't valid JSON for this tool: %v", err)
	}
	return nil
}

// Clip cuts long text in the middle and says how much was cut.
func Clip(s string, max int) string {
	if len(s) <= max {
		return s
	}
	half := max / 2
	head, tail := s[:half], s[len(s)-half:]
	if i := strings.LastIndexByte(head, '\n'); i > half/2 {
		head = head[:i]
	}
	if i := strings.IndexByte(tail, '\n'); i >= 0 && i < half/2 {
		tail = tail[i+1:]
	}
	return fmt.Sprintf("%s\n[… %d characters cut …]\n%s", head, len(s)-len(head)-len(tail), tail)
}

// Options pick which tools a chat gets.
type Options struct {
	BashOnly  bool
	SearchURL string
	// Describe, when set, turns a picture into text (a vision model for a main model that can't see).
	Describe func(ctx context.Context, dataURL, question string) (string, error)
}

// Standard builds the built-in tools.
func Standard(env *Env, o Options) []*Tool {
	list := []*Tool{Bash(env), BashJob(env), ViewImage(env, o.Describe)}
	if o.BashOnly {
		return list
	}
	list = append(list, ReadFile(env), WriteFile(env), EditFile(env), WebFetch(), TodoTool(env))
	if o.SearchURL != "" {
		list = append(list, WebSearch(o.SearchURL))
	}
	return list
}
