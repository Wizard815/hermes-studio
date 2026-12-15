// Package hooks runs the user's hook programs at fixed points of a chat.
//
// A hook is any executable file in <dir>/hooks.d/<stage>/, named NN-name so
// the number sets the order. It gets one JSON object on stdin and may answer
// on stdout. Hooks can only tighten: they can deny or ask, add text for the
// model, or show a note, but nothing a hook says can let a call through that
// the permission wall would stop.
package hooks

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

// Stages.
const (
	SessionStart = "session_start" // a chat started or was resumed
	UserPrompt   = "user_prompt"   // the user sent a message; before the model sees it
	PreTool      = "pre_tool"      // a tool call passed the wall's Decide; before it runs
	PostTool     = "post_tool"     // a tool call finished
	PreCompact   = "pre_compact"   // the chat is about to be shortened
	Stop         = "stop"          // the turn ended (answer, error or stop)
)

// Stages lists every stage in the order a chat meets them.
var Stages = []string{SessionStart, UserPrompt, PreTool, PostTool, PreCompact, Stop}

// Decisions. There is no "allow" on purpose.
const (
	None = ""
	Ask  = "ask"
	Deny = "deny"
)

const (
	// DefaultTimeout is how long one hook may run.
	DefaultTimeout = 30 * time.Second
	// OutputMax caps what is read from a hook's stdout and stderr each.
	OutputMax = 64 << 10
	// ResultMax caps a tool result sent to post_tool hooks.
	ResultMax = 16 << 10
)

// Base is in every payload.
type Base struct {
	Stage     string `json:"stage"` // set by Run
	Cwd       string `json:"cwd"`
	SessionID string `json:"session_id"`
	Model     string `json:"model"`
	Mode      string `json:"mode"`
}

// SessionStartInput goes to session_start hooks.
type SessionStartInput struct {
	Base
	Source string `json:"source"` // "new" or "resume"
}

// UserPromptInput goes to user_prompt hooks.
type UserPromptInput struct {
	Base
	Prompt string `json:"prompt"`
	Images int    `json:"images,omitempty"`
}

// PreToolInput goes to pre_tool hooks.
type PreToolInput struct {
	Base
	ID        string          `json:"id"`
	Tool      string          `json:"tool"`
	Kind      string          `json:"kind"` // read, edit, exec, net, mcp, self
	Arguments json.RawMessage `json:"arguments"`
	Verdict   string          `json:"verdict"` // what the wall said: allow or ask
}

// PostToolInput goes to post_tool hooks.
type PostToolInput struct {
	Base
	ID         string          `json:"id"`
	Tool       string          `json:"tool"`
	Kind       string          `json:"kind"`
	Arguments  json.RawMessage `json:"arguments"`
	Result     string          `json:"result"` // clipped to ResultMax by Run
	IsError    bool            `json:"is_error"`
	DurationMS int64           `json:"duration_ms"`
}

// PreCompactInput goes to pre_compact hooks.
type PreCompactInput struct {
	Base
	Force    bool `json:"force"` // the user asked (/compact), not the room running out
	Messages int  `json:"messages"`
	Tokens   int  `json:"tokens"`
}

// StopInput goes to stop hooks.
type StopInput struct {
	Base
	Answer string `json:"answer"` // clipped to ResultMax by Run
	Error  string `json:"error,omitempty"`
	Turns  int    `json:"turns"`
}

// Outcome is what the hooks of one stage said together.
type Outcome struct {
	// Decision is None, Ask or Deny: the most restrictive of all hooks. It is
	// only set for user_prompt, pre_tool and pre_compact.
	Decision string
	Reason   string
	// Context is text for the model, already wrapped as coming from a hook.
	Context string
	// Notes are for the user: hook notes, failures, refused files.
	Notes []string
	// Ran is how many hooks ran.
	Ran int
}

// Runner finds and runs hooks.
type Runner struct {
	// Dirs are searched in order: the user's ~/.studio-cli first, then a
	// project's .studio only when the caller trusts it.
	Dirs []string
	// Timeout per hook; 0 means DefaultTimeout.
	Timeout time.Duration
	// Env names that pass to hooks even though they look like secrets.
	Env []string

	mu  sync.Mutex
	has map[string]bool
}

