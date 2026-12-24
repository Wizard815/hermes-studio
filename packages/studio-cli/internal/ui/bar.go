package ui

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"golang.org/x/term"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/agent"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
)

// The bar is the text bar pinned to the bottom of the terminal: a rule, the
// line you type on, a menu that opens under it (commands after "/", their
// options, files after "@") and a footer with the context meter, the model,
// the mode, the auditor and the thinking view.
//
// The chat scrolls in the rows above it. That is done with the terminal's own
// scroll region, so the scrollback stays the terminal's: nothing is redrawn
// and you can scroll up as before. Everything written to the screen goes
// through barOut, which puts it at the chat's cursor and then puts the cursor
// back on the bar.

const (
	menuMax  = 6 // rows the menu may take
	barFixed = 3 // rule, input line, footer
)

type item struct {
	text string // what is shown
	hint string // dim words beside it
	fill string // what the word being typed becomes
}

type bar struct {
	r   *REPL
	out io.Writer // the real terminal

	omu    sync.Mutex // one writer at a time on the terminal
	w, h   int
	rows   int // rows held at the bottom now
	curRow int // where the typing cursor belongs
	curCol int
	old    *term.State

	// Under r.mu:
	label   string // "› " or "? "
	buf     []rune
	cur     int
	hist    []string
	hpos    int
	stash   []rune
	menu    []item
	sel     int
	moved   bool // the person picked a row themselves
	menuOff bool // Esc closed the menu until the text changes
	tokAt   int  // where the word the menu completes begins
	kind    string
	models  []string
	asked   bool // models were asked for
	paste   bool
	pending []byte // an unfinished key sequence or UTF-8 rune
	panel   *panel // /settings, when it is open
	secret  bool   // a key is being typed: shown as dots, never echoed or kept

	lines chan string
	errs  chan error
	quit  chan struct{} // closed to stop the keyboard reader
	gone  chan struct{} // closed when it has stopped
}

// barWanted says whether this terminal gets the bar.
func barWanted(cfg *config.Config, tty bool, goos string) bool {
	if !tty || os.Getenv("TERM") == "dumb" {
		return false
	}
	switch strings.ToLower(os.Getenv("STUDIO_CLI_BAR")) {
	case "off", "0", "false", "no":
		return false
	case "on", "1", "true", "yes":
		return true
	}
	if cfg.Bar != nil {
		return *cfg.Bar
	}
	// Not tried on a Windows console yet: there it is opt-in.
	return goos != "windows"
}

// barOut is r.Out while the bar is up.
type barOut struct{ b *bar }

func (o barOut) Write(p []byte) (int, error) {
	b := o.b
	b.omu.Lock()
	defer b.omu.Unlock()
	// The terminal is in raw mode: a line feed alone no longer returns the carriage.
	s := strings.ReplaceAll(strings.ReplaceAll(string(p), "\r\n", "\n"), "\n", "\r\n")
	_, err := io.WriteString(b.out, "\x1b[?25l\x1b8"+s+"\x1b7"+b.home()+"\x1b[?25h")
	return len(p), err
}

func (b *bar) home() string { return fmt.Sprintf("\x1b[%d;%dH", b.curRow, b.curCol) }

// start takes the terminal: raw keys, the bottom rows, the scroll region.
func (r *REPL) startBar() error {
	w, h, err := term.GetSize(r.fd)
	if err != nil || h < barFixed+menuMax+4 || w < 30 {
		return fmt.Errorf("the terminal is too small for the text bar")
	}
	old, err := term.MakeRaw(r.fd)
	if err != nil {
		return err
	}
	b := &bar{r: r, out: os.Stdout, old: old, label: "› ", lines: make(chan string, 16), errs: make(chan error, 4), quit: make(chan struct{}), gone: make(chan struct{})}
	r.mu.Lock()
	r.bar = b
	r.Out = barOut{b}
	b.omu.Lock()
	io.WriteString(b.out, "\x1b[?2004h")
	b.layout(w, h)
	b.omu.Unlock()
	b.draw()
	r.mu.Unlock()
	go b.read()
	return nil
}

// layout makes room for the bar under the cursor and fences the chat above it. Call with omu held.
func (b *bar) layout(w, h int) {
	b.w, b.h, b.rows = w, h, barFixed
	// Line feeds push the chat up when it is at the bottom; going back up
	// leaves the cursor where the chat ends, with the bar's rows free below.
	// The place is saved again after every restore: some terminals forget it once used.
	io.WriteString(b.out, strings.Repeat("\n", b.rows)+fmt.Sprintf("\x1b[%dA\r\x1b7\x1b[1;%dr\x1b8\x1b7", b.rows, h-b.rows))
}

