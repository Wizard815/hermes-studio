package tools

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	bashKeep    = 4 << 20 // bytes of output kept per command
	bashToModel = 30000   // characters the model sees
)

// toolWords are tool names small models type as shell commands.
var toolWords = map[string]string{
	"read_file": "read_file", "write_file": "write_file", "edit_file": "edit_file", "view_image": "view_image",
	"web_fetch": "web_fetch", "web_search": "web_search", "todo": "todo", "task": "task", "bash_job": "bash_job",
	"patch_file": "edit_file", "str_replace": "edit_file", "search_files": "bash (grep -rn)",
}

type capped struct {
	mu    sync.Mutex
	buf   bytes.Buffer
	lost  int
	limit int
}

func (c *capped) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	room := c.limit - c.buf.Len()
	if room <= 0 {
		c.lost += len(p)
		return len(p), nil
	}
	if len(p) > room {
		c.lost += len(p) - room
		c.buf.Write(p[:room])
		return len(p), nil
	}
	c.buf.Write(p)
	return len(p), nil
}

func (c *capped) String() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.buf.String()
}

type job struct {
	id      string
	command string
	cmd     *exec.Cmd
	out     *capped
	started time.Time
	done    chan struct{}
	exit    int
	read    int    // bytes of output already shown
	told    bool   // the model has been shown that it ended (or stopped it itself)
	pidFile string // in a clean room: where the job's process id is kept
}

// stop ends a job and everything it started.
func (e *Env) stop(j *job) {
	e.tell(j)
	if e.Box != nil && j.pidFile != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = e.Box.exec(ctx, "/", "kill -9 -- -$(cat "+j.pidFile+") 2>/dev/null", 0).Run()
	}
	killGroup(j.cmd)
}

const cwdMark = "__STUDIO_CLI_CWD__"

// script wraps a command so that the folder it ends in is reported on its last line.
func script(command string) string {
	return command + "\n__studio_rc=$?\nprintf '\\n" + cwdMark + "%s\\n' \"$(pwd -P)\"\nexit $__studio_rc\n"
}

// splitCwd takes the folder report off the end of the output.
func splitCwd(out string) (string, string) {
	i := strings.LastIndex(out, cwdMark)
	if i < 0 {
		return out, ""
	}
	dir, _, _ := strings.Cut(out[i+len(cwdMark):], "\n")
	return strings.TrimSuffix(out[:i], "\n"), strings.TrimSpace(dir)
}

func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// FirstWord is the program a simple command starts with.
func FirstWord(command string) string {
	for _, f := range strings.Fields(command) {
		if strings.Contains(f, "=") && !strings.HasPrefix(f, "=") && !strings.ContainsAny(f, "/'\"") {
			continue // VAR=value prefix
		}
		return f
	}
	return ""
}

// saveOutput keeps a long output on disk so the model can look at a slice.
func (e *Env) saveOutput(full string) string {
	e.mu.Lock()
	e.outSeq++
	n := e.outSeq
	e.mu.Unlock()
	if e.TmpDir == "" {
		return ""
	}
	if err := os.MkdirAll(e.TmpDir, 0o700); err != nil {
		return ""
	}
	path := filepath.Join(e.TmpDir, fmt.Sprintf("output-%d.txt", n))
	if os.WriteFile(path, []byte(full), 0o600) != nil {
		return ""
	}
	return path
}

func (e *Env) forModel(out string, lost int) string {
	// Keys handed to commands never come back to the model (docs/agent-keys.md).
	out = e.Scrub(out)
	// What the model sees of one command follows the same budget as a file read.
	limit := bashToModel
	if e.ReadMax > 0 {
		limit = min(bashToModel, max(e.ReadMax, 8000))
	}
	if len(out) <= limit && lost == 0 {
		return out
	}
	path := e.saveOutput(out)
	text := Clip(out, limit)
	note := "\n[output was long"
	if lost > 0 {
		note += fmt.Sprintf("; the last %d bytes were not kept", lost)
	}
	if path != "" {
		note += "; all of it is in " + path + " — read a slice with grep, sed -n or tail"
	}
	return text + note + "]"
}

