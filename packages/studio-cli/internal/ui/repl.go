// Package ui is the chat screen in the terminal.
package ui

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/meter"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/term"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/agent"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/getmytools"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/tools"
)

// Version is set by main.
var Version = "dev"

// REPL is one interactive chat.
type REPL struct {
	A       *agent.Agent
	Out     io.Writer
	color   bool
	tty     bool
	fd      int
	term    *term.Terminal
	think   string // how much thinking to show: off, lite, full
	thinkN  int    // lite: characters of this thinking block shown so far
	thinkNL int    // lite: lines of it shown so far
	mu      sync.Mutex
	col     int  // 0 when the cursor is at the start of a line
	inThink bool // a thinking block is open
	started time.Time
	pending []string // pictures for the next message
	th      Theme
	md      *mdStream // nil: replies are shown as written
	busy    bool      // a turn is running
	asking  bool      // a question is on the screen
	doing   string    // what the turn is doing now, for the status line
	since   time.Time // when the turn began
	shown   bool      // the status line is on the screen
	frame   int
	inMu    sync.Mutex // who reads the keyboard: the prompt, or the watcher during a reply
	typed   int        // keys read since the prompt came up

	bar         *bar      // the text bar at the bottom; nil when the terminal can't have one
	cancelTurn  func()    // stops the reply being made
	compacted   int       // times the chat was shortened
	compactedAt time.Time // when it last was
}

// stopTurn stops the reply being made (Esc or Ctrl-C on the bar). Call with r.mu held.
func (r *REPL) stopTurn() {
	if r.cancelTurn != nil {
		r.cancelTurn()
	}
}

// errWake ends a prompt nobody has typed at, because something arrived for the model.
var errWake = errors.New("wake")

// keys is the keyboard for the prompt. At an untouched prompt it gives way
// when a background job ends, so the model can be told without a key press.
type keys struct{ r *REPL }

func (k keys) Read(p []byte) (int, error) {
	if !canPoll {
		return os.Stdin.Read(p)
	}
	for {
		if stdinReady(k.r.fd, 150) {
			n, err := os.Stdin.Read(p)
			k.r.typed += n
			return n, err
		}
		if k.r.typed == 0 && !k.r.busy && k.r.A.HasInbox() {
			return 0, errWake
		}
	}
}

// listen reads what the person types while a reply is being made. The
// terminal is in its normal line mode then, so whole lines arrive, and each
// goes to the model at its next step. It stops when done closes.
func (r *REPL) listen(done <-chan struct{}) {
	if !canPoll || !r.tty {
		return
	}
	buf := make([]byte, 4096)
	for {
		select {
		case <-done:
			return
		default:
		}
		r.inMu.Lock()
		var line string
		if stdinReady(r.fd, 150) {
			// Not while a question is on the screen: its answer belongs to the prompt.
			if n, _ := os.Stdin.Read(buf); n > 0 {
				line = strings.TrimSpace(string(buf[:n]))
			}
		}
		r.inMu.Unlock()
		if line == "" {
			continue
		}
		r.mu.Lock()
		r.col = 0 // the terminal echoed the line and its Enter
		if strings.HasPrefix(line, "/") || strings.HasPrefix(line, "!") {
			r.write(r.dim("  ↳ commands wait until the reply is done. Ctrl-C stops it.") + "\n")
		} else {
			r.A.AddNote(line)
			r.write(r.dim("  ↳ added; the model gets it at its next step") + "\n")
		}
		r.mu.Unlock()
	}
}

// New makes the screen and wires the agent's hooks to it.
func New(a *agent.Agent) *REPL {
	r := &REPL{A: a, Out: os.Stdout, fd: int(os.Stdin.Fd())}
	r.tty = term.IsTerminal(r.fd) && term.IsTerminal(int(os.Stdout.Fd()))
	r.color = r.tty && os.Getenv("NO_COLOR") == ""
	th, err := PickTheme(a.Cfg.Theme, a.Cfg.Colors)
	if err != nil {
		fmt.Fprintln(os.Stderr, "theme: "+err.Error()+". Using the default.")
	}
	r.th = th
	r.think = a.Cfg.Thinking
	if r.think != "off" && r.think != "full" {
		r.think = "lite"
	}
	r.setMarkdown(a.Cfg.MarkdownOn())
	a.Hooks = r.Hooks()
	return r
}

// setMarkdown turns the styled view of replies on or off. Without colours there is nothing to style with.
func (r *REPL) setMarkdown(on bool) {
	r.md = nil
	if on && r.color {
		r.md = newMD(mdStyle{Head: r.bold, Code: r.gold, Dim: r.dim}, r.width)
	}
}

func (r *REPL) width() int {
	if w, _, err := term.GetSize(r.fd); err == nil && w > 0 {
		return w
	}
	return 80
}

var spin = []string{"⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"}

// status draws the one-line "still working" note. It only ever sits on an
// empty line, and the next thing written wipes it first, so it can't end up
// inside a reply. Call with r.mu held.
func (r *REPL) status() {
	if !r.tty || !r.busy || r.asking || r.col != 0 || r.bar != nil {
		return // with the bar up, the bar's rule says what is going on
	}
	r.frame++
	line := fmt.Sprintf("%s %s · %s · context %s of %s · Ctrl-C stops", spin[r.frame%len(spin)], r.doing,
		time.Since(r.since).Round(time.Second), kilo(r.A.ContextUsed()), kilo(r.A.Cfg.ContextTokens))
	if max := r.width() - 1; max > 10 && len([]rune(line)) > max {
		line = string([]rune(line)[:max-1]) + "…"
	}
	fmt.Fprint(r.Out, "\r\x1b[2K"+r.dim(line))
	r.shown = true
}

// unstatus takes the status line off the screen. Call with r.mu held.
func (r *REPL) unstatus() {
	if r.shown {
		fmt.Fprint(r.Out, "\r\x1b[2K")
		r.shown = false
	}
}

func (r *REPL) c(code, s string) string {
	if !r.color {
		return s
	}
	return "\x1b[" + code + "m" + s + "\x1b[0m"
}
func (r *REPL) dim(s string) string  { return r.c(r.th.Dim, s) }
func (r *REPL) bold(s string) string { return r.c(r.th.Title, s) }
func (r *REPL) gold(s string) string { return r.c(r.th.Accent, s) }
func (r *REPL) red(s string) string  { return r.c(r.th.Warn, s) }
func (r *REPL) cyan(s string) string { return r.c(r.th.Prompt, s) }

func (r *REPL) write(s string) {
	if s == "" {
		return
	}
	r.unstatus()
	fmt.Fprint(r.Out, s)
	// Colour codes take no room on the line.
	s = sgrAny.ReplaceAllString(s, "")
	if i := strings.LastIndexByte(s, '\n'); i >= 0 {
		r.col = len(s) - i - 1
	} else {
		r.col += len(s)
	}
}