// stopBar gives the terminal back.
func (r *REPL) stopBar() {
	r.mu.Lock()
	b := r.bar
	if b == nil {
		r.mu.Unlock()
		return
	}
	r.bar = nil
	r.Out = os.Stdout
	r.mu.Unlock()
	b.omu.Lock()
	io.WriteString(b.out, "\x1b[?2004l\x1b[r\x1b8\x1b[J")
	b.omu.Unlock()
	close(b.quit)
	if canPoll {
		<-b.gone // so it takes no key meant for whatever runs next
	}
	_ = term.Restore(r.fd, b.old)
}

// read is the keyboard, for as long as the bar is up.
func (b *bar) read() {
	defer close(b.gone)
	buf := make([]byte, 4096)
	for {
		if canPoll {
			select {
			case <-b.quit:
				return
			default:
			}
			if !stdinReady(b.r.fd, 100) {
				continue
			}
		}
		n, err := os.Stdin.Read(buf)
		b.r.mu.Lock()
		if b.r.bar != b {
			b.r.mu.Unlock()
			return
		}
		if n > 0 {
			b.keys(buf[:n])
			b.draw()
			if len(b.pending) == 1 && b.pending[0] == 0x1b {
				time.AfterFunc(60*time.Millisecond, func() {
					b.r.mu.Lock()
					defer b.r.mu.Unlock()
					if b.r.bar == b && b.escAlone() {
						b.draw()
					}
				})
			}
		}
		b.r.mu.Unlock()
		if err != nil {
			b.fail(io.EOF)
			return
		}
	}
}

func (b *bar) fail(err error) {
	select {
	case b.errs <- err:
	default:
	}
}

// keys takes what the terminal sent. Call with r.mu held.
func (b *bar) keys(p []byte) {
	p = append(b.pending, p...)
	b.pending = nil
	for i := 0; i < len(p); {
		c := p[i]
		if b.paste {
			if end := strings.Index(string(p[i:]), "\x1b[201~"); end >= 0 {
				b.insert(strings.ReplaceAll(strings.ReplaceAll(string(p[i:i+end]), "\r\n", "\n"), "\r", "\n"))
				b.paste = false
				i += end + 6
				continue
			}
			// Keep the tail in case the end mark is cut in two.
			keep := 0
			for k := 1; k < 6 && k <= len(p)-i; k++ {
				if strings.HasPrefix("\x1b[201~", string(p[len(p)-k:])) {
					keep = k
				}
			}
			b.insert(strings.ReplaceAll(strings.ReplaceAll(string(p[i:len(p)-keep]), "\r\n", "\n"), "\r", "\n"))
			b.pending = append([]byte{}, p[len(p)-keep:]...)
			return
		}
		switch {
		case c == 0x1b:
			n, name := escape(p[i:])
			if n == 0 {
				// Not all of it is here yet. An Esc on its own may be the key or
				// the start of a sequence that is still on its way: read waits a
				// moment and then calls escAlone.
				b.pending = append([]byte{}, p[i:]...)
				return
			}
			b.named(name)
			i += n
		case c < 0x20 || c == 0x7f:
			b.control(c)
			i++
		default:
			if !utf8.FullRune(p[i:]) {
				b.pending = append([]byte{}, p[i:]...)
				return
			}
			ru, size := utf8.DecodeRune(p[i:])
			if ru != utf8.RuneError {
				b.insert(string(ru))
			}
			i += size
		}
	}
}

// escAlone takes a waiting Esc as the Esc key. Call with r.mu held.
func (b *bar) escAlone() bool {
	if len(b.pending) != 1 || b.pending[0] != 0x1b {
		return false
	}
	b.pending = nil
	b.named("esc")
	return true
}

// escape reads one escape sequence at the start of p: how long it is and what it means.
// 0 means more bytes are needed.
func escape(p []byte) (int, string) {
	if len(p) < 2 {
		return 0, ""
	}
	switch p[1] {
	case '\r', '\n':
		return 2, "newline" // Alt+Enter
	case 0x7f:
		return 2, "killword"
	case '[', 'O':
		for i := 2; i < len(p); i++ {
			if c := p[i]; c >= 0x40 && c <= 0x7e {
				seq := string(p[2 : i+1])
				names := map[string]string{"A": "up", "B": "down", "C": "right", "D": "left", "H": "home", "F": "end", "Z": "backtab",
					"1~": "home", "7~": "home", "4~": "end", "8~": "end", "3~": "delete", "200~": "paste", "13;2u": "newline", "27;2;13~": "newline",
					"1;5C": "wordright", "1;5D": "wordleft"}
				return i + 1, names[seq]
			}
		}
		return 0, ""
	case 'b':
		return 2, "wordleft"
	case 'f':
		return 2, "wordright"
	}
	return 1, "esc"
}

func (b *bar) insert(s string) {
	if s == "" {
		return
	}
	rs := []rune(s)
	b.buf = append(b.buf[:b.cur], append(rs, b.buf[b.cur:]...)...)
	b.cur += len(rs)
	b.changed()
}

func (b *bar) changed() {
	b.menuOff, b.moved, b.sel = false, false, 0
	if b.panel != nil {
		b.panel.sel = 0
	}
}