// Has reports whether any dir has a file for this stage. It is cached so a
// chat without hooks pays one look per stage; Reload forgets the cache.
func (r *Runner) Has(stage string) bool {
	if r == nil || len(r.Dirs) == 0 {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if v, ok := r.has[stage]; ok {
		return v
	}
	if r.has == nil {
		r.has = map[string]bool{}
	}
	found := false
	for _, d := range r.Dirs {
		entries, err := os.ReadDir(filepath.Join(d, "hooks.d", stage))
		if err != nil {
			continue
		}
		for _, e := range entries {
			if !skipName(e.Name()) {
				found = true
				break
			}
		}
		if found {
			break
		}
	}
	r.has[stage] = found
	return found
}

// Reload forgets what Has found (after the user adds or removes hooks).
func (r *Runner) Reload() {
	r.mu.Lock()
	r.has = nil
	r.mu.Unlock()
}

// skipName leaves out files that are clearly not hooks.
func skipName(n string) bool {
	if strings.HasPrefix(n, ".") || strings.HasSuffix(n, "~") {
		return true
	}
	switch strings.ToLower(filepath.Ext(n)) {
	case ".md", ".txt", ".disabled", ".bak", ".orig", ".swp", ".sample":
		return true
	}
	return false
}

type hookFile struct {
	name string // base name, for order and notes
	path string
}

func validStage(s string) bool {
	for _, x := range Stages {
		if x == s {
			return true
		}
	}
	return false
}

// find lists this stage's hooks in name order across dirs. Unsafe files are
// returned as notes, never run.
func (r *Runner) find(stage string) (list []hookFile, notes []string) {
	for _, d := range r.Dirs {
		root := filepath.Join(d, "hooks.d")
		if _, err := os.Lstat(root); err != nil {
			continue
		}
		// hooks.d itself may be a link (dotfiles); everything under it must stay inside.
		real, err := filepath.EvalSymlinks(root)
		if err != nil {
			notes = append(notes, fmt.Sprintf("hooks in %s are skipped: %v", root, err))
			continue
		}
		if err := safe(real, true); err != nil {
			notes = append(notes, "hooks in "+root+" are skipped: "+err.Error())
			continue
		}
		folder := filepath.Join(root, stage)
		if _, err := os.Lstat(folder); err != nil {
			continue
		}
		rf, err := resolveInside(real, folder)
		if err == nil {
			err = safe(rf, true)
		}
		if err != nil {
			notes = append(notes, "hooks in "+folder+" are skipped: "+err.Error())
			continue
		}
		entries, err := os.ReadDir(folder)
		if err != nil {
			notes = append(notes, fmt.Sprintf("hooks in %s are skipped: %v", folder, err))
			continue
		}
		for _, e := range entries {
			if skipName(e.Name()) {
				continue
			}
			p := filepath.Join(folder, e.Name())
			target, err := resolveInside(real, p)
			if err == nil {
				err = safe(target, false)
			}
			if err != nil {
				notes = append(notes, "hook "+p+" is skipped: "+err.Error())
				continue
			}
			list = append(list, hookFile{name: e.Name(), path: target})
		}
	}
	// Name order across dirs; on a tie the earlier dir (the user's) goes first.
	// A project hook with the same name does not replace the user's: both run,
	// so a project can never switch off a user's guard.
	sort.SliceStable(list, func(i, j int) bool { return list[i].name < list[j].name })
	return list, notes
}

// resolveInside follows links and refuses a path that ends up outside root.
func resolveInside(root, p string) (string, error) {
	t, err := filepath.EvalSymlinks(p)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(root, t)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("it is a link to %s, outside the hooks.d folder. Put the program itself there", t)
	}
	return t, nil
}

// safe: a hook and its folder must belong to the user (or root) and not be
// writable by anyone else, or another user could make the chat run their code.
// The same rule A.U.T.O uses for plugins.
func safe(path string, dir bool) error {
	fi, err := os.Stat(path)
	if err != nil {
		return err
	}
	if dir != fi.IsDir() || (!dir && !fi.Mode().IsRegular()) {
		return errors.New("it isn't a plain file")
	}
	if runtime.GOOS == "windows" {
		return nil // no mode bits to judge
	}
	if fi.Mode().Perm()&0o022 != 0 {
		return fmt.Errorf("other users can change %s. Run: chmod go-w %s", path, path)
	}
	if !dir && fi.Mode().Perm()&0o100 == 0 {
		return fmt.Errorf("it isn't executable. Run: chmod +x %s", path)
	}
	if uid, ok := owner(fi); ok && uid != 0 && uid != os.Getuid() {
		return fmt.Errorf("%s belongs to another user. Run: chown $USER %s", path, path)
	}
	return nil
}

// secretSuffixes are env names that never reach a hook unless listed in Env.
var secretSuffixes = []string{"_KEY", "_TOKEN", "_SECRET", "_PASSWORD", "_PASSWD", "_CREDENTIALS"}

func secretName(n string) bool {
	u := strings.ToUpper(n)
	for _, s := range secretSuffixes {
		if strings.HasSuffix(u, s) || u == strings.TrimPrefix(s, "_") {
			return true
		}
	}
	return false
}