// Bash is the main tool.
func Bash(env *Env) *Tool {
	type in struct {
		Command    string   `json:"command"`
		Timeout    int      `json:"timeout"`
		Background bool     `json:"background"`
		Keys       []string `json:"keys"`
	}
	keysHelp := ""
	if env.Keys != nil {
		keysHelp = " To use a saved key (an API token, a password), name it in keys: it is put in the command's environment as $NAME, and its value is masked in the output. Never print a key or write it into a file; never ask the person to paste one into the chat (use the keys tool's ask)."
	}
	return &Tool{
		Kind: KindExec,
		Def: toolDef("bash",
			"Run a bash command on this machine. This is your main tool: use it to look around (ls, grep -rn, find, sed -n, git), "+
				"build, test, call APIs (curl, jq) and use any installed program. The working folder carries over between calls (cd sticks); "+
				"shell variables do not. Do several lookups in one call (cmd1; echo ==; cmd2). Long output is cut in the middle and saved to a file. "+
				"For a server or anything that keeps running or takes minutes, set background true; check it with bash_job, and wait for it with bash_job action wait (not with sleep)."+keysHelp,
			`{"type":"object","properties":{"description":{"type":"string","description":"Three to eight plain words on what this does, for the person watching. Example: List the files in docs."},"command":{"type":"string","description":"The bash command or script."},"timeout":{"type":"integer","description":"Seconds before it is stopped. Default 120, at most 1800."},"background":{"type":"boolean","description":"Start it and come back at once."},"keys":{"type":"array","items":{"type":"string"},"description":"Saved keys this command needs, by name (see the keys tool), e.g. [\"HA_TOKEN\"]; use them as $HA_TOKEN."}},"required":["command"]}`),
		Summary: func(args json.RawMessage) string {
			var a in
			_ = json.Unmarshal(args, &a)
			s := a.Command
			if a.Background {
				s += "  (background)"
			}
			if len(a.Keys) > 0 {
				s += "  (keys: " + strings.Join(a.Keys, ", ") + ")"
			}
			return s
		},
		Run: func(ctx context.Context, args json.RawMessage) Result {
			var a in
			if err := decode(args, &a); err != nil {
				return Errorf("%v", err)
			}
			if strings.TrimSpace(a.Command) == "" {
				return Errorf("command is empty")
			}
			var keys map[string]string
			if len(a.Keys) > 0 {
				if env.Keys == nil {
					return Errorf("there is no key vault here; run the command without keys")
				}
				if env.Box != nil && env.Box.ws != nil {
					return Errorf("keys can't go into a Workshop room: ask the person to run this one themselves")
				}
				var err error
				if keys, err = env.Keys(ctx, a.Keys, a.Command); err != nil {
					return Errorf("Not run: %v.", err)
				}
				env.Hand(keys)
			}
			if a.Background {
				return env.startJob(a.Command, keys)
			}
			timeout := a.Timeout
			if timeout <= 0 {
				timeout = env.Timeout
			}
			if timeout > 1800 {
				timeout = 1800
			}
			return env.run(ctx, a.Command, time.Duration(timeout)*time.Second, keys)
		},
	}
}

// keyEnv is a command's environment with keys added.
func keyEnv(base []string, keys map[string]string) []string {
	if len(keys) == 0 {
		return base
	}
	out := make([]string, 0, len(base)+len(keys))
	for _, kv := range base {
		name, _, _ := strings.Cut(kv, "=")
		if _, ok := keys[name]; !ok {
			out = append(out, kv)
		}
	}
	names := make([]string, 0, len(keys))
	for k := range keys {
		names = append(names, k)
	}
	sort.Strings(names)
	for _, k := range names {
		out = append(out, k+"="+keys[k])
	}
	return out
}