// fresh brings the menu up to date before a key that acts on it: several keys
// can arrive in one read, with no draw in between.
func (b *bar) fresh() {
	b.suggest()
	if len(b.menu) > 0 {
		b.sel = min(b.sel, len(b.menu)-1)
	}
}

func (b *bar) named(name string) {
	b.fresh()
	if p := b.panel; p != nil {
		n := len(p.shown())
		switch name {
		case "up":
			if n > 0 {
				p.sel = (min(p.sel, n-1) + n - 1) % n
			}
			return
		case "down":
			if n > 0 {
				p.sel = (min(p.sel, n-1) + 1) % n
			}
			return
		case "esc":
			p.note = ""
			p.back()
			return
		case "backtab", "newline", "paste":
			if name != "paste" {
				return
			}
		}
	}
	switch name {
	case "up":
		if len(b.menu) > 0 {
			b.sel, b.moved = (b.sel+len(b.menu)-1)%len(b.menu), true
		} else {
			b.history(-1)
		}
	case "down":
		if len(b.menu) > 0 {
			b.sel, b.moved = (b.sel+1)%len(b.menu), true
		} else {
			b.history(1)
		}
	case "left":
		if b.cur > 0 {
			b.cur--
		}
	case "right":
		if b.cur < len(b.buf) {
			b.cur++
		}
	case "wordleft":
		for b.cur > 0 && b.buf[b.cur-1] == ' ' {
			b.cur--
		}
		for b.cur > 0 && b.buf[b.cur-1] != ' ' {
			b.cur--
		}
	case "wordright":
		for b.cur < len(b.buf) && b.buf[b.cur] == ' ' {
			b.cur++
		}
		for b.cur < len(b.buf) && b.buf[b.cur] != ' ' {
			b.cur++
		}
	case "home":
		b.cur = 0
	case "end":
		b.cur = len(b.buf)
	case "delete":
		if b.cur < len(b.buf) {
			b.buf = append(b.buf[:b.cur], b.buf[b.cur+1:]...)
			b.changed()
		}
	case "killword":
		b.control(0x17)
	case "newline":
		b.insert("\n")
	case "paste":
		b.paste = true
	case "backtab":
		b.r.cycleMode()
	case "esc":
		switch {
		case len(b.menu) > 0:
			b.menuOff = true
		case b.r.busy && !b.r.asking:
			b.r.stopTurn()
		case b.r.asking:
			b.fail(context.Canceled)
		}
	}
}

func (b *bar) control(c byte) {
	b.fresh()
	if p := b.panel; p != nil {
		switch c {
		case '\r':
			p.note = ""
			p.enter()
			return
		case 0x03: // Ctrl-C closes the settings, whatever page is open
			b.panel, b.buf, b.cur = nil, nil, 0
			return
		case '\t', '\n', 0x10, 0x0e, 0x14, 0x04:
			return
		}
	}
	switch c {
	case '\r':
		b.enter()
	case '\n':
		b.insert("\n")
	case '\t':
		b.accept()
	case 0x7f, 0x08:
		if b.cur > 0 {
			b.buf = append(b.buf[:b.cur-1], b.buf[b.cur:]...)
			b.cur--
			b.changed()
		}
	case 0x01:
		b.cur = 0
	case 0x05:
		b.cur = len(b.buf)
	case 0x02:
		b.named("left")
	case 0x06:
		b.named("right")
	case 0x10:
		b.history(-1)
	case 0x0e:
		b.history(1)
	case 0x0b:
		b.buf = b.buf[:b.cur]
		b.changed()
	case 0x15:
		b.buf, b.cur = b.buf[b.cur:], 0
		b.changed()
	case 0x17:
		end := b.cur
		for b.cur > 0 && b.buf[b.cur-1] == ' ' {
			b.cur--
		}
		for b.cur > 0 && b.buf[b.cur-1] != ' ' {
			b.cur--
		}
		b.buf = append(b.buf[:b.cur], b.buf[end:]...)
		b.changed()
	case 0x14: // Ctrl-T
		b.r.cycleThinking()
	case 0x03: // Ctrl-C
		switch {
		case b.r.busy && !b.r.asking:
			b.r.stopTurn()
		case b.r.asking:
			b.fail(context.Canceled)
		case len(b.buf) > 0:
			b.buf, b.cur = nil, 0
			b.changed()
		default:
			b.fail(io.EOF)
		}
	case 0x04: // Ctrl-D
		if len(b.buf) == 0 {
			if !b.r.busy {
				b.fail(io.EOF)
			}
		} else {
			b.named("delete")
		}
	}
}

func (b *bar) history(d int) {
	if len(b.hist) == 0 {
		return
	}
	if b.hpos == len(b.hist) {
		b.stash = append([]rune{}, b.buf...)
	}
	b.hpos = min(max(b.hpos+d, 0), len(b.hist))
	if b.hpos == len(b.hist) {
		b.buf = append([]rune{}, b.stash...)
	} else {
		b.buf = []rune(b.hist[b.hpos])
	}
	b.cur = len(b.buf)
	b.menuOff = true // looking back through old lines, not asking for a menu
}