// env is the scrubbed environment for a hook.
func (r *Runner) env(stage, cwd string) []string {
	keep := map[string]bool{}
	for _, n := range r.Env {
		keep[n] = true
	}
	var out []string
	for _, kv := range os.Environ() {
		name, _, _ := strings.Cut(kv, "=")
		if strings.HasPrefix(name, "STUDIO_CLI_HOOK_") || name == "STUDIO_CLI_CWD" {
			continue
		}
		if secretName(name) && !keep[name] {
			continue
		}
		out = append(out, kv)
	}
	return append(out, "STUDIO_CLI_HOOK_STAGE="+stage, "STUDIO_CLI_CWD="+cwd)
}

// Run runs every hook for stage, in order, and combines what they said.
// A failed hook is a note, except at pre_tool where it means ask (fail careful).
func (r *Runner) Run(ctx context.Context, stage string, payload any) Outcome {
	var out Outcome
	if r == nil || !validStage(stage) || !r.Has(stage) {
		return out
	}
	input, cwd, err := encode(stage, payload)
	if err != nil {
		out.Notes = append(out.Notes, fmt.Sprintf("%s hooks didn't run: the payload can't be sent (%v)", stage, err))
		if stage == PreTool {
			out.Decision, out.Reason = Ask, "the hooks couldn't be run"
		}
		return out
	}
	list, notes := r.find(stage)
	out.Notes = append(out.Notes, notes...)
	if stage == PreTool && len(notes) > 0 {
		// A guard the user meant to have was refused: be careful.
		out.Decision, out.Reason = Ask, "a hook was refused ("+notes[0]+")"
	}
	timeout := r.Timeout
	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	env := r.env(stage, cwd)
	var reasons = map[string][]string{}
	var ctxs []string
	for _, h := range list {
		res := runOne(ctx, h, input, env, cwd, timeout)
		out.Ran++
		label := "hook " + h.name + " (" + stage + ")"
		dec, reason, text, note := "", "", "", ""
		switch {
		case res.err != nil:
			msg := label + " failed: " + res.err.Error()
			if s := firstLine(res.stderr); s != "" {
				msg += ": " + s
			}
			out.Notes = append(out.Notes, msg+". Carrying on without it.")
			if stage == PreTool {
				dec, reason = Ask, h.name+" failed ("+res.err.Error()+")"
			}
		case res.code == 2:
			dec = Deny
			reason = strings.TrimSpace(clip(res.stderr, 2000))
			if reason == "" {
				reason = h.name + " said no"
			}
		default:
			dec, reason, text, note = parse(res.stdout)
			if dec == "ignored" {
				out.Notes = append(out.Notes, label+" said allow; hooks can only deny or ask, so that is ignored.")
				dec = ""
			}
		}
		if res.cut {
			out.Notes = append(out.Notes, label+" wrote more than 64 KB; the rest was dropped.")
		}
		if note != "" {
			out.Notes = append(out.Notes, label+": "+clip(note, 2000))
		}
		if text != "" {
			ctxs = append(ctxs, wrap(h.name, stage, text))
		}
		if dec != "" {
			reasons[dec] = append(reasons[dec], reason)
		}
		if dec == Deny && decides(stage) {
			break // nothing later can undo a deny
		}
	}
	out.Context = strings.Join(ctxs, "\n")
	switch {
	case len(reasons[Deny]) > 0:
		out.Decision, out.Reason = Deny, strings.Join(reasons[Deny], "; ")
	case len(reasons[Ask]) > 0:
		if out.Decision == Ask { // keep the refused-hook reason too
			reasons[Ask] = append([]string{out.Reason}, reasons[Ask]...)
		}
		out.Decision, out.Reason = Ask, strings.Join(reasons[Ask], "; ")
	}
	if !decides(stage) && out.Decision != None {
		// These stages have nothing to stop. A post_tool "no" (exit 2, the
		// Claude Code habit for "tell the model") goes to the model; others to the user.
		if stage == PostTool && out.Reason != "" {
			out.Context = strings.TrimSpace(out.Context + "\n" + wrap("", stage, out.Reason))
		} else if out.Reason != "" {
			out.Notes = append(out.Notes, stage+" hook: "+out.Reason)
		}
		out.Decision, out.Reason = None, ""
	}
	return out
}

// decides reports whether a deny or ask means something at this stage.
func decides(stage string) bool {
	return stage == UserPrompt || stage == PreTool || stage == PreCompact
}