func (r *REPL) freshLine() {
	if r.col != 0 {
		r.write("\n")
	}
}

func (r *REPL) endThink() {
	if r.inThink {
		r.inThink = false
		if r.think != "off" {
			r.freshLine()
		}
	}
}

// Lite thinking shows one line of each thinking block, then "…".
const liteChars, liteLines = 120, 1

// liteThink returns the part of s that still fits in the lite view.
func (r *REPL) liteThink(s string) string {
	if r.thinkN < 0 {
		return ""
	}
	limit := liteChars
	if r.bar != nil {
		limit = min(limit, max(r.bar.w-8, 20)) // one line means one row on the screen
	}
	var b strings.Builder
	for _, c := range s {
		if c == '\n' && (r.thinkN == 0 || r.col == 0 && b.Len() == 0) {
			continue // no blank lines at the start
		}
		if c == '\n' {
			r.thinkNL++
		}
		if r.thinkN >= limit || r.thinkNL >= liteLines {
			b.WriteString(" …")
			r.thinkN = -1
			break
		}
		b.WriteRune(c)
		r.thinkN++
	}
	return b.String()
}

// Hooks are the agent callbacks that draw on this screen.
func (r *REPL) Hooks() agent.Hooks {
	return agent.Hooks{
		Text: func(s string) {
			r.mu.Lock()
			defer r.mu.Unlock()
			r.endThink()
			r.doing = "writing"
			if r.md != nil {
				s = r.md.Feed(s)
			}
			r.write(s)
		},
		Reasoning: func(s string) {
			r.mu.Lock()
			defer r.mu.Unlock()
			r.doing = "thinking"
			if !r.inThink {
				r.inThink = true
				r.freshLine()
				r.thinkN, r.thinkNL = 0, 0
				if r.think != "off" {
					r.write(r.dim("✻ "))
				}
			}
			switch r.think {
			case "full":
				r.write(r.dim(s))
			case "lite":
				r.write(r.dim(r.liteThink(s)))
			}
		},
		TextDone: func() {
			r.mu.Lock()
			defer r.mu.Unlock()
			r.endThink()
			if r.md != nil {
				r.write(r.md.Flush())
			}
			r.freshLine()
			r.doing = "waiting for the model"
		},
		ToolStart: func(id, name, kind, summary string, args json.RawMessage) {
			r.mu.Lock()
			defer r.mu.Unlock()
			r.freshLine()
			r.doing = "running " + name
			if name == "bash" {
				r.write(r.bashHead(args))
				return
			}
			first, more, _ := strings.Cut(strings.TrimSpace(summary), "\n")
			if more != "" {
				first += r.dim(fmt.Sprintf(" … +%d lines", strings.Count(more, "\n")+1))
			}
			r.write(r.gold("● ") + r.bold(name) + "  " + clipLine(first, 160) + "\n")
			r.doing = "running " + name
		},
		ToolEnd: func(id, name string, res tools.Result, took time.Duration) {
			r.mu.Lock()
			defer r.mu.Unlock()
			lines := strings.Split(strings.TrimRight(res.Text, "\n"), "\n")
			show := 6
			if res.IsError {
				show = 12
			}
			for i, l := range lines {
				if i == show && len(lines) > show+1 {
					r.write(r.dim(fmt.Sprintf("  … +%d lines", len(lines)-show)) + "\n")
					// Always show the last line: bash puts exit and time there.
					r.write(r.dim("  "+clipLine(lines[len(lines)-1], 200)) + "\n")
					break
				}
				l = "  " + clipLine(l, 200)
				if res.IsError {
					r.write(r.red(l) + "\n")
				} else {
					r.write(r.dim(l) + "\n")
				}
			}
			if len(res.Images) > 0 {
				r.write(r.dim(fmt.Sprintf("  [%d picture(s) sent to the model]", len(res.Images))) + "\n")
			}
			r.doing = "waiting for the model"
		},
		Note: func(s string) {
			r.mu.Lock()
			defer r.mu.Unlock()
			if strings.HasPrefix(s, "Shortened old tool output") || strings.HasPrefix(s, "Folded the older part") || strings.HasPrefix(s, "Summarising the older part") {
				r.compacted, r.compactedAt = r.compacted+1, time.Now() // the footer says so for a while
			}
			r.freshLine()
			r.write(r.dim(s) + "\n")
		},
		Todos: func(list []tools.Todo) {
			r.mu.Lock()
			defer r.mu.Unlock()
			r.freshLine()
			for _, t := range list {
				mark := "○"
				switch t.Status {
				case "done":
					mark = "✓"
				case "doing":
					mark = "✱"
				}
				r.write("  " + mark + " " + t.Text + "\n")
			}
		},
		Ask:       r.ask,
		AskSecret: r.askSecret,
	}
}

// askSecret has the person type a key the agent asked for. What they type is
// hidden, kept out of the history and goes straight to the vault.
func (r *REPL) askSecret(ctx context.Context, s agent.SecretAsk) (string, error) {
	r.mu.Lock()
	r.endThink()
	r.freshLine()
	r.write("\n" + r.gold("🔑 ") + r.bold("The agent asks for a key: "+s.Name) + "\n")
	if s.Why != "" {
		r.write("    for: " + s.Why + "\n")
	}
	if s.Where != "" {
		r.write("    where to get it: " + s.Where + "\n")
	}
	r.write(r.dim("  Paste it and press Enter. It is hidden, kept encrypted in the vault, and the model never sees it. Enter alone says no.") + "\n")
	r.asking = true
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		r.asking = false
		r.mu.Unlock()
	}()
	line, err := r.readSecret(r.gold("key › "))
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(line), nil
}

// readSecret reads one line without showing it.
func (r *REPL) readSecret(prompt string) (string, error) {
	if !r.tty {
		return r.readLine(prompt)
	}
	if r.bar != nil {
		r.mu.Lock()
		r.bar.secret = true
		r.mu.Unlock()
		defer func() {
			r.mu.Lock()
			r.bar.secret = false
			r.mu.Unlock()
		}()
		return r.bar.readLine(prompt)
	}
	r.inMu.Lock()
	defer r.inMu.Unlock()
	fmt.Fprint(r.Out, prompt)
	b, err := term.ReadPassword(r.fd)
	fmt.Fprintln(r.Out)
	return string(b), err
}

// bashHead shows a bash call: what it is for in plain words when the model
// said so, then the command itself on its own dim line, cut to the window.
func (r *REPL) bashHead(args json.RawMessage) string {
	var in struct {
		Description string `json:"description"`
		Command     string `json:"command"`
		Background  bool   `json:"background"`
	}
	_ = json.Unmarshal(args, &in)
	what := clipLine(strings.TrimSpace(in.Description), 90)
	if what == "" {
		what = "bash"
	}
	if in.Background {
		what += r.dim("  (in the background)")
	}
	width := 100
	if r.bar != nil {
		width = r.bar.w
	} else if r.tty {
		width = r.width()
	}
	lines := strings.Split(strings.TrimSpace(in.Command), "\n")
	cmd := clipLine(lines[0], max(width-6, 20))
	if len(lines) > 1 {
		cmd = clipLine(lines[0], max(width-18, 20)) + fmt.Sprintf(" … +%d lines", len(lines)-1)
	}
	return r.gold("● ") + r.bold(what) + "\n" + r.dim("  $ "+cmd) + "\n"
}