// accept puts the picked menu row into the line (Tab).
func (b *bar) accept() bool {
	if len(b.menu) == 0 {
		return false
	}
	it := b.menu[min(b.sel, len(b.menu)-1)]
	fill := []rune(it.fill)
	same := string(b.buf[b.tokAt:]) == it.fill
	b.buf = append(b.buf[:b.tokAt], fill...)
	// A folder stays open for the next part of the path; anything else gets a space after it.
	if !strings.HasSuffix(it.fill, "/") && (b.kind != "command" || commandTakesWords(it.fill)) {
		b.buf = append(b.buf, ' ')
	}
	b.cur = len(b.buf)
	b.changed()
	return !same
}

func (b *bar) enter() {
	if n := len(b.buf); n > 0 && b.buf[n-1] == '\\' && b.cur == n {
		b.buf[n-1] = '\n' // a trailing backslash carries on, as it always did
		return
	}
	// Enter takes the lit row of a command or option menu when the word isn't finished yet.
	if len(b.menu) > 0 && b.kind != "file" {
		it := b.menu[min(b.sel, len(b.menu)-1)]
		word := string(b.buf[b.tokAt:])
		if word != it.fill && (b.moved || word != "" && !b.exact(word)) {
			b.buf = append(b.buf[:b.tokAt], []rune(it.fill)...)
		}
	}
	line := string(b.buf)
	b.buf, b.cur, b.menu = nil, 0, nil
	b.changed()
	r := b.r
	if b.secret {
		// A key: never in the history, never on screen.
		r.freshLine()
		r.write(r.cyan(b.label) + r.dim(fmt.Sprintf("(hidden, %d characters)", len([]rune(line)))) + "\n")
		select {
		case b.lines <- line:
		default:
		}
		return
	}
	switch strings.TrimSpace(line) {
	case "/settings", "/setup", "/config":
		if !r.busy {
			b.openPanel()
			return
		}
	case "/getmytools settings", "/getmytools setup", "/gmt settings":
		if !r.busy {
			b.openPanel()
			b.panel.open("getmytools")
			return
		}
	}
	if t := strings.TrimSpace(line); t != "" && !r.asking && (len(b.hist) == 0 || b.hist[len(b.hist)-1] != t) {
		b.hist = append(b.hist, t)
	}
	b.hpos = len(b.hist)
	shown := strings.ReplaceAll(line, "\n", "\n  ")
	if r.busy && !r.asking {
		// Typed while a reply is being made: the model gets it at its next step.
		t := strings.TrimSpace(line)
		switch {
		case t == "":
		case strings.HasPrefix(t, "/") || strings.HasPrefix(t, "!"):
			r.freshLine()
			r.write(r.dim("  ↳ commands wait until the reply is done. Esc stops it.") + "\n")
		default:
			r.freshLine()
			r.write(r.cyan("› ") + shown + "\n" + r.dim("  ↳ added; the model gets it at its next step") + "\n")
			r.A.AddNote(t)
		}
		return
	}
	r.freshLine()
	r.write(r.cyan(b.label) + shown + "\n")
	select {
	case b.lines <- line:
	default:
	}
}

func (b *bar) exact(word string) bool {
	for _, it := range b.menu {
		if it.fill == word {
			return true
		}
	}
	return false
}

// readLine waits for a line typed on the bar.
func (b *bar) readLine(prompt string) (string, error) {
	r := b.r
	label := strings.TrimLeft(sgrAny.ReplaceAllString(prompt, ""), "\r\n")
	r.mu.Lock()
	if len([]rune(label)) > 24 {
		// A long question goes into the chat; the bar keeps a short mark.
		r.freshLine()
		r.write(prompt + "\n")
		label = "? "
	}
	if label == "" {
		label = "› "
	}
	b.label = label
	b.draw()
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		b.label = "› "
		r.mu.Unlock()
	}()
	tick := time.NewTicker(200 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case line := <-b.lines:
			return line, nil
		case err := <-b.errs:
			return "", err
		case <-tick.C:
			r.mu.Lock()
			wake := b.panel == nil && len(b.buf) == 0 && !r.busy && !r.asking && r.A.HasInbox()
			b.draw()
			r.mu.Unlock()
			if wake {
				return "", errWake
			}
		}
	}
}

// ---- the menu ----

type command struct {
	name, hint string
	words      bool // it takes words after it
}