func (e *Env) run(ctx context.Context, command string, timeout time.Duration, keys map[string]string) Result {
	cwd := e.Cwd()
	tctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	var cmd *exec.Cmd
	if e.Box != nil {
		cmd = e.Box.exec(tctx, cwd, script(command), timeout, keys)
	} else {
		cmd = exec.CommandContext(tctx, "bash", "-c", script(command))
		cmd.Dir = cwd
		cmd.Env = keyEnv(append(os.Environ(), "STUDIO_CLI=1", "TERM=dumb", "PAGER=cat", "GIT_PAGER=cat", "NO_COLOR=1"), keys)
	}
	out := &capped{limit: bashKeep}
	cmd.Stdout, cmd.Stderr = out, out
	cmd.Stdin = nil
	ownGroup(cmd)
	cmd.Cancel = func() error { return killGroup(cmd) }
	cmd.WaitDelay = 2 * time.Second
	start := time.Now()
	runErr := cmd.Run()
	took := time.Since(start).Round(100 * time.Millisecond)

	body, dir := splitCwd(out.String())
	if dir != "" {
		if e.Box != nil {
			e.SetCwd(dir)
		} else if st, err := os.Stat(dir); err == nil && st.IsDir() {
			e.SetCwd(dir)
		}
	}
	text := e.forModel(body, out.lost)
	exit := 0
	var ee *exec.ExitError
	if errors.As(runErr, &ee) {
		exit = ee.ExitCode()
	} else if runErr != nil && !errors.Is(runErr, exec.ErrWaitDelay) {
		exit = -1
	}
	var foot []string
	switch {
	case ctx.Err() != nil:
		foot = append(foot, "stopped by the user")
		exit = -1
	case tctx.Err() != nil || (e.Box != nil && exit == 124):
		foot = append(foot, fmt.Sprintf("stopped after %s: it took too long. Narrow it, raise timeout, or use background", timeout))
		exit = -1
	default:
		foot = append(foot, fmt.Sprintf("exit %d", exit))
	}
	foot = append(foot, took.String())
	if now := e.Cwd(); now != cwd {
		foot = append(foot, "now in "+now)
	}
	if exit == 127 {
		if w, ok := toolWords[FirstWord(command)]; ok {
			foot = append(foot, fmt.Sprintf("'%s' is not a shell command; call the %s tool instead", FirstWord(command), w))
		} else {
			foot = append(foot, "that program is not installed here")
		}
	}
	if strings.TrimSpace(text) == "" {
		text = "(no output)"
	}
	return Result{Text: strings.TrimRight(text, "\n") + "\n[" + strings.Join(foot, " · ") + "]", IsError: exit != 0}
}

func (e *Env) startJob(command string, keys map[string]string) Result {
	e.mu.Lock()
	e.jobSeq++
	seq := e.jobSeq
	e.mu.Unlock()
	var cmd *exec.Cmd
	pidFile := ""
	if e.Box != nil {
		// Its own session inside the container, so kill can reach all of it.
		pidFile = fmt.Sprintf("/tmp/.studio-cli-job-%d", seq)
		// setsid starts a new process and leaves at once when it leads its group, which made a job look ended
		// while it still ran, with its output lost. -w waits for it (util-linux); busybox's setsid has no -w and needs none.
		cmd = e.Box.exec(nil, e.Cwd(), "w=; setsid -w true 2>/dev/null && w=-w; exec setsid $w bash -c 'echo $$ > "+pidFile+"; exec bash -c \"$1\"' _ "+shellQuote(command), 0, keys)
	} else {
		cmd = exec.Command("bash", "-c", command)
		cmd.Dir = e.Cwd()
		cmd.Env = keyEnv(append(os.Environ(), "STUDIO_CLI=1", "TERM=dumb", "PAGER=cat", "NO_COLOR=1"), keys)
	}
	out := &capped{limit: bashKeep}
	cmd.Stdout, cmd.Stderr = out, out
	ownGroup(cmd)
	cmd.WaitDelay = 2 * time.Second
	if err := cmd.Start(); err != nil {
		return Errorf("it didn't start: %v", err)
	}
	j := &job{id: fmt.Sprintf("job%d", seq), command: command, cmd: cmd, out: out, started: time.Now(), done: make(chan struct{}), pidFile: pidFile}
	e.mu.Lock()
	e.jobs[j.id] = j
	e.mu.Unlock()
	go func() {
		err := cmd.Wait()
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			j.exit = ee.ExitCode()
		} else if err != nil && !errors.Is(err, exec.ErrWaitDelay) {
			j.exit = -1
		}
		close(j.done)
		if e.OnJobEnd != nil {
			e.OnJobEnd(j.id)
		}
	}()
	// Catch a command that dies at once.
	select {
	case <-j.done:
		e.tell(j)
		return Result{Text: fmt.Sprintf("%s ended at once.\n%s\n[exit %d]", j.id, e.forModel(out.String(), 0), j.exit), IsError: j.exit != 0}
	case <-time.After(400 * time.Millisecond):
	}
	return Result{Text: fmt.Sprintf("Started %s (pid %d). You are told when it ends, so carry on with other work or end your turn; don't sleep or poll for it. Look at it with bash_job {\"id\":\"%s\"}; stop it with action \"kill\".", j.id, cmd.Process.Pid, j.id)}
}

// KillJobs stops every background job (when the chat ends).
func (e *Env) KillJobs() {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, j := range e.jobs {
		select {
		case <-j.done:
		default:
			e.stop(j)
		}
	}
}

