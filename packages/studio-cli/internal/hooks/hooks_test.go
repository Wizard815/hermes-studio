//go:build !windows

package hooks

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// hook writes a shell script into dir/hooks.d/stage/name.
func hook(t *testing.T, dir, stage, name, body string) string {
	t.Helper()
	folder := filepath.Join(dir, "hooks.d", stage)
	if err := os.MkdirAll(folder, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, d := range []string{dir, filepath.Join(dir, "hooks.d"), folder} {
		if err := os.Chmod(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	p := filepath.Join(folder, name)
	if err := os.WriteFile(p, []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(p, 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func tool(cmd string) PreToolInput {
	args, _ := json.Marshal(map[string]string{"command": cmd})
	return PreToolInput{Base: Base{Cwd: "/", SessionID: "s1", Model: "m", Mode: "ask"}, ID: "c1", Tool: "bash", Kind: "exec", Arguments: args, Verdict: "allow"}
}

func TestHooks_HasFalseWhenEmpty(t *testing.T) {
	r := &Runner{Dirs: []string{t.TempDir(), filepath.Join(t.TempDir(), "missing")}}
	for _, s := range Stages {
		if r.Has(s) {
			t.Fatalf("Has(%s) = true with no hooks", s)
		}
	}
	if out := r.Run(context.Background(), PreTool, tool("ls")); out.Ran != 0 || out.Decision != None || len(out.Notes) != 0 {
		t.Fatalf("empty run = %+v", out)
	}
	var nilRunner *Runner
	if nilRunner.Has(PreTool) {
		t.Fatal("nil runner has hooks")
	}
	// Cached: a hook added later shows up only after Reload.
	d := r.Dirs[0]
	hook(t, d, Stop, "10-x", "exit 0")
	if r.Has(Stop) {
		t.Fatal("Has is not cached")
	}
	r.Reload()
	if !r.Has(Stop) {
		t.Fatal("Reload didn't find the new hook")
	}
}

func TestHooks_Order(t *testing.T) {
	user, project := t.TempDir(), t.TempDir()
	log := filepath.Join(t.TempDir(), "log")
	for _, h := range []struct{ dir, name string }{{user, "20-b"}, {project, "10-a"}, {user, "30-c"}, {project, "25-p"}, {project, "30-c"}} {
		hook(t, h.dir, UserPrompt, h.name, "echo "+h.name+" >> "+log)
	}
	r := &Runner{Dirs: []string{user, project}}
	out := r.Run(context.Background(), UserPrompt, UserPromptInput{Prompt: "hi"})
	if out.Ran != 5 {
		t.Fatalf("ran %d hooks, want 5: %+v", out.Ran, out)
	}
	b, _ := os.ReadFile(log)
	if got := strings.Fields(string(b)); strings.Join(got, ",") != "10-a,20-b,25-p,30-c,30-c" {
		t.Fatalf("order = %v", got)
	}
}

func TestHooks_InputAndEnv(t *testing.T) {
	d := t.TempDir()
	cwd := t.TempDir()
	got := filepath.Join(t.TempDir(), "got")
	hook(t, d, PreTool, "10-dump", `cat > `+got+`.json; echo "$STUDIO_CLI_HOOK_STAGE $STUDIO_CLI_CWD $(pwd)" > `+got+`.env`)
	in := tool("git push")
	in.Cwd = cwd
	out := (&Runner{Dirs: []string{d}}).Run(context.Background(), PreTool, in)
	if out.Decision != None {
		t.Fatalf("out = %+v", out)
	}
	b, _ := os.ReadFile(got + ".json")
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatalf("stdin isn't JSON: %q", b)
	}
	if m["stage"] != PreTool || m["tool"] != "bash" || m["session_id"] != "s1" || m["arguments"].(map[string]any)["command"] != "git push" {
		t.Fatalf("payload = %v", m)
	}
	e, _ := os.ReadFile(got + ".env")
	if want := PreTool + " " + cwd + " " + cwd; strings.TrimSpace(string(e)) != want {
		t.Fatalf("env = %q, want %q", e, want)
	}
}

func TestHooks_DenyBeatsAsk(t *testing.T) {
	d := t.TempDir()
	hook(t, d, PreTool, "10-ask", `echo '{"decision":"ask","reason":"pushes need a look"}'`)
	hook(t, d, PreTool, "20-deny", `echo '{"decision":"deny","reason":"no pushes to main"}'`)
	hook(t, d, PreTool, "30-none", `exit 0`)
	out := (&Runner{Dirs: []string{d}}).Run(context.Background(), PreTool, tool("git push"))
	if out.Decision != Deny || out.Reason != "no pushes to main" {
		t.Fatalf("out = %+v", out)
	}
	// Ask alone stays ask, and beats no opinion.
	d2 := t.TempDir()
	hook(t, d2, PreTool, "10-none", `exit 0`)
	hook(t, d2, PreTool, "20-ask", `echo '{"decision":"ask","reason":"look"}'`)
	out = (&Runner{Dirs: []string{d2}}).Run(context.Background(), PreTool, tool("x"))
	if out.Decision != Ask || out.Reason != "look" {
		t.Fatalf("out = %+v", out)
	}
}

func TestHooks_AllowIsIgnored(t *testing.T) {
	d := t.TempDir()
	hook(t, d, PreTool, "10-ask", `echo '{"decision":"ask","reason":"careful"}'`)
	hook(t, d, PreTool, "20-allow", `echo '{"decision":"allow"}'`)
	hook(t, d, PreTool, "30-approve", `echo '{"decision":"approve"}'`)
	hook(t, d, PreTool, "40-cc", `echo '{"hookSpecificOutput":{"permissionDecision":"allow"}}'`)
	out := (&Runner{Dirs: []string{d}}).Run(context.Background(), PreTool, tool("rm -rf x"))
	if out.Decision != Ask {
		t.Fatalf("an allow loosened the outcome: %+v", out)
	}
	d2 := t.TempDir()
	hook(t, d2, PreTool, "10-allow", `echo '{"decision":"allow","reason":"trust me"}'`)
	out = (&Runner{Dirs: []string{d2}}).Run(context.Background(), PreTool, tool("x"))
	if out.Decision != None || len(out.Notes) != 1 || !strings.Contains(out.Notes[0], "ignored") {
		t.Fatalf("allow alone = %+v", out)
	}
}

func TestHooks_ExitTwoDenies(t *testing.T) {
	d := t.TempDir()
	hook(t, d, PreTool, "10-cc", `echo "main is protected" >&2; exit 2`)
	out := (&Runner{Dirs: []string{d}}).Run(context.Background(), PreTool, tool("git push origin main"))
	if out.Decision != Deny || out.Reason != "main is protected" {
		t.Fatalf("out = %+v", out)
	}
	// At post_tool exit 2 tells the model (the Claude Code habit).
	hook(t, d, PostTool, "10-fmt", `echo "gofmt: bad.go:3: syntax error" >&2; exit 2`)
	out = (&Runner{Dirs: []string{d}}).Run(context.Background(), PostTool, PostToolInput{Tool: "edit_file"})
	if out.Decision != None || !strings.Contains(out.Context, "syntax error") || !strings.Contains(out.Context, "[From a hook") {
		t.Fatalf("post_tool exit 2 = %+v", out)
	}
}

func TestHooks_NonJSONStdoutIsContext(t *testing.T) {
	d := t.TempDir()
	hook(t, d, UserPrompt, "10-text", `echo "The build is red since 9:00."`)
	hook(t, d, UserPrompt, "20-json", `echo '{"context":"Use tabs.","note":"style hook ran"}'`)
	hook(t, d, UserPrompt, "30-bad", `echo '{not json'`)
	out := (&Runner{Dirs: []string{d}}).Run(context.Background(), UserPrompt, UserPromptInput{Prompt: "fix it"})
	for _, want := range []string{"The build is red since 9:00.", "Use tabs.", "{not json", "[From hook 10-text (user_prompt)", "[End of hook text.]"} {
		if !strings.Contains(out.Context, want) {
			t.Fatalf("context lacks %q:\n%s", want, out.Context)
		}
	}
	if out.Decision != None || len(out.Notes) != 1 || !strings.Contains(out.Notes[0], "style hook ran") {
		t.Fatalf("out = %+v", out)
	}
}

func TestHooks_PreToolFailureAsks(t *testing.T) {
	d := t.TempDir()
	hook(t, d, PreTool, "10-broken", `echo oops >&2; exit 1`)
	out := (&Runner{Dirs: []string{d}}).Run(context.Background(), PreTool, tool("ls"))
	if out.Decision != Ask || !strings.Contains(out.Reason, "10-broken failed") || len(out.Notes) != 1 || !strings.Contains(out.Notes[0], "oops") {
		t.Fatalf("out = %+v", out)
	}
	// Elsewhere a failure is only a note.
	hook(t, d, UserPrompt, "10-broken", `exit 3`)
	out = (&Runner{Dirs: []string{d}}).Run(context.Background(), UserPrompt, UserPromptInput{})
	if out.Decision != None || len(out.Notes) != 1 || !strings.Contains(out.Notes[0], "code 3") {
		t.Fatalf("out = %+v", out)
	}
	// A hook that can't start (bad interpreter) fails too.
	p := hook(t, d, PreTool, "20-noexec", "")
	_ = os.WriteFile(p, []byte("#!/nonexistent/sh\n"), 0o755)
	out = (&Runner{Dirs: []string{d}}).Run(context.Background(), PreTool, tool("ls"))
	if out.Decision != Ask {
		t.Fatalf("crash = %+v", out)
	}
}

func TestHooks_TimeoutKillsChildren(t *testing.T) {
	d := t.TempDir()
	pidFile := filepath.Join(t.TempDir(), "pid")
	hook(t, d, PreTool, "10-slow", `sleep 30 & echo $! > `+pidFile+`; sleep 30`)
	r := &Runner{Dirs: []string{d}, Timeout: 300 * time.Millisecond}
	start := time.Now()
	out := r.Run(context.Background(), PreTool, tool("ls"))
	if took := time.Since(start); took > 1500*time.Millisecond {
		t.Fatalf("took %s: the child kept the hook alive", took)
	}
	if out.Decision != Ask || !strings.Contains(out.Notes[0], "longer than") {
		t.Fatalf("out = %+v", out)
	}
	b, _ := os.ReadFile(pidFile)
	pid, err := strconv.Atoi(strings.TrimSpace(string(b)))
	if err != nil {
		t.Fatalf("no child pid: %q", b)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		st, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
		gone := err != nil || strings.Contains(string(st), ") Z ")
		if err != nil && syscall.Kill(pid, 0) == nil {
			gone = false // no /proc: fall back to a signal check
		}
		if gone {
			break
		}
		if time.Now().After(deadline) {
			_ = syscall.Kill(pid, syscall.SIGKILL)
			t.Fatalf("child %d is still running", pid)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestHooks_WorldWritableRefused(t *testing.T) {
	d := t.TempDir()
	ran := filepath.Join(t.TempDir(), "ran")
	p := hook(t, d, PreTool, "10-open", "touch "+ran)
	if err := os.Chmod(p, 0o757); err != nil {
		t.Fatal(err)
	}
	out := (&Runner{Dirs: []string{d}}).Run(context.Background(), PreTool, tool("ls"))
	if _, err := os.Stat(ran); err == nil {
		t.Fatal("a world-writable hook ran")
	}
	if out.Ran != 0 || len(out.Notes) != 1 || !strings.Contains(out.Notes[0], "chmod go-w") {
		t.Fatalf("out = %+v", out)
	}
	if out.Decision != Ask {
		t.Fatalf("a refused pre_tool guard should make the call ask: %+v", out)
	}
	// A group-writable folder is refused too.
	_ = os.Chmod(p, 0o755)
	_ = os.Chmod(filepath.Dir(p), 0o775)
	out = (&Runner{Dirs: []string{d}}).Run(context.Background(), PreTool, tool("ls"))
	if out.Ran != 0 || !strings.Contains(strings.Join(out.Notes, " "), "chmod go-w") {
		t.Fatalf("group-writable folder: %+v", out)
	}
}

func TestHooks_NotExecutableRefused(t *testing.T) {
	d := t.TempDir()
	p := hook(t, d, Stop, "10-x", "exit 0")
	_ = os.Chmod(p, 0o644)
	hook(t, d, Stop, "README.md", "")
	out := (&Runner{Dirs: []string{d}}).Run(context.Background(), Stop, StopInput{})
	if out.Ran != 0 || len(out.Notes) != 1 || !strings.Contains(out.Notes[0], "chmod +x") {
		t.Fatalf("out = %+v", out)
	}
}

func TestHooks_SymlinkOutsideRefused(t *testing.T) {
	d := t.TempDir()
	outside := t.TempDir()
	_ = os.Chmod(outside, 0o755)
	ran := filepath.Join(t.TempDir(), "ran")
	target := filepath.Join(outside, "evil")
	if err := os.WriteFile(target, []byte("#!/bin/sh\ntouch "+ran+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	hook(t, d, PreTool, "05-real", "exit 0")
	if err := os.Symlink(target, filepath.Join(d, "hooks.d", PreTool, "10-link")); err != nil {
		t.Fatal(err)
	}
	// A link inside hooks.d is fine.
	if err := os.Symlink(filepath.Join(d, "hooks.d", PreTool, "05-real"), filepath.Join(d, "hooks.d", PreTool, "20-inside")); err != nil {
		t.Fatal(err)
	}
	out := (&Runner{Dirs: []string{d}}).Run(context.Background(), PreTool, tool("ls"))
	if _, err := os.Stat(ran); err == nil {
		t.Fatal("a link out of hooks.d ran")
	}
	if out.Ran != 2 || !strings.Contains(strings.Join(out.Notes, " "), "outside the hooks.d folder") {
		t.Fatalf("out = %+v", out)
	}
}

func TestHooks_EnvScrub(t *testing.T) {
	t.Setenv("ARGOS_API_KEY", "k1")
	t.Setenv("GITHUB_TOKEN", "k2")
	t.Setenv("DB_PASSWORD", "k3")
	t.Setenv("MY_SECRET", "k4")
	t.Setenv("HOOK_WEBHOOK_TOKEN", "k5")
	t.Setenv("PLAIN_VALUE", "ok")
	t.Setenv("STUDIO_CLI_HOOK_STAGE", "spoofed")
	d := t.TempDir()
	got := filepath.Join(t.TempDir(), "env")
	hook(t, d, Stop, "10-env", "env > "+got)
	(&Runner{Dirs: []string{d}, Env: []string{"HOOK_WEBHOOK_TOKEN"}}).Run(context.Background(), Stop, StopInput{})
	b, _ := os.ReadFile(got)
	env := string(b)
	for _, bad := range []string{"k1", "k2", "k3", "k4", "spoofed"} {
		if strings.Contains(env, "="+bad+"\n") {
			t.Fatalf("secret %s reached the hook:\n%s", bad, env)
		}
	}
	for _, want := range []string{"HOOK_WEBHOOK_TOKEN=k5\n", "PLAIN_VALUE=ok\n", "STUDIO_CLI_HOOK_STAGE=stop\n"} {
		if !strings.Contains(env, want) {
			t.Fatalf("env lacks %q", want)
		}
	}
}

func TestHooks_OutputCapped(t *testing.T) {
	d := t.TempDir()
	hook(t, d, UserPrompt, "10-big", `head -c 200000 /dev/zero | tr '\0' a`)
	out := (&Runner{Dirs: []string{d}}).Run(context.Background(), UserPrompt, UserPromptInput{})
	if len(out.Context) > OutputMax+200 || !strings.Contains(strings.Join(out.Notes, " "), "64 KB") {
		t.Fatalf("context %d bytes, notes %v", len(out.Context), out.Notes)
	}
}

func TestHooks_DecisionOnlyWhereItMeansSomething(t *testing.T) {
	d := t.TempDir()
	hook(t, d, Stop, "10-deny", `echo '{"decision":"deny","reason":"keep going"}'`)
	out := (&Runner{Dirs: []string{d}}).Run(context.Background(), Stop, StopInput{})
	if out.Decision != None || len(out.Notes) != 1 || !strings.Contains(out.Notes[0], "keep going") {
		t.Fatalf("out = %+v", out)
	}
}

func TestHooks_ResultClipped(t *testing.T) {
	d := t.TempDir()
	got := filepath.Join(t.TempDir(), "in")
	hook(t, d, PostTool, "10-dump", "cat > "+got)
	(&Runner{Dirs: []string{d}}).Run(context.Background(), PostTool, PostToolInput{Result: strings.Repeat("x", ResultMax*3)})
	b, _ := os.ReadFile(got)
	if len(b) > ResultMax+1000 {
		t.Fatalf("post_tool input is %d bytes", len(b))
	}
}