// commands is what "/" offers, in the order of /help.
var commands = []command{
	{"help", "the list of commands", false},
	{"new", "start a new chat", false},
	{"clear", "start a new chat", false},
	{"settings", "a menu: model servers, default model, MCP servers and keys, skills, theme", false},
	{"assistant", "Hermes Studio's overall coordinator: status, or words it passes to the project that fits", true},
	{"model", "show or change the model", true},
	{"models", "list the server's models", false},
	{"mode", "what needs your Yes: ask, edits, lite, full, plan", true},
	{"trust", "you checked what the auditor flagged: stop asking before every change", false},
	{"tools", "the model's tools", false},
	{"mcp", "the house's MCP servers", false},
	{"skills", "skills the model can read", false},
	{"compact", "shorten the chat now, or set when it shortens by itself", true},
	{"context", "how full the context is, tokens, cost, speed", false},
	{"resume", "list saved chats here, or open one", true},
	{"ctx", "Argos saved contexts: save, restore, list", true},
	{"file", "attach a file to your next message", true},
	{"thinking", "how much of the model's thinking you see: off, lite, full", true},
	{"effort", "how hard the model thinks", true},
	{"pull", "bring files changed in the Workshop room into this folder", false},
	{"markdown", "replies styled or as written", true},
	{"theme", "colours", true},
	{"coordinator", "may chats on this PC read and ask each other", true},
	{"getmytools", "turn the tool picker on or off (house tools behind get_tool); settings, status", true},
	{"cd", "change the working folder", true},
	{"init", "have the model write AGENTS.md for this folder", false},
	{"exit", "leave", false},
}

func commandTakesWords(fill string) bool {
	for _, c := range commands {
		if "/"+c.name == fill {
			return c.words
		}
	}
	return true // your own commands may take words
}

// match keeps the items that start with what was typed, then those that only hold it.
func match(all []item, typed string) []item {
	typed = strings.ToLower(typed)
	var first, rest []item
	for _, it := range all {
		t := strings.ToLower(it.fill)
		switch {
		case strings.HasPrefix(t, typed):
			first = append(first, it)
		case strings.Contains(t, strings.TrimPrefix(typed, "/")):
			rest = append(rest, it)
		}
	}
	return append(first, rest...)
}

// ownCommands lists the person's own /name commands (Markdown files).
func ownCommands(dirs []string) []item {
	var out []item
	seen := map[string]bool{}
	for _, dir := range dirs {
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			name := strings.TrimSuffix(e.Name(), ".md")
			if e.IsDir() || name == e.Name() || seen[name] {
				continue
			}
			seen[name] = true
			out = append(out, item{text: "/" + name, hint: "your own command", fill: "/" + name})
		}
	}
	return out
}

// options is what a command offers after its name.
func (b *bar) options(name string) []item {
	a := b.r.A
	list := func(hints map[string]string, names ...string) []item {
		out := make([]item, 0, len(names))
		for _, n := range names {
			out = append(out, item{text: n, hint: hints[n], fill: n})
		}
		return out
	}
	switch name {
	case "mode":
		return list(map[string]string{"plan": "look only", "ask": "ask before anything that changes something", "edits": "file edits here are fine, commands are asked",
			"lite": "what stays in this folder runs, the rest is asked", "full": "no questions, except commands that can wreck the machine"},
			agent.ModePlan, agent.ModeAsk, agent.ModeEdits, agent.ModeLite, agent.ModeFull)
	case "thinking":
		return list(map[string]string{"off": "none", "lite": "one line", "full": "all of it"}, "off", "lite", "full")
	case "effort":
		return list(nil, append([]string{"off"}, config.Efforts...)...)
	case "markdown", "coordinator":
		return list(nil, "on", "off")
	case "getmytools", "gmt":
		return list(map[string]string{"on": "house tools behind get_tool", "off": "house tools in the list", "status": "on or off, what was handed",
			"settings": "full or lite, models, tools per ask, memory", "studio": "follow the linked Studio's Settings → Tools", "forget": "wipe what it learned", "tools": "the house tools by app and tag", "examples": "write example asks per tool once (better embedding picks)",
			"full": "a chat model reads the whole toolbox and picks", "lite": "a ranker scores the tools, code picks"}, "on", "off", "status", "settings", "full", "lite", "studio", "tools", "examples", "forget")
	case "theme":
		return list(nil, ThemeNames()...)
	case "compact":
		return list(map[string]string{"at 60": "shorten by itself at 60% full", "at 70": "at 70%", "at 80": "at 80% (the default)", "at 90": "at 90%"}, "at 60", "at 70", "at 80", "at 90")
	case "ctx":
		return list(nil, "save", "restore", "list", "new")
	case "model":
		if !b.asked {
			b.asked = true
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
				defer cancel()
				ids, err := a.Client.Models(ctx)
				if err != nil {
					return
				}
				b.r.mu.Lock()
				b.models = ids
				if b.r.bar == b {
					b.draw()
				}
				b.r.mu.Unlock()
			}()
		}
		return list(nil, b.models...)
	case "resume":
		var out []item
		for _, m := range a.Store.List(a.Env.Cwd()) {
			out = append(out, item{text: m.ID, hint: m.Title, fill: m.ID})
		}
		return out
	}
	return nil
}