func clipLine(s string, n int) string {
	s = strings.ReplaceAll(s, "\t", "    ")
	if len([]rune(s)) > n {
		return string([]rune(s)[:n]) + "…"
	}
	return s
}

// ask puts a permission question to the user.
func (r *REPL) ask(ctx context.Context, q agent.Question) agent.Answer {
	r.mu.Lock()
	r.endThink()
	r.freshLine()
	what := q.Tool
	r.write("\n" + r.gold("? ") + r.bold("Allow "+what+"?") + "\n")
	body := q.Summary
	if q.Kind == tools.KindEdit {
		body = editPreview(q.Tool, q.Args, body)
	}
	for _, l := range strings.Split(strings.TrimRight(tools.Clip(body, 3000), "\n"), "\n") {
		r.write("    " + l + "\n")
	}
	if q.Reason != "" {
		r.write("  " + r.red("Careful: "+q.Reason+".") + "\n")
	}
	opts := "  [y] yes   [n] no"
	if q.Rule != "" {
		opts = "  [y] yes   [a] always this chat (" + q.Rule + ")   [n] no"
	}
	r.write(r.dim(opts+"   or type what to do instead") + "\n")
	r.asking = true
	r.mu.Unlock()
	line, err := r.readLine(r.gold("? "))
	r.mu.Lock()
	r.asking = false
	r.mu.Unlock()
	if err != nil {
		return agent.Answer{Feedback: "the user cancelled"}
	}
	switch strings.ToLower(strings.TrimSpace(line)) {
	case "":
		return agent.Answer{} // a bare Enter is not a yes
	case "y", "yes":
		return agent.Answer{Allow: true}
	case "a", "always":
		return agent.Answer{Allow: true, Always: q.Rule != ""}
	case "n", "no":
		return agent.Answer{}
	}
	return agent.Answer{Feedback: strings.TrimSpace(line)}
}

func editPreview(tool string, args json.RawMessage, fallback string) string {
	var a struct {
		Path      string `json:"path"`
		Content   string `json:"content"`
		OldString string `json:"old_string"`
		NewString string `json:"new_string"`
	}
	if json.Unmarshal(args, &a) != nil {
		return fallback
	}
	var b strings.Builder
	b.WriteString(a.Path + "\n")
	if tool == "edit_file" {
		for _, l := range strings.Split(a.OldString, "\n") {
			b.WriteString("- " + l + "\n")
		}
		for _, l := range strings.Split(a.NewString, "\n") {
			b.WriteString("+ " + l + "\n")
		}
	} else {
		for _, l := range strings.Split(a.Content, "\n") {
			b.WriteString("+ " + l + "\n")
		}
	}
	return b.String()
}

// readLine reads one line with editing and history when on a terminal.
func (r *REPL) readLine(prompt string) (string, error) {
	if !r.tty {
		fmt.Fprint(r.Out, prompt)
		var b []byte
		buf := make([]byte, 1)
		for {
			n, err := os.Stdin.Read(buf)
			if n > 0 {
				if buf[0] == '\n' {
					return string(b), nil
				}
				b = append(b, buf[0])
			}
			if err != nil {
				if len(b) > 0 {
					return string(b), nil
				}
				return "", err
			}
		}
	}
	if r.bar != nil {
		return r.bar.readLine(prompt)
	}
	r.inMu.Lock()
	defer r.inMu.Unlock()
	old, err := term.MakeRaw(r.fd)
	if err != nil {
		return "", err
	}
	defer term.Restore(r.fd, old)
	r.typed = 0
	if r.term == nil {
		r.term = term.NewTerminal(struct {
			io.Reader
			io.Writer
		}{keys{r}, os.Stdout}, "")
		r.term.SetBracketedPasteMode(true)
	}
	if w, h, err := term.GetSize(r.fd); err == nil && w > 0 && h > 0 {
		_ = r.term.SetSize(w, h)
	}
	r.term.SetPrompt(prompt)
	var lines []string
	for {
		line, err := r.term.ReadLine()
		if errors.Is(err, term.ErrPasteIndicator) {
			lines = append(lines, line)
			r.term.SetPrompt("")
			continue
		}
		if err != nil {
			return "", err
		}
		// A trailing backslash carries on to the next line.
		if strings.HasSuffix(line, "\\") {
			lines = append(lines, strings.TrimSuffix(line, "\\"))
			r.term.SetPrompt(r.dim("… "))
			continue
		}
		lines = append(lines, line)
		r.col = 0
		return strings.Join(lines, "\n"), nil
	}
}

// Banner prints the opening lines.
func (r *REPL) Banner() {
	a := r.A
	fmt.Fprintf(r.Out, "%s %s  %s\n", r.bold("Studio-cli"), Version, r.dim("bash-first agent for the house"))
	servers := make([]string, 0, len(a.MCP))
	for n := range a.MCP {
		servers = append(servers, n)
	}
	sort.Strings(servers)
	house := "none"
	if len(servers) > 0 {
		house = strings.Join(servers, ", ")
	}
	fmt.Fprintf(r.Out, "%s\n", r.dim(fmt.Sprintf("model %s · mode %s · folder %s · house: %s", a.Model, a.Policy.Mode(), a.Env.Cwd(), house)))
	fmt.Fprintf(r.Out, "%s\n\n", r.dim("/help for commands · !cmd runs a shell command · @file attaches it · Ctrl-C stops a reply"))
}

// Loop runs the chat until the user leaves. first, when set, is sent at once.
func (r *REPL) Loop(first string, images []string) error {
	r.Banner()
	if barWanted(r.A.Cfg, r.tty, runtime.GOOS) {
		if err := r.startBar(); err == nil {
			defer r.stopBar()
		}
	}
	defer r.leaveRoom()
	leaving := false
	for {
		var line string
		if first != "" {
			line, first = first, ""
			fmt.Fprintln(r.Out, r.cyan("› ")+line)
			r.col = 0
		} else {
			var err error
			line, err = r.readLine(r.cyan("› "))
			if errors.Is(err, errWake) {
				// A background job ended while the prompt sat untouched.
				fmt.Fprint(r.Out, "\r\x1b[2K")
				r.wakeTurn()
				continue
			}
			if err != nil {
				if leaving || !r.tty {
					fmt.Fprintln(r.Out)
					return nil
				}
				leaving = true
				fmt.Fprintln(r.Out, r.dim("(Ctrl-C or Ctrl-D again to leave)"))
				continue
			}
		}
		leaving = false
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		switch {
		case strings.HasPrefix(line, "/"):
			text, quit := r.command(line)
			if quit {
				return nil
			}
			if text == "" {
				continue
			}
			line = text
		case strings.HasPrefix(line, "!"):
			r.shell(strings.TrimSpace(line[1:]))
			continue
		}
		text, attached := r.attachments(line)
		attached = append(append(images, r.pending...), attached...)
		images, r.pending = nil, nil
		msg, notes, err := r.A.Attach(context.Background(), text, attached)
		for _, n := range notes {
			fmt.Fprintln(r.Out, r.dim("  "+n))
		}
		if err != nil {
			fmt.Fprintln(r.Out, r.red(err.Error()))
			continue
		}
		r.turn(msg)
		// What arrived too late for that reply (a job that ended, a line typed at the very end) gets its own.
		r.wakeTurn()
	}
}

