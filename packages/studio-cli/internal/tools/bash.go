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
	read    int // bytes of output already shown
}

func (e *Env) script(command, cwdFile string) string {
	// The command runs in the chat's folder; where it ends up is remembered.
	return command + "\n__studio_rc=$?\npwd -P > " + shellQuote(cwdFile) + " 2>/dev/null\nexit $__studio_rc\n"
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
	if len(out) <= bashToModel && lost == 0 {
		return out
	}
	path := e.saveOutput(out)
	text := Clip(out, bashToModel)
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
		Command    string `json:"command"`
		Timeout    int    `json:"timeout"`
		Background bool   `json:"background"`
	}
	return &Tool{
		Kind: KindExec,
		Def: toolDef("bash",
			"Run a bash command on this machine. This is your main tool: use it to look around (ls, grep -rn, find, sed -n, git), "+
				"build, test, call APIs (curl, jq) and use any installed program. The working folder carries over between calls (cd sticks); "+
				"shell variables do not. Do several lookups in one call (cmd1; echo ==; cmd2). Long output is cut in the middle and saved to a file. "+
				"For a server or anything that keeps running, set background true and check it with bash_job.",
			`{"type":"object","properties":{"command":{"type":"string","description":"The bash command or script."},"timeout":{"type":"integer","description":"Seconds before it is stopped. Default 120, at most 1800."},"background":{"type":"boolean","description":"Start it and come back at once."}},"required":["command"]}`),
		Summary: func(args json.RawMessage) string {
			var a in
			_ = json.Unmarshal(args, &a)
			if a.Background {
				return a.Command + "  (background)"
			}
			return a.Command
		},
		Run: func(ctx context.Context, args json.RawMessage) Result {
			var a in
			if err := decode(args, &a); err != nil {
				return Errorf("%v", err)
			}
			if strings.TrimSpace(a.Command) == "" {
				return Errorf("command is empty")
			}
			if a.Background {
				return env.startJob(a.Command)
			}
			timeout := a.Timeout
			if timeout <= 0 {
				timeout = env.Timeout
			}
			if timeout > 1800 {
				timeout = 1800
			}
			return env.run(ctx, a.Command, time.Duration(timeout)*time.Second)
		},
	}
}

func (e *Env) run(ctx context.Context, command string, timeout time.Duration) Result {
	cwd := e.Cwd()
	cwdFile, err := os.CreateTemp("", "studio-cli-cwd-*")
	if err != nil {
		return Errorf("can't make a temp file: %v", err)
	}
	cwdFile.Close()
	defer os.Remove(cwdFile.Name())

	tctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(tctx, "bash", "-c", e.script(command, cwdFile.Name()))
	cmd.Dir = cwd
	cmd.Env = append(os.Environ(), "STUDIO_CLI=1", "TERM=dumb", "PAGER=cat", "GIT_PAGER=cat", "NO_COLOR=1")
	out := &capped{limit: bashKeep}
	cmd.Stdout, cmd.Stderr = out, out
	cmd.Stdin = nil
	ownGroup(cmd)
	cmd.Cancel = func() error { return killGroup(cmd) }
	cmd.WaitDelay = 2 * time.Second
	start := time.Now()
	runErr := cmd.Run()
	took := time.Since(start).Round(100 * time.Millisecond)

	if b, err := os.ReadFile(cwdFile.Name()); err == nil {
		if dir := strings.TrimSpace(string(b)); dir != "" {
			if st, err := os.Stat(dir); err == nil && st.IsDir() {
				e.SetCwd(dir)
			}
		}
	}
	text := e.forModel(out.String(), out.lost)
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
	case tctx.Err() != nil:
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

func (e *Env) startJob(command string) Result {
	cmd := exec.Command("bash", "-c", command)
	cmd.Dir = e.Cwd()
	cmd.Env = append(os.Environ(), "STUDIO_CLI=1", "TERM=dumb", "PAGER=cat", "NO_COLOR=1")
	out := &capped{limit: bashKeep}
	cmd.Stdout, cmd.Stderr = out, out
	ownGroup(cmd)
	cmd.WaitDelay = 2 * time.Second
	if err := cmd.Start(); err != nil {
		return Errorf("it didn't start: %v", err)
	}
	e.mu.Lock()
	e.jobSeq++
	j := &job{id: fmt.Sprintf("job%d", e.jobSeq), command: command, cmd: cmd, out: out, started: time.Now(), done: make(chan struct{})}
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
	}()
	// Catch a command that dies at once.
	select {
	case <-j.done:
		return Result{Text: fmt.Sprintf("%s ended at once.\n%s\n[exit %d]", j.id, e.forModel(out.String(), 0), j.exit), IsError: j.exit != 0}
	case <-time.After(400 * time.Millisecond):
	}
	return Result{Text: fmt.Sprintf("Started %s (pid %d). Check it with bash_job {\"id\":\"%s\"}; stop it with action \"kill\".", j.id, cmd.Process.Pid, j.id)}
}

// KillJobs stops every background job (when the chat ends).
func (e *Env) KillJobs() {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, j := range e.jobs {
		select {
		case <-j.done:
		default:
			killGroup(j.cmd)
		}
	}
}

// BashJob looks at, lists or stops background jobs.
func BashJob(env *Env) *Tool {
	type in struct {
		ID     string `json:"id"`
		Action string `json:"action"`
	}
	return &Tool{
		Kind: KindRead,
		Def: toolDef("bash_job",
			"Check on background bash jobs. action \"output\" (default) shows new output and whether it is still running, \"list\" shows all jobs, \"kill\" stops one.",
			`{"type":"object","properties":{"id":{"type":"string"},"action":{"type":"string","enum":["output","list","kill"]}}}`),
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
				killGroup(j.cmd)
				select {
				case <-j.done:
				case <-time.After(3 * time.Second):
				}
				return Result{Text: a.ID + " stopped."}
			}
			all := j.out.String()
			fresh := all[min(j.read, len(all)):]
			j.read = len(all)
			if strings.TrimSpace(fresh) == "" {
				fresh = "(no new output)"
			}
			return Result{Text: fmt.Sprintf("%s\n[%s · %s]", env.forModel(fresh, 0), a.ID, jobState(j))}
		},
	}
}

func jobState(j *job) string {
	select {
	case <-j.done:
		return fmt.Sprintf("ended, exit %d", j.exit)
	default:
		return "running " + time.Since(j.started).Round(time.Second).String()
	}
}