// files lists what a path could become. onlyDirs is for /cd.
func files(cwd, typed string, onlyDirs bool) []item {
	dir, part := filepath.Split(typed)
	look := dir
	if strings.HasPrefix(look, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			look = filepath.Join(home, look[2:])
		}
	}
	if !filepath.IsAbs(look) {
		look = filepath.Join(cwd, look)
	}
	entries, err := os.ReadDir(look)
	if err != nil {
		return nil
	}
	var first, rest []item
	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, ".") && !strings.HasPrefix(part, ".") {
			continue
		}
		isDir := e.IsDir()
		if !isDir && e.Type()&os.ModeSymlink != 0 {
			if st, err := os.Stat(filepath.Join(look, name)); err == nil {
				isDir = st.IsDir()
			}
		}
		if onlyDirs && !isDir {
			continue
		}
		show := name
		if isDir {
			show += "/"
		}
		it := item{text: show, fill: dir + show}
		low, p := strings.ToLower(name), strings.ToLower(part)
		switch {
		case strings.HasPrefix(low, p):
			first = append(first, it)
		case strings.Contains(low, p):
			rest = append(rest, it)
		}
		if len(first)+len(rest) >= 200 {
			break
		}
	}
	return append(first, rest...)
}

// suggest works out the menu for the text before the cursor. Call with r.mu held.
func (b *bar) suggest() {
	b.menu, b.kind = nil, ""
	r := b.r
	if b.panel != nil {
		return
	}
	if b.menuOff || r.asking || b.cur != len(b.buf) || strings.ContainsRune(string(b.buf), '\n') {
		return
	}
	text := string(b.buf)
	cwd := r.A.Env.Cwd()
	if strings.HasPrefix(text, "/") {
		name, rest, spaced := strings.Cut(text[1:], " ")
		if !spaced {
			all := make([]item, 0, len(commands))
			for _, c := range commands {
				all = append(all, item{text: "/" + c.name, hint: c.hint, fill: "/" + c.name})
			}
			home, _ := os.UserHomeDir()
			all = append(all, ownCommands([]string{filepath.Join(cwd, ".studio", "commands"), filepath.Join(cwd, ".claude", "commands"),
				filepath.Join(r.A.Cfg.Home, "commands"), filepath.Join(home, ".claude", "commands")})...)
			b.menu, b.kind, b.tokAt = match(all, text), "command", 0
			return
		}
		b.tokAt = len([]rune(name)) + 2
		switch name {
		case "cd", "file":
			b.menu, b.kind = files(cwd, rest, name == "cd"), "file"
		default:
			b.menu, b.kind = match(b.options(name), rest), "option"
		}
		return
	}
	// A word that starts with @ is a file to attach.
	at := strings.LastIndexAny(text, " \t") + 1
	word := text[at:]
	switch {
	case strings.HasPrefix(word, "@"):
		b.tokAt = len([]rune(text[:at])) + 1
		b.menu, b.kind = files(cwd, word[1:], false), "file"
	case !strings.HasPrefix(text, "!") && len(word) >= 3 && strings.ContainsAny(word, "./") && !strings.Contains(word, "://"):
		// A word that looks like a file name: offer the files it could be.
		// Only names that start with it, so a sentence's full stop opens nothing.
		dir, part := filepath.Split(word)
		var hits []item
		for _, it := range files(cwd, word, false) {
			if strings.HasPrefix(strings.ToLower(it.fill), strings.ToLower(dir+part)) && it.fill != word {
				hits = append(hits, it)
			}
		}
		if len(hits) > 0 && (dir != "" || !strings.HasSuffix(word, ".")) {
			b.tokAt = len([]rune(text[:at]))
			b.menu, b.kind = hits, "file"
		}
	}
}

// ---- drawing ----

func clipRunes(s string, n int) string {
	if n <= 0 {
		return ""
	}
	if rs := []rune(s); len(rs) > n {
		return string(rs[:n-1]) + "…"
	}
	return s
}

// meter is the context line: filled as the context fills, with a mark where the chat shortens itself.
func meterCells(used, total, compactAt, cells int) (fill, mark int) {
	if total <= 0 || cells <= 0 {
		return 0, -1
	}
	fill = used * cells / total
	if used > 0 && fill == 0 {
		fill = 1
	}
	fill = min(fill, cells)
	mark = min(compactAt*cells/100, cells-1)
	return fill, mark
}