// pull shows what changed in a Workshop clean room and, after a Yes, copies it into the folder here.
func (r *REPL) pull(leaving bool) {
	box := r.A.Env.Box
	if !box.Remote() {
		if !leaving {
			fmt.Fprintln(r.Out, r.dim("  /pull is for the Workshop clean room (--sandbox workshop). Here the folder is already the real one."))
		}
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	changed, err := box.Changed(ctx)
	if err != nil {
		fmt.Fprintln(r.Out, r.red("Couldn't list what changed in the room: "+err.Error()))
		return
	}
	if len(changed) == 0 {
		if !leaving {
			fmt.Fprintln(r.Out, r.dim("  Nothing changed in the room since the folder was copied in."))
		}
		return
	}
	fmt.Fprintf(r.Out, "%s\n", r.bold(fmt.Sprintf("%d file(s) changed in the Workshop room:", len(changed))))
	for i, f := range changed {
		if i == 30 {
			fmt.Fprintln(r.Out, r.dim(fmt.Sprintf("    … and %d more", len(changed)-30)))
			break
		}
		fmt.Fprintln(r.Out, "    "+f)
	}
	note := "They overwrite the same files here. Files deleted in the room are not deleted here."
	if leaving {
		note += " The room is closed when you leave: without a yes they are gone."
	}
	fmt.Fprintln(r.Out, r.dim("  "+note))
	line, err := r.readLine(r.gold("? ") + "Bring them into " + box.Dir + "? [y/n] ")
	if err != nil || !strings.HasPrefix(strings.ToLower(strings.TrimSpace(line)), "y") {
		fmt.Fprintln(r.Out, r.dim("  Left in the room."))
		return
	}
	n, err := box.Pull(ctx, changed)
	if err != nil {
		fmt.Fprintln(r.Out, r.red(fmt.Sprintf("Stopped after %d file(s): %v", n, err)))
		return
	}
	fmt.Fprintln(r.Out, r.dim(fmt.Sprintf("  Brought %d file(s) back.", n)))
}

func (r *REPL) leaveRoom() {
	if r.tty {
		r.pull(true)
	}
}

// wakeTurn gives the model what is waiting in the inbox, if anything.
func (r *REPL) wakeTurn() {
	for n := 0; n < 5; n++ {
		text, kinds := r.A.TakeInbox()
		if text == "" {
			return
		}
		what := "what you typed"
		if len(kinds) > 0 && kinds[0] == "job" {
			what = "a background job ended"
		}
		fmt.Fprintln(r.Out, r.dim("↳ "+what+": telling the model"))
		r.turn(llm.Message{Role: "user", Content: text})
	}
}

// dropWords splits a line the way a shell would, enough for what terminals
// paste when a file is dropped on them: 'quoted paths', "quoted paths" and
// escaped\ spaces.
func dropWords(line string) []string {
	var out []string
	var b strings.Builder
	quote, esc, has := rune(0), false, false
	for _, c := range line {
		switch {
		case esc:
			b.WriteRune(c)
			esc = false
		case c == '\\' && quote != '\'':
			esc, has = true, true
		case quote != 0:
			if c == quote {
				quote = 0
			} else {
				b.WriteRune(c)
			}
		case c == '\'' || c == '"':
			quote, has = c, true
		case c == ' ' || c == '\t' || c == '\n':
			if has {
				out = append(out, b.String())
				b.Reset()
				has = false
			}
		default:
			b.WriteRune(c)
			has = true
		}
	}
	if has {
		out = append(out, b.String())
	}
	return out
}

// attachments finds pictures in a line: @picture paths, and paths a terminal pasted when a file was dropped on it.
func (r *REPL) attachments(line string) (string, []string) {
	var images []string
	seen := map[string]bool{}
	for _, f := range dropWords(line) {
		at := strings.HasPrefix(f, "@")
		f = strings.TrimPrefix(strings.TrimPrefix(f, "@"), "file://")
		// Without the @, only something that is clearly a path counts: a file dropped on the terminal.
		if len(f) < 2 || (!at && !strings.ContainsAny(f, "/\\")) {
			continue
		}
		if strings.HasPrefix(f, "~/") {
			if home, err := os.UserHomeDir(); err == nil {
				f = filepath.Join(home, f[2:])
			}
		}
		p := r.A.Env.Abs(strings.TrimRight(f, ",.;:"))
		if st, err := os.Stat(p); err == nil && !st.IsDir() && tools.AttachKind(p) != "" && !seen[p] {
			seen[p] = true
			images = append(images, p)
		}
	}
	return line, images
}

// turn runs one user message; Ctrl-C stops it.
func (r *REPL) turn(msg llm.Message) {
	ctx, cancel := context.WithCancel(context.Background())
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	done := make(chan struct{})
	go func() {
		select {
		case <-sig:
			cancel()
		case <-done:
		}
	}()
	start := time.Now()
	tok0, time0 := r.A.GenTokens, r.A.GenTime
	fmt.Fprintln(r.Out)
	r.mu.Lock()
	r.busy, r.since, r.doing = true, start, "waiting for the model"
	r.cancelTurn = cancel
	r.mu.Unlock()
	go func() {
		tick := time.NewTicker(120 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-done:
				return
			case <-tick.C:
				r.mu.Lock()
				if r.bar != nil {
					r.bar.draw()
				}
				r.status()
				r.mu.Unlock()
			}
		}
	}()
	if r.bar == nil {
		go r.listen(done) // the bar reads the keyboard itself
	}
	_, err := r.A.Run(ctx, msg)
	close(done)
	signal.Stop(sig)
	cancel()
	r.mu.Lock()
	r.busy, r.cancelTurn = false, nil
	r.unstatus()
	r.endThink()
	if r.md != nil {
		r.write(r.md.Flush())
	}
	r.freshLine()
	r.mu.Unlock()
	switch {
	case errors.Is(err, context.Canceled):
		fmt.Fprintln(r.Out, r.dim("Stopped."))
	case err != nil:
		fmt.Fprintln(r.Out, r.red(err.Error()))
	}
	status := fmt.Sprintf("%s · context %s of %s · %s", r.A.Model, kilo(r.A.ContextUsed()), kilo(r.A.Cfg.ContextTokens), time.Since(start).Round(100*time.Millisecond))
	if v := agent.Speed(r.A.GenTokens-tok0, r.A.GenTime-time0); v != "" {
		status += " · " + v
	}
	if r.A.Total.Cost > 0 {
		status += " · " + meter.Money(r.A.Total.Cost)
	}
	fmt.Fprintln(r.Out, r.dim(status))
	fmt.Fprintln(r.Out)
	r.mu.Lock()
	r.col = 0
	if r.bar != nil {
		r.bar.draw()
	}
	r.mu.Unlock()
}