// BashJob looks at, lists or stops background jobs.
func BashJob(env *Env) *Tool {
	type in struct {
		ID      string `json:"id"`
		Action  string `json:"action"`
		Seconds int    `json:"seconds"`
	}
	return &Tool{
		Kind: KindRead,
		Def: toolDef("bash_job",
			"Check on background bash jobs. action \"output\" (default) shows new output and whether it is still running, \"wait\" waits until the job ends or seconds pass (default 60, at most 600) and then shows the output: use it instead of sleep, \"list\" shows all jobs, \"kill\" stops one.",
			`{"type":"object","properties":{"id":{"type":"string"},"action":{"type":"string","enum":["output","wait","list","kill"]},"seconds":{"type":"integer","minimum":1,"maximum":600}}}`),
		Summary: func(args json.RawMessage) string {
			var a in
			_ = json.Unmarshal(args, &a)
			return strings.TrimSpace(a.Action + " " + a.ID)
		},
		Run: func(ctx context.Context, args json.RawMessage) Result {
			var a in
			if err := decode(args, &a); err != nil {
				return Errorf("%v", err)
			}
			env.mu.Lock()
			j := env.jobs[a.ID]
			ids := make([]string, 0, len(env.jobs))
			for id := range env.jobs {
				ids = append(ids, id)
			}
			env.mu.Unlock()
			sort.Strings(ids)
			if a.Action == "list" || (a.ID == "" && a.Action != "kill") {
				if len(ids) == 0 {
					return Result{Text: "No background jobs."}
				}
				var b strings.Builder
				for _, id := range ids {
					env.mu.Lock()
					x := env.jobs[id]
					env.mu.Unlock()
					fmt.Fprintf(&b, "%s  %s  %s\n", id, jobState(x), x.command)
				}
				return Result{Text: b.String()}
			}
			if j == nil {
				return Errorf("no job %q. Jobs: %s", a.ID, strings.Join(ids, ", "))
			}
			if a.Action == "kill" {
				env.stop(j)
				select {
				case <-j.done:
				case <-time.After(3 * time.Second):
				}
				return Result{Text: a.ID + " stopped."}
			}
			if a.Action == "wait" {
				secs := a.Seconds
				if secs <= 0 {
					secs = 60
				}
				secs = min(secs, 600)
				select {
				case <-j.done:
				case <-time.After(time.Duration(secs) * time.Second):
				case <-ctx.Done():
				}
			}
			all := j.out.String()
			fresh := all[min(j.read, len(all)):]
			j.read = len(all)
			if strings.TrimSpace(fresh) == "" {
				fresh = "(no new output)"
			}
			select {
			case <-j.done:
				env.tell(j) // the model sees the end here: no wake-up for it
			default:
			}
			return Result{Text: fmt.Sprintf("%s\n[%s · %s]", env.forModel(fresh, 0), a.ID, jobState(j))}
		},
	}
}

func (e *Env) tell(j *job) {
	e.mu.Lock()
	j.told = true
	e.mu.Unlock()
}

// JobNews is what to tell the model about a background job that ended on
// its own, or "" when the model already knows (it looked, or stopped it).
// It is told once.
func (e *Env) JobNews(id string) string {
	e.mu.Lock()
	j := e.jobs[id]
	if j == nil || j.told {
		e.mu.Unlock()
		return ""
	}
	j.told = true
	e.mu.Unlock()
	select {
	case <-j.done:
	default:
		return ""
	}
	all := j.out.String()
	fresh := all[min(j.read, len(all)):]
	j.read = len(all)
	if lines := strings.Split(strings.TrimRight(fresh, "\n"), "\n"); len(lines) > 15 {
		fresh = fmt.Sprintf("… %d earlier lines (bash_job shows nothing more; the command wrote them before)\n", len(lines)-15) + strings.Join(lines[len(lines)-15:], "\n")
	}
	if strings.TrimSpace(fresh) == "" {
		fresh = "(no new output)"
	}
	return fmt.Sprintf("[Background %s ended on its own: exit %d after %s. Command: %s\nIts last output:\n%s]", id, j.exit, time.Since(j.started).Round(time.Second), Clip(j.command, 200), e.forModel(fresh, 0))
}

func jobState(j *job) string {
	select {
	case <-j.done:
		return fmt.Sprintf("ended, exit %d", j.exit)
	default:
		return "running " + time.Since(j.started).Round(time.Second).String()
	}
}