// footParts are the footer's pieces, most important first: each is (plain text, styled text).
func (b *bar) footParts() [][2]string {
	r, a := b.r, b.r.A
	var parts [][2]string
	used, total, at := a.ContextUsed(), a.Cfg.ContextTokens, a.Cfg.CompactPercent()
	if total > 0 {
		cells := 16
		if b.w < 120 {
			cells = 10
		}
		fill, mark := meterCells(used, total, at, cells)
		pct := used * 100 / total
		near := pct >= at-10
		var plain, styled strings.Builder
		for i := 0; i < cells; i++ {
			ch, paint := "─", r.dim
			switch {
			case i < fill && near:
				ch, paint = "━", r.red
			case i < fill:
				ch, paint = "━", r.gold
			case i == mark:
				ch = "┊"
			}
			plain.WriteString(ch)
			styled.WriteString(paint(ch))
		}
		words := fmt.Sprintf(" %d%% of %s", pct, kilo(total))
		note := fmt.Sprintf(" · shortens at %d%%", at)
		paint := r.dim
		if near {
			note, paint = fmt.Sprintf(" · shortens soon (at %d%%)", at), r.red
		}
		if r.compacted > 0 && time.Since(r.compactedAt) < 2*time.Minute {
			note, paint = " · just shortened", r.gold
		}
		parts = append(parts, [2]string{plain.String() + words + note, styled.String() + r.dim(words) + paint(note)})
	} else {
		t := "context " + kilo(used) + " used"
		parts = append(parts, [2]string{t, r.dim(t)})
	}
	model := clipRunes(a.Model, 30)
	parts = append(parts, [2]string{model, r.dim(model)})
	mode := "mode " + a.Policy.Mode()
	paint := r.dim
	if a.Policy.Mode() == agent.ModeFull {
		paint = r.gold
	}
	parts = append(parts, [2]string{mode, paint(mode)})
	aud, paint := "auditor off", r.dim
	switch {
	case a.Policy.Tainted() != "":
		aud, paint = "auditor: careful (/trust)", r.red
	case a.Shield != nil && a.Cfg.Guard.CommandModel != "":
		aud = "auditor on (text, commands)"
	case a.Shield != nil:
		aud = "auditor on"
	case a.Cfg.Guard.CommandModel != "":
		aud = "auditor on (commands)"
	}
	parts = append(parts, [2]string{aud, paint(aud)})
	think := "thinking " + r.think
	if a.Effort != "" {
		think += " · effort " + a.Effort
	}
	parts = append(parts, [2]string{think, r.dim(think)})
	return parts
}

func (b *bar) footer() string {
	var out string
	n := 1
	for i, p := range b.footParts() {
		sep := ""
		if i > 0 {
			sep = " · "
		}
		w := len([]rune(sep + p[0]))
		if n+w > b.w-1 {
			if i == 0 {
				out = " " + clipRunes(p[0], b.w-2)
			}
			break
		}
		if i == 0 {
			out = " " + p[1]
		} else {
			out += b.r.dim(sep) + p[1]
		}
		n += w
	}
	return out
}

func (b *bar) rule() string {
	r := b.r
	var words string
	switch {
	case b.panel != nil && b.panel.edit != nil:
		words = " " + b.panel.title() + " · Enter saves · Esc cancels "
	case b.panel != nil:
		words = " " + b.panel.title() + " · ↑↓ move · Enter picks · Esc back · type to narrow "
	case r.asking:
		words = " answer below · Esc cancels "
	case r.busy:
		r.frame++
		words = fmt.Sprintf(" %s %s · %s · Esc stops · type to add a note ", spin[r.frame%len(spin)], r.doing, time.Since(r.since).Round(time.Second))
	case len(b.buf) == 0:
		words = " / commands · @ files · !cmd runs it · ! alone opens your shell · Tab completes "
	}
	// The folder the model works in sits at the right end of the rule.
	where := ""
	if cwd := r.A.Env.Cwd(); cwd != "" {
		if home, err := os.UserHomeDir(); err == nil && home != "/" && strings.HasPrefix(cwd, home) {
			cwd = "~" + cwd[len(home):]
		}
		if rs := []rune(cwd); len(rs) > 32 {
			cwd = "…" + string(rs[len(rs)-31:])
		}
		where = " " + cwd + " "
	}
	if len([]rune(words))+len([]rune(where))+8 > b.w {
		where = ""
	}
	tail := 0
	if where != "" {
		tail = 2
	}
	words = clipRunes(words, b.w-6-len([]rune(where)))
	fill := strings.Repeat("─", max(b.w-2-tail-len([]rune(words))-len([]rune(where)), 0))
	end := where + strings.Repeat("─", tail)
	if r.busy && !r.asking {
		return r.dim("──") + r.gold(words) + r.dim(fill+end)
	}
	if b.panel != nil {
		return r.dim("──") + r.gold(words) + r.dim(fill+end)
	}
	return r.dim("──" + words + fill + end)
}