func kilo(n int) string {
	if n < 1000 {
		return fmt.Sprint(n)
	}
	return fmt.Sprintf("%.1fk", float64(n)/1000)
}

// shell runs the user's own command and shows it to the model next turn.
func (r *REPL) shell(command string) {
	if command == "" {
		r.ownShell()
		return
	}
	cmd := exec.Command("bash", "-c", command)
	cmd.Dir = r.A.Env.Cwd()
	out, err := cmd.CombinedOutput()
	text := strings.TrimRight(string(out), "\n")
	if err != nil {
		text += "\n[" + err.Error() + "]"
	}
	fmt.Fprintln(r.Out, text)
	r.A.Messages = append(r.A.Messages, llm.Message{Role: "user", Content: "[I ran this myself: `" + command + "`]\n" + tools.Clip(text, 20000)})
}

// ownShell hands the terminal to the person's own shell, in the chat's
// folder, until they leave it. Nothing typed there goes to the model.
func (r *REPL) ownShell() {
	if !r.tty {
		fmt.Fprintln(r.Out, r.dim("A shell needs a terminal. Use !command."))
		return
	}
	sh := os.Getenv("SHELL")
	if sh == "" {
		sh = "bash"
	}
	hadBar := r.bar != nil
	var hist []string
	if hadBar {
		hist = r.bar.hist
	}
	r.stopBar()
	fmt.Println(r.dim("Your own shell, in " + r.A.Env.Cwd() + ". The model sees nothing here. Type exit to come back."))
	cmd := exec.Command(sh)
	cmd.Dir = r.A.Env.Cwd()
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	cmd.Env = append(os.Environ(), "STUDIO_CLI_SHELL=1")
	err := cmd.Run()
	if hadBar {
		if e := r.startBar(); e != nil {
			fmt.Fprintln(r.Out, r.dim(e.Error()))
		} else {
			r.bar.hist, r.bar.hpos = hist, len(hist)
		}
	}
	if err != nil {
		if _, exited := err.(*exec.ExitError); !exited {
			fmt.Fprintln(r.Out, r.red("The shell did not start: "+err.Error()))
			return
		}
	}
	fmt.Fprintln(r.Out, r.dim("Back in the chat."))
}

// customCommand finds /name in the command folders (Markdown files; $ARGUMENTS is filled in).
func (r *REPL) customCommand(name, args string) (string, bool) {
	home, _ := os.UserHomeDir()
	cwd := r.A.Env.Cwd()
	for _, dir := range []string{
		filepath.Join(cwd, ".studio", "commands"), filepath.Join(cwd, ".claude", "commands"),
		filepath.Join(r.A.Cfg.Home, "commands"), filepath.Join(home, ".claude", "commands"),
	} {
		raw, err := os.ReadFile(filepath.Join(dir, filepath.Base(name)+".md"))
		if err != nil {
			continue
		}
		text := string(raw)
		if strings.HasPrefix(text, "---") {
			if _, body, ok := strings.Cut(text[3:], "\n---"); ok {
				text = body
			}
		}
		if strings.Contains(text, "$ARGUMENTS") {
			text = strings.ReplaceAll(text, "$ARGUMENTS", args)
		} else if args != "" {
			text += "\n\n" + args
		}
		return strings.TrimSpace(text), true
	}
	return "", false
}

const helpText = `Commands
  /help               this list
  /new, /clear        start a new chat
  /settings           a menu: model servers and keys, default model, MCP servers, skills, theme
  /assistant [words]  Hermes Studio's overall coordinator: status, or words it passes to the project that fits
  !command            run it yourself (the model sees the output)   ! alone  your own shell until you type exit
  /model [name]       show or change the model   /models  list the server's models
  /mode [ask|edits|lite|full|plan]   what needs your Yes
  /trust              the auditor flagged something and you checked it: stop asking before every change
  /tools              the model's tools           /mcp     the house's MCP servers
  /skills             skills the model can read
  /compact            shorten the chat now to free room   /compact at 70   shorten by itself at 70% full
  /context            how full the context is, tokens in and out, cost, speed
  /resume [id]        list saved chats here, or open one
  /ctx save|restore|list [name]   Argos saved contexts (prompt cache by name)
  /file path          attach a file to your next message (or write @path, or drop it on the terminal):
                      pictures, sound and video go to the model as they are; PDF, Office and HTML become Markdown
  /thinking [off|lite|full]   how much of the model's thinking you see
  /effort [off|low|medium|high|max …]   how hard the model thinks (reasoning_effort)
  /pull               Workshop clean room: list the files changed there and bring them into this folder
  /markdown [on|off]  show replies styled (headings, bold, code, tables) or as written
  /theme [name]       colours: list the 12 themes, or pick one (forest, castle, light, dark …)
  /coordinator [on|off]   may chats on this PC read and ask each other (the chats tool, studio-cli coordinator)
  /cd path            change the working folder
  /init               have the model write AGENTS.md for this folder
  /exit               leave
Also
  !command            run a shell command yourself; the model sees the output
  line ending in \    carry on typing on the next line (also Alt+Enter or Ctrl-J)
  Ctrl-C or Esc       stop the reply; Ctrl-C twice at the prompt leaves
  /  @                the menu under the text bar: commands and their options, files. Up/Down pick, Tab fills in, Enter runs
  Ctrl-T              thinking shown: off, lite, full       Shift+Tab   mode: plan, ask, edits, lite
  while it works      type and press Enter: the model gets it at its next step
  /<name> [words]     your own commands: Markdown files in .studio/commands or ~/.studio-cli/commands`