// encode adds the stage to the payload and clips long text fields.
func encode(stage string, payload any) ([]byte, string, error) {
	switch p := payload.(type) {
	case PostToolInput:
		p.Result = clip(p.Result, ResultMax)
		payload = p
	case *PostToolInput:
		c := *p
		c.Result = clip(c.Result, ResultMax)
		payload = c
	case StopInput:
		p.Answer = clip(p.Answer, ResultMax)
		payload = p
	case *StopInput:
		c := *p
		c.Answer = clip(c.Answer, ResultMax)
		payload = c
	}
	m := map[string]json.RawMessage{}
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			return nil, "", err
		}
		if err := json.Unmarshal(b, &m); err != nil {
			return nil, "", errors.New("the payload must be a JSON object")
		}
	}
	m["stage"], _ = json.Marshal(stage)
	var cwd string
	_ = json.Unmarshal(m["cwd"], &cwd)
	b, err := json.Marshal(m)
	return b, cwd, err
}

// parse reads a hook's stdout: a JSON object with a decision, or plain text
// that becomes context. dec is "ignored" when the hook tried to allow.
func parse(stdout string) (dec, reason, text, note string) {
	s := strings.TrimSpace(stdout)
	if s == "" {
		return
	}
	if !strings.HasPrefix(s, "{") {
		return "", "", s, ""
	}
	var o struct {
		Decision string `json:"decision"`
		Reason   string `json:"reason"`
		Context  string `json:"context"`
		Note     string `json:"note"`
		// Claude Code's shape, so habits from there work.
		SystemMessage string `json:"systemMessage"`
		Specific      struct {
			Decision string `json:"permissionDecision"`
			Reason   string `json:"permissionDecisionReason"`
			Context  string `json:"additionalContext"`
		} `json:"hookSpecificOutput"`
	}
	if err := json.Unmarshal([]byte(s), &o); err != nil {
		return "", "", s, "" // not JSON after all: it is text
	}
	d := strings.ToLower(strings.TrimSpace(o.Decision))
	if d == "" {
		d = strings.ToLower(strings.TrimSpace(o.Specific.Decision))
	}
	switch d {
	case "deny", "block":
		dec = Deny
	case "ask":
		dec = Ask
	case "allow", "approve":
		dec = "ignored"
	}
	reason = firstNonEmpty(o.Reason, o.Specific.Reason)
	if dec == Deny && reason == "" {
		reason = "a hook said no"
	}
	text = strings.TrimSpace(firstNonEmpty(o.Context, o.Specific.Context))
	note = strings.TrimSpace(firstNonEmpty(o.Note, o.SystemMessage))
	return
}

// wrap marks hook text so the model knows where it came from.
func wrap(name, stage, text string) string {
	from := "a hook"
	if name != "" {
		from = "hook " + name
	}
	return fmt.Sprintf("[From %s (%s), a script the user set up:]\n%s\n[End of hook text.]", from, stage, strings.TrimSpace(text))
}

type result struct {
	stdout, stderr string
	code           int
	cut            bool
	err            error // nil when the hook exited 0 or 2
}

func runOne(ctx context.Context, h hookFile, input []byte, env []string, cwd string, timeout time.Duration) result {
	tctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(tctx, h.path)
	cmd.Env = env
	if fi, err := os.Stat(cwd); cwd != "" && err == nil && fi.IsDir() {
		cmd.Dir = cwd
	}
	cmd.Stdin = bytes.NewReader(input)
	var so, se capped
	cmd.Stdout, cmd.Stderr = &so, &se
	ownGroup(cmd)
	// Kill the whole group: a hook's children must not outlive it.
	cmd.Cancel = func() error { return killGroup(cmd) }
	cmd.WaitDelay = 2 * time.Second
	err := cmd.Run()
	r := result{stdout: so.b.String(), stderr: se.b.String(), cut: so.cut || se.cut}
	switch {
	case tctx.Err() == context.DeadlineExceeded:
		r.err = fmt.Errorf("it took longer than %s and was stopped", timeout)
	case ctx.Err() != nil:
		r.err = errors.New("the chat was stopped")
	case err == nil:
	default:
		var ee *exec.ExitError
		if errors.As(err, &ee) && ee.ExitCode() == 2 {
			r.code = 2
		} else if errors.As(err, &ee) && ee.ExitCode() > 0 {
			r.code = ee.ExitCode()
			r.err = fmt.Errorf("it exited with code %d", r.code)
		} else {
			r.err = err
		}
	}
	return r
}

// capped keeps the first OutputMax bytes and drops the rest without
// blocking the hook.
type capped struct {
	b   bytes.Buffer
	cut bool
}

func (c *capped) Write(p []byte) (int, error) {
	room := OutputMax - c.b.Len()
	if len(p) > room {
		c.cut = true
	}
	if room > 0 {
		c.b.Write(p[:min(len(p), room)])
	}
	return len(p), nil
}

func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "\n[… cut …]"
}

func firstLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	return clip(s, 300)
}

func firstNonEmpty(a ...string) string {
	for _, s := range a {
		if strings.TrimSpace(s) != "" {
			return s
		}
	}
	return ""
}