// draw paints the bar. Call with r.mu held.
func (b *bar) draw() {
	r := b.r
	b.suggest()
	if len(b.menu) > 0 {
		b.sel = min(b.sel, len(b.menu)-1)
	}
	menu, sel, most, note := b.menu, b.sel, menuMax, ""
	label, typed := b.label, string(b.buf)
	if b.secret {
		typed = strings.Repeat("•", len(b.buf))
	}
	if p := b.panel; p != nil {
		rows := p.shown()
		if b.panel == nil { // the page closed itself
			b.draw()
			return
		}
		menu = make([]item, 0, len(rows))
		for _, row := range rows {
			menu = append(menu, item{text: row.text, hint: row.hint})
		}
		p.sel = min(p.sel, max(len(menu)-1, 0))
		sel, most = p.sel, max(min(panelMax, b.h-barFixed-5), 3)
		note = p.note
		if p.busy != "" {
			note = p.busy
		}
		label = "narrow › "
		if p.edit != nil {
			label = p.edit.label + ": "
			if p.edit.secret {
				typed = strings.Repeat("•", len(b.buf))
			}
		}
		if len([]rune(label)) > b.w/2 {
			note, label = strings.TrimSuffix(label, ": "), "› "
		}
	}
	m := min(len(menu), most)
	extra := 0
	if note != "" {
		extra = 1
	}
	b.omu.Lock()
	defer b.omu.Unlock()
	var s strings.Builder
	s.WriteString("\x1b[?25l")
	if w, h, err := term.GetSize(r.fd); err == nil && (w != b.w || h != b.h) && h >= barFixed+menuMax+2 && w >= 20 {
		// The window changed size: let go and take the bottom rows again.
		// Where the old bar ended up is the terminal's choice, so nothing is
		// wiped in place: what is on the screen rolls up into the scrollback
		// and the chat carries on from the top of a clean screen.
		fmt.Fprintf(b.out, "\x1b[r\x1b[%d;1H%s\x1b[H", h, strings.Repeat("\n", h))
		b.layout(w, h)
	}
	if want := barFixed + m + extra; want != b.rows {
		if want > b.rows {
			d := want - b.rows
			// Push the chat up out of the rows the menu needs.
			fmt.Fprintf(&s, "\x1b8%s\x1b[%dA\x1b7", strings.Repeat("\n", d), d)
		}
		fmt.Fprintf(&s, "\x1b[1;%dr", b.h-want)
		for row := b.h - max(want, b.rows) + 1; row <= b.h; row++ {
			fmt.Fprintf(&s, "\x1b[%d;1H\x1b[2K", row)
		}
		b.rows = want
	}
	top := b.h - b.rows + 1
	fmt.Fprintf(&s, "\x1b[%d;1H\x1b[2K%s", top, b.rule())
	// The line being typed, with a window that follows the cursor when it is long.
	lab := []rune(label)
	room := max(b.w-len(lab)-1, 8)
	start := 0
	if b.cur > room-1 {
		start = b.cur - room + 1
	}
	end := min(len(b.buf), start+room)
	shown := strings.ReplaceAll(string([]rune(typed)[start:end]), "\n", "⏎")
	paint := r.cyan
	if r.asking || b.panel != nil {
		paint = r.gold
	}
	fmt.Fprintf(&s, "\x1b[%d;1H\x1b[2K%s%s", top+1, paint(label), shown)
	if note != "" {
		paintNote := r.dim
		if b.panel != nil && b.panel.bad {
			paintNote = r.red
		}
		fmt.Fprintf(&s, "\x1b[%d;1H\x1b[2K%s", top+2, paintNote("  "+clipRunes(note, b.w-3)))
	}
	// The menu, with a window that follows the lit row.
	first := 0
	if sel >= m {
		first = sel - m + 1
	}
	for i := 0; i < m; i++ {
		it := menu[first+i]
		more := ""
		if i == m-1 && len(menu) > first+m {
			more = fmt.Sprintf("  (+%d more)", len(menu)-first-m)
		}
		// The whole row stays on one line: a row that wraps writes over the chat.
		text := clipRunes(it.text, b.w-4-len(more))
		hint := clipRunes(it.hint, b.w-6-len([]rune(text))-len(more))
		row := "  " + text
		if first+i == sel {
			row = r.gold("▸ " + text)
		}
		if hint != "" {
			row += "  " + r.dim(hint)
		}
		row += r.dim(more)
		fmt.Fprintf(&s, "\x1b[%d;1H\x1b[2K%s", top+2+extra+i, row)
	}
	fmt.Fprintf(&s, "\x1b[%d;1H\x1b[2K%s", b.h, b.footer())
	b.curRow, b.curCol = top+1, len(lab)+(b.cur-start)+1
	s.WriteString(b.home() + "\x1b[?25h")
	io.WriteString(b.out, s.String())
}

// cycleThinking is Ctrl-T: off, lite, full. Call with r.mu held.
func (r *REPL) cycleThinking() {
	next := map[string]string{"off": "lite", "lite": "full", "full": "off"}[r.think]
	if next == "" {
		next = "lite"
	}
	r.think = next
}

// cycleMode is Shift+Tab: plan, ask, edits, lite. Full is never one key away: /mode full.
func (r *REPL) cycleMode() {
	if r.busy {
		return
	}
	order := []string{agent.ModePlan, agent.ModeAsk, agent.ModeEdits, agent.ModeLite}
	now := r.A.Policy.Mode()
	next := order[0]
	for k, m := range order {
		if m == now {
			next = order[(k+1)%len(order)]
		}
	}
	r.A.Policy.SetMode(next)
	r.A.Rebuild()
}