// command handles a slash command. It returns text to send to the model (or ""), and whether to quit.
func (r *REPL) command(line string) (string, bool) {
	name, rest, _ := strings.Cut(strings.TrimPrefix(line, "/"), " ")
	rest = strings.TrimSpace(rest)
	a := r.A
	say := func(format string, args ...any) { fmt.Fprintf(r.Out, format+"\n", args...) }
	switch name {
	case "exit", "quit", "q":
		return "", true
	case "help", "?":
		say("%s", helpText)
	case "assistant", "assisstant", "asst":
		// Hermes Studio's overall coordinator (All projects): it sorts your words to the project that fits.
		if a.Studio == nil {
			say("%s", r.red("/assistant talks to Hermes Studio, and no Studio is linked. Set STUDIO_URL and STUDIO_TOKEN, then start Studio-cli again."))
			break
		}
		if rest == "" {
			rest = "status"
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		reply, err := a.Studio.Overall(ctx, rest)
		cancel()
		if err != nil {
			say("%s", r.red(err.Error()))
			break
		}
		say("%s %s", r.gold("●"), r.bold("Studio's assistant"))
		for _, l := range strings.Split(strings.TrimSpace(reply), "\n") {
			say("  %s", l)
		}
	case "settings", "setup", "config":
		say("The settings menu needs the text bar, which is off here. Run `studio-cli setup` in a shell, or edit %s.", a.Cfg.Path)
	case "new", "clear":
		a.Reset()
		say("%s", r.dim("New chat."))
	case "model":
		if rest == "" {
			say("Model: %s", a.Model)
			break
		}
		a.Model = rest
		a.Rebuild()
		say("Model is now %s.", rest)
	case "models":
		ids, err := a.Client.Models(context.Background())
		if err != nil {
			say("%s", r.red(err.Error()))
			break
		}
		for _, id := range ids {
			mark := "  "
			if id == a.Model {
				mark = "* "
			}
			say("%s%s", mark, id)
		}
	case "theme":
		if rest == "" {
			cur := strings.ToLower(a.Cfg.Theme)
			if cur == "" {
				cur = "default"
			}
			for _, n := range ThemeNames() {
				mark, keep := "  ", r.th
				if n == cur {
					mark = "* "
				}
				r.th = Themes[n]
				say("%s%-8s %s %s %s  %s", mark, n, r.gold("●"), r.bold("bash"), r.cyan("›"), r.dim(Themes[n].About))
				r.th = keep
			}
			say("%s", r.dim("/theme name picks one and keeps it. Your own colours: \"colors\" in the config."))
			break
		}
		th, err := PickTheme(rest, a.Cfg.Colors)
		if err != nil {
			say("%s", r.red(err.Error()))
			break
		}
		r.th, a.Cfg.Theme = th, strings.ToLower(rest)
		if err := a.Cfg.SetKey("theme", a.Cfg.Theme); err != nil {
			say("%s", r.red("The theme is on for this chat, but could not be saved: "+err.Error()))
			break
		}
		say("%s %s", r.gold("●"), r.bold("Theme is now "+a.Cfg.Theme+"."))
	case "mode":
		if rest == "" {
			say("Mode: %s  (ask: asks before changes · edits: file edits here are fine · lite: anything that stays in this folder or /tmp runs, the rest is asked · full: no questions · plan: look only)", a.Policy.Mode())
			if why := a.Policy.Tainted(); why != "" {
				say("Asking before every change for now: %s. /trust clears it.", why)
			}
			break
		}
		if !agent.ValidMode(rest) {
			say("%s", r.red("Modes are ask, edits, lite, full and plan."))
			break
		}
		a.Policy.SetMode(rest)
		a.Rebuild()
		say("Mode is now %s.", rest)
	case "trust":
		why := a.Policy.Tainted()
		if why == "" {
			say("Nothing to clear: the auditor hasn't flagged anything in this chat.")
			break
		}
		a.Policy.Trust()
		say("Cleared (%s). Mode %s works as usual again.", why, a.Policy.Mode())
	case "tools":
		for _, t := range a.Tools {
			say("  %-28s %s", t.Def.Name, r.dim(clipLine(t.Def.Description, 90)))
		}
	case "mcp":
		if len(a.MCP) == 0 {
			say("No MCP servers. Add them under \"mcp\" in %s, or set STUDIO_RADIO_URL, STUDIO_WORKSHOP_URL, HERMES_WEB_UI_URL.", a.Cfg.Path)
			break
		}
		say("%s", strings.TrimRight(agent.ListMCPTools(a.MCP, rest, "", false), "\n"))
		var via []string
		for name, from := range a.MCPFrom {
			if from == "Studio" {
				via = append(via, name)
			}
		}
		if len(via) > 0 {
			sort.Strings(via)
			say("Through Hermes Studio's gateway: %s", strings.Join(via, ", "))
		}
	case "skills":
		skills := agent.FindSkills(a.Cfg.Home, a.Env.Cwd())
		if len(skills) == 0 {
			say("No skills found. Put folders with a SKILL.md in %s, or set STUDIO_CLI_SKILLS.", filepath.Join(a.Cfg.Home, "skills"))
		}
		for _, s := range skills {
			say("  %-22s %s", s.Name, r.dim(clipLine(s.Description, 100)))
		}
	case "compact":
		if at, ok := strings.CutPrefix(rest, "at"); ok {
			n, err := strconv.Atoi(strings.TrimSuffix(strings.TrimSpace(at), "%"))
			if err != nil || n < 50 || n > 95 {
				say("%s", r.red("Use /compact at 50 to 95: how full the context gets, in percent, before the chat is shortened. Now "+strconv.Itoa(a.Cfg.CompactPercent())+"."))
				break
			}
			a.Cfg.CompactAt = n
			if err := a.Cfg.SetKey("compact_at", n); err != nil {
				say("%s", r.red("On for this chat, but could not be saved: "+err.Error()))
				break
			}
			say("The chat is now shortened when the context is %d%% full.", n)
			break
		}
		before := a.ContextUsed()
		if err := a.Compact(context.Background(), true); err != nil {
			say("%s", r.red(err.Error()))
			break
		}
		say("Context went from about %s to about %s tokens.", kilo(before), kilo(a.ContextUsed()))
	case "context", "cost", "usage":
		say("%s", a.Meter())
		say("%d messages in the chat.", len(a.Messages))
	case "resume":
		if rest == "" {
			list := a.Store.List(a.Env.Cwd())
			if len(list) == 0 {
				say("No saved chats for this folder.")
			}
			for i, m := range list {
				if i == 15 {
					break
				}
				say("  %s  %s  %s", m.ID, r.dim(m.Updated.Format("Jan 2 15:04")), clipLine(m.Title, 70))
			}
			break
		}
		if err := a.Resume(rest); err != nil {
			say("%s", r.red(err.Error()))
			break
		}
		say("Opened \"%s\" (%d messages).", a.Meta.Title, len(a.Messages)-1)
	case "ctx":
		r.savedContext(rest)
	case "thinking":
		switch rest {
		case "":
			say("Thinking shown: %s  (off: none · lite: one line · full: all of it). Thinking level sent to the model: /effort.", r.think)
		case "off", "lite", "full":
			r.think = rest
			a.Cfg.Thinking = rest
			if err := a.Cfg.SetKey("thinking", rest); err != nil {
				say("%s", r.red("On for this chat, but could not be saved: "+err.Error()))
				break
			}
			say("Thinking shown: %s.", rest)
		case "on", "normal":
			r.think = "full"
			say("Thinking shown: full.")
		default:
			say("%s", r.red("Use /thinking off, lite or full."))
		}
	case "pull":
		r.pull(false)
	case "markdown":
		switch rest {
		case "":
			say("Replies shown styled (headings, bold, code, tables): %s. /markdown on or off.", map[bool]string{true: "on", false: "off"}[r.md != nil])
		case "on", "off":
			on := rest == "on"
			a.Cfg.Markdown = &on
			r.setMarkdown(on)
			if on && r.md == nil {
				say("Saved, but this terminal shows no colours (NO_COLOR, or not a terminal), so replies stay as written.")
			}
			if err := a.Cfg.SetKey("markdown", on); err != nil {
				say("%s", r.red("Set for this chat, but could not be saved: "+err.Error()))
				break
			}
			say("Styled replies: %s.", rest)
		default:
			say("%s", r.red("Use /markdown on or off."))
		}
	case "getmytools", "gmt":
		r.getMyTools(rest, say)
	case "coordinator":
		switch rest {
		case "":
			say("Chats on this PC reaching each other (the chats tool, studio-cli coordinator): %s. /coordinator on or off.", map[bool]string{true: "on", false: "off"}[a.Cfg.CoordinatorOn()])
		case "on", "off":
			on := rest == "on"
			a.Cfg.Coordinator = &on
			if err := a.Cfg.SetKey("coordinator", on); err != nil {
				say("%s", r.red("Could not be saved: "+err.Error()))
				break
			}
			a.Rebuild()
			if on != a.Cfg.CoordinatorOn() {
				say("%s", r.red("Saved, but STUDIO_CLI_COORDINATOR in the environment says otherwise and wins."))
				break
			}
			say("Chats on this PC reaching each other: %s.", rest)
		default:
			say("%s", r.red("Use /coordinator on or off."))
		}
	case "effort":
		switch {
		case rest == "":
			now := a.EffortNow()
			if now == "" {
				now = "the model's own (nothing sent)"
			}
			say("Thinking level: %s. Levels: off, %s. Not every model takes every level; a server that refuses one says so.", now, strings.Join(config.Efforts, ", "))
		case rest == "off":
			a.Effort = "off"
			say("Thinking level: nothing sent; the model uses its own.")
		case config.ValidEffort(rest):
			a.Effort = rest
			say("Thinking level is now %s for this chat. Keep it: \"effort\": \"%s\" in %s.", rest, rest, a.Cfg.Path)
		default:
			say("%s", r.red("Levels are off, "+strings.Join(config.Efforts, ", ")+"."))
		}
	case "cd":
		dir := a.Env.Abs(rest)
		if st, err := os.Stat(dir); err != nil || !st.IsDir() {
			say("%s", r.red(dir+" is not a folder."))
			break
		}
		a.Env.SetCwd(dir)
		a.Rebuild()
		say("Now in %s.", dir)
	case "image", "file", "attach":
		if rest == "" {
			say("Usage: /file path  then type your message. Or write @path in the message, or drop the file on the terminal. Pictures, sound, video, and documents (PDF, Office, HTML: read as Markdown).")
			break
		}
		p := a.Env.Abs(rest)
		if st, err := os.Stat(p); err != nil || st.IsDir() {
			say("%s", r.red("There is no file "+p+"."))
			break
		}
		if tools.AttachKind(p) == tools.KindPicture {
			if _, err := tools.LoadImage(p); err != nil {
				say("%s", r.red(err.Error()))
				break
			}
		}
		r.pending = append(r.pending, p)
		say("%s", r.dim("Attached to your next message."))
	case "init":
		return "Look through this folder (README, build files, the main source folders, tests, CI) and write an AGENTS.md at its top for coding agents: what the project is, a table of the main paths, the commands to build, test, lint and run it, and the rules that matter here. Keep it short and exact; check commands exist before you list them. If AGENTS.md is already there, improve it instead of replacing it.", false
	default:
		if text, ok := r.customCommand(name, rest); ok {
			return text, false
		}
		say("%s", r.red("No command /"+name+". /help lists them."))
	}
	return "", false
}

// getMyTools is /getmytools: no words toggles it; on, off, status, forget, max N, model NAME.
func (r *REPL) getMyTools(rest string, say func(string, ...any)) {
	a := r.A
	cfg := a.Cfg
	word, arg, _ := strings.Cut(rest, " ")
	arg = strings.TrimSpace(arg)
	state := func() string {
		if !cfg.GetMyToolsOn() {
			return "off: the MCP servers' tools are in the model's list"
		}
		if len(a.MCP) == 0 {
			return "on, but no MCP server is connected, so there is nothing to hold back"
		}
		held := a.GetMyToolsHeld()
		s := fmt.Sprintf("on: the model holds the basic tools and asks get_tool for the %d house tools", a.MCPToolCount())
		if len(held) > 0 {
			s += "; handed in this chat: " + strings.Join(held, ", ")
		}
		return s
	}
	envWins := func(on bool) bool {
		if on != cfg.GetMyToolsOn() {
			say("%s", r.red("Saved, but STUDIO_CLI_GETMYTOOLS in the environment says otherwise and wins."))
			return true
		}
		return false
	}
	switch word {
	case "", "toggle", "on", "off":
		on := !cfg.GetMyTools.On
		if word == "on" || word == "off" {
			on = word == "on"
		}
		if err := a.SetGetMyTools(on); err != nil {
			say("%s", r.red("Could not be saved: "+err.Error()))
			return
		}
		if !envWins(on) {
			say("getmytools is %s.", state())
		}
	case "status":
		model := cfg.GetMyTools.Model
		if model == "" {
			model = "the chat's model (" + a.Model + ")"
		}
		from := "set on this machine"
		if a.GetMyToolsFrom != "" {
			from = "following " + a.GetMyToolsFrom + "'s Settings → Tools (/getmytools on|off sets it here instead)"
		} else if a.Studio != nil {
			from += " (/getmytools studio follows the linked Studio's setting)"
		}
		picker := "full: " + model + " reads the whole toolbox and picks"
		if cfg.GetMyToolsLite() {
			picker = "lite: ranker " + cfg.GetMyTools.RankerModel + " scores every tool, code picks"
			if cfg.GetMyTools.RankerCheck != "" {
				picker += " (check ranker " + cfg.GetMyTools.RankerCheck + ")"
			}
			if cfg.GetMyTools.EmbedModel != "" {
				n := cfg.GetMyTools.Shortlist
				if n <= 0 {
					n = 12
				}
				picker += fmt.Sprintf(", after %s narrows it to %d", cfg.GetMyTools.EmbedModel, n)
			}
		} else if strings.EqualFold(cfg.GetMyTools.Mode, "lite") {
			picker += " (lite is set but has no ranker model: /getmytools ranker NAME)"
		}
		say("getmytools is %s.\n  Picker %s · up to %d tools per ask · memory %s\n  %s", state(), picker, cfg.GetMyToolsMax(), map[bool]string{true: "off", false: "on"}[cfg.GetMyTools.NoMemory], from)
	case "full":
		cfg.GetMyTools.Mode, cfg.GetMyTools.Local = "full", true
		r.saidSaved(cfg.SetKey("getmytools", cfg.GetMyTools), "getmytools picks with a chat model that reads the whole toolbox.", say)
	case "lite":
		if arg != "" {
			cfg.GetMyTools.RankerModel = arg
		}
		if cfg.GetMyTools.RankerModel == "" {
			say("%s", r.red("Lite needs a ranker model: /getmytools lite NAME (a /v1/rerank model, like a Qwen3 or bge reranker)."))
			return
		}
		cfg.GetMyTools.Mode, cfg.GetMyTools.Local = "lite", true
		r.saidSaved(cfg.SetKey("getmytools", cfg.GetMyTools), "getmytools picks with the ranker "+cfg.GetMyTools.RankerModel+"; code makes the call, no chat model.", say)
	case "ranker":
		cfg.GetMyTools.RankerModel, cfg.GetMyTools.Local = arg, true
		r.saidSaved(cfg.SetKey("getmytools", cfg.GetMyTools), "Ranker model saved.", say)
	case "ranker-url", "rankerurl":
		cfg.GetMyTools.RankerURL, cfg.GetMyTools.Local = arg, true
		r.saidSaved(cfg.SetKey("getmytools", cfg.GetMyTools), "Ranker address saved (empty = the chat's model server).", say)
	case "embed":
		cfg.GetMyTools.EmbedModel, cfg.GetMyTools.Local = arg, true
		msg := "Lite narrows the toolbox with " + arg + " first, then ranks the top tools."
		if arg == "" {
			msg = "No embedding step: the ranker scores every tool."
		}
		r.saidSaved(cfg.SetKey("getmytools", cfg.GetMyTools), msg, say)
	case "shortlist":
		n, err := strconv.Atoi(arg)
		if err != nil || n < 3 || n > 100 {
			say("%s", r.red("Use /getmytools shortlist 3 to 100."))
			return
		}
		cfg.GetMyTools.Shortlist, cfg.GetMyTools.Local = n, true
		r.saidSaved(cfg.SetKey("getmytools", cfg.GetMyTools), fmt.Sprintf("The ranker sees the %d closest tools.", n), say)
	case "check":
		cfg.GetMyTools.RankerCheck, cfg.GetMyTools.Local = arg, true
		r.saidSaved(cfg.SetKey("getmytools", cfg.GetMyTools), "Check ranker saved (empty = none).", say)
	case "studio", "follow":
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		err := a.FollowStudio(ctx)
		cancel()
		if err != nil {
			say("%s", r.red(err.Error()))
			return
		}
		say("getmytools follows %s: %s.", a.GetMyToolsFrom, state())
	case "settings", "setup":
		say("The getmytools settings page needs the text bar. Use /getmytools on|off|status|forget|full|lite NAME|ranker NAME|max N|model NAME|memory on|off.")
	case "max":
		n, err := strconv.Atoi(arg)
		if err != nil || n < 1 || n > 5 {
			say("%s", r.red("Use /getmytools max 1 to 5."))
			return
		}
		cfg.GetMyTools.Max, cfg.GetMyTools.Local = n, true
		r.saidSaved(cfg.SetKey("getmytools", cfg.GetMyTools), fmt.Sprintf("getmytools hands up to %d tools per ask.", n), say)
	case "model":
		cfg.GetMyTools.Model, cfg.GetMyTools.Local = arg, true
		what := arg
		if arg == "" {
			what = "the chat's model"
		}
		r.saidSaved(cfg.SetKey("getmytools", cfg.GetMyTools), "getmytools picks with "+what+".", say)
	case "memory":
		if arg != "on" && arg != "off" {
			say("%s", r.red("Use /getmytools memory on or off."))
			return
		}
		cfg.GetMyTools.NoMemory = arg == "off"
		r.saidSaved(cfg.SetKey("getmytools", cfg.GetMyTools), "getmytools memory is "+arg+".", say)
	case "forget":
		if err := a.GetMyToolsForget(); err != nil {
			say("%s", r.red(err.Error()))
			return
		}
		say("getmytools forgot what it learned.")
	case "examples":
		// Example asks per tool, written once by the picker model (else the chat's), for the embedding step.
		if arg == "off" || arg == "on" {
			cfg.GetMyTools.NoExamples = arg == "off"
			r.saidSaved(cfg.SetKey("getmytools", cfg.GetMyTools), "getmytools example asks are "+arg+".", say)
			return
		}
		say("Writing example asks for the house tools that have none (a few at a time)...")
		n, err := a.GetMyToolsExamples(context.Background(), func(done, total int) { say("  %d of %d tools", done, total) })
		if err != nil {
			say("%s", r.red("Example asks failed: "+err.Error()))
			return
		}
		if n == 0 {
			say("Every tool already has example asks.")
			return
		}
		say("Wrote example asks for %d tools. The embedding step uses them from the next ask on.", n)
	case "tools":
		// The shelf by app: tool counts and top tags; with a word, that app's or tag's tools.
		all := a.GetMyToolsShelf()
		if len(all) == 0 {
			say("No house tools: no MCP server is connected.")
			return
		}
		if arg == "" {
			for _, g := range getmytools.Groups(all) {
				say("%-12s %3d tools  %s", g.App, len(g.Tools), strings.Join(g.TopTags(6), ", "))
			}
			say("%s", r.dim("/getmytools tools APP or TAG lists them; set your own tags in getmytools.tags (tool glob -> tags)."))
			return
		}
		list := getmytools.Narrow(all, getmytools.Filter{App: arg})
		if len(list) == 0 {
			list = getmytools.Narrow(all, getmytools.Filter{Tag: arg})
		}
		if len(list) == 0 {
			list = getmytools.Narrow(all, getmytools.Filter{Skill: arg})
		}
		if len(list) == 0 {
			say("%s", r.red("No app, tag or skill called "+arg+"."))
			return
		}
		for _, g := range getmytools.Groups(list) {
			say("%s", g.App)
			for _, t := range g.Tools {
				say("  %-34s %s", t.Orig, strings.Join(t.Tags, ", "))
			}
		}
	default:
		say("%s", r.red("Use /getmytools (turns it on or off), or /getmytools on, off, status, settings, studio, forget, tools [APP|TAG], examples [on|off], full, lite NAME, ranker NAME, ranker-url URL, check NAME, embed NAME, shortlist N, max N, model NAME, memory on|off."))
	}
}

func (r *REPL) saidSaved(err error, ok string, say func(string, ...any)) {
	if err != nil {
		say("%s", r.red("Could not be saved: "+err.Error()))
		return
	}
	say("%s", ok)
}
