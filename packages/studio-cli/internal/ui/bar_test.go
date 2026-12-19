package ui

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/agent"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/guard"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/mcp"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/tools"
)

// barIn is a bar on a made-up 100x30 terminal in dir, with nothing drawn.
func barIn(t *testing.T, dir string) (*bar, *bytes.Buffer) {
	t.Helper()
	t.Setenv("HOME", t.TempDir())
	chat := &bytes.Buffer{}
	cfg := &config.Config{Home: t.TempDir(), ContextTokens: 32000}
	a := &agent.Agent{Env: tools.NewEnv(dir, dir, 10), Cfg: cfg, Model: "gemma-4-26b", Policy: agent.NewPolicy(agent.ModeAsk, nil, nil)}
	r := &REPL{Out: chat, A: a, think: "lite"}
	b := &bar{r: r, out: &bytes.Buffer{}, w: 100, h: 30, rows: barFixed, label: "› ", lines: make(chan string, 16), errs: make(chan error, 4)}
	r.bar = b
	return b, chat
}

func (b *bar) typeKeys(s string) {
	b.keys([]byte(s))
	b.escAlone() // what the keyboard reader does a moment after a lone Esc
	b.suggest()
}

func fills(items []item) []string {
	out := make([]string, 0, len(items))
	for _, it := range items {
		out = append(out, it.fill)
	}
	return out
}

func TestBar_EscapeSequences(t *testing.T) {
	for seq, want := range map[string]string{
		"\x1b[A": "up", "\x1b[B": "down", "\x1bOA": "up", "\x1b[Z": "backtab", "\x1b[3~": "delete",
		"\x1b[200~": "paste", "\x1b\r": "newline", "\x1b[13;2u": "newline", "\x1b[1;5D": "wordleft", "\x1bb": "wordleft", "\x1b\x7f": "killword",
	} {
		n, name := escape([]byte(seq + "x"))
		if name != want || n != len(seq) {
			t.Errorf("%q: got %q (%d bytes), want %q (%d)", seq, name, n, want, len(seq))
		}
	}
	b, _ := barIn(t, t.TempDir())
	b.keys([]byte("/mo\x1b")) // Shift+Tab arriving one byte at a time is not Esc and two letters
	b.keys([]byte("["))
	b.keys([]byte("Z"))
	if string(b.buf) != "/mo" || b.menuOff || b.r.A.Policy.Mode() == agent.ModeAsk {
		t.Errorf("slow Shift+Tab: line %q, menu closed %v, mode %s", string(b.buf), b.menuOff, b.r.A.Policy.Mode())
	}
	if n, _ := escape([]byte("\x1b[1;")); n != 0 {
		t.Errorf("half a sequence must wait for the rest, got %d", n)
	}
}

func TestBar_KeysEditTheLine(t *testing.T) {
	b, _ := barIn(t, t.TempDir())
	b.typeKeys("helo wrld")
	b.typeKeys("\x1b[D\x1b[D\x1b[Do") // three left, then the missing letter
	b.typeKeys("\x01\x1b[C\x1b[C\x1b[Cl")
	if got := string(b.buf); got != "hello world" {
		t.Fatalf("line %q", got)
	}
	b.typeKeys("\x05 again\x17") // end, a word, Ctrl-W takes it back
	if got := string(b.buf); got != "hello world " {
		t.Fatalf("after Ctrl-W %q", got)
	}
	// A sequence and a letter with an accent, each cut in two reads.
	b.typeKeys("\x1b[")
	b.typeKeys("D")
	b.typeKeys("\xc3")
	b.typeKeys("\xa9")
	if got := string(b.buf); got != "hello worldé " {
		t.Fatalf("split input %q", got)
	}
}

func TestBar_PasteKeepsNewLinesAndSendsNothing(t *testing.T) {
	b, chat := barIn(t, t.TempDir())
	b.typeKeys("\x1b[200~one\r\ntwo\rthree /help\x1b[20")
	b.typeKeys("1~")
	if got := string(b.buf); got != "one\ntwo\nthree /help" {
		t.Fatalf("pasted %q", got)
	}
	if len(b.lines) != 0 || chat.Len() != 0 {
		t.Fatal("a paste must not send the line")
	}
	if len(b.menu) != 0 {
		t.Fatal("no menu on a line with several lines")
	}
}

func TestBar_SlashMenuMatchesAsYouType(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, ".studio", "commands"), 0o755)
	os.WriteFile(filepath.Join(dir, ".studio", "commands", "deploy.md"), []byte("ship it"), 0o644)
	b, _ := barIn(t, dir)
	b.typeKeys("/")
	if len(b.menu) != len(commands)+1 || b.menu[0].fill != "/help" || b.kind != "command" {
		t.Fatalf("/ should list every command and the person's own: %d rows, first %q", len(b.menu), b.menu[0].fill)
	}
	b.typeKeys("mo")
	if got := fills(b.menu); strings.Join(got, " ") != "/model /models /mode" {
		t.Fatalf("/mo gave %v", got)
	}
	b.typeKeys("\x7f\x7fpl") // contains, not starts with
	if got := fills(b.menu); len(got) != 1 || got[0] != "/deploy" {
		t.Fatalf("/pl gave %v", got)
	}
	b.typeKeys("\x1b") // Esc closes it until the text changes
	if len(b.menu) != 0 {
		t.Fatal("Esc should close the menu")
	}
	b.typeKeys("\x7f")
	if len(b.menu) == 0 {
		t.Fatal("the menu comes back when the text changes")
	}
}

func TestBar_OptionsAfterACommand(t *testing.T) {
	b, _ := barIn(t, t.TempDir())
	b.typeKeys("/thinking ")
	if got := strings.Join(fills(b.menu), " "); got != "off lite full" || b.kind != "option" {
		t.Fatalf("/thinking offers %q", got)
	}
	b.typeKeys("f")
	if got := fills(b.menu); len(got) != 2 || got[0] != "full" { // "full" starts with f, "off" only holds it
		t.Fatalf("/thinking f gave %v", got)
	}
	b.typeKeys("\t")
	if got := string(b.buf); got != "/thinking full " {
		t.Fatalf("Tab filled %q", got)
	}
	b.buf, b.cur = nil, 0
	b.typeKeys("/theme fo")
	if got := fills(b.menu); len(got) == 0 || got[0] != "forest" {
		t.Fatalf("/theme fo gave %v", got)
	}
	b.buf, b.cur = nil, 0
	b.typeKeys("/mode ")
	if got := strings.Join(fills(b.menu), " "); got != "plan ask edits lite full" {
		t.Fatalf("/mode offers %q", got)
	}
}

func TestBar_EnterTakesTheLitRow(t *testing.T) {
	b, chat := barIn(t, t.TempDir())
	b.typeKeys("/the\r")
	if got := <-b.lines; got != "/theme" {
		t.Fatalf("Enter on /the sent %q", got)
	}
	b.typeKeys("/mode \x1b[B\x1b[B\r") // down twice: edits
	if got := <-b.lines; got != "/mode edits" {
		t.Fatalf("picked row sent %q", got)
	}
	// A whole command is sent as typed, not swapped for the first row.
	b.typeKeys("/model\r")
	if got := <-b.lines; got != "/model" {
		t.Fatalf("/model sent %q", got)
	}
	if !strings.Contains(chat.String(), "/mode edits") {
		t.Fatalf("the sent line should be shown in the chat: %q", chat.String())
	}
	if len(b.hist) != 3 {
		t.Fatalf("history holds %v", b.hist)
	}
	b.typeKeys("\x1b[A")
	if string(b.buf) != "/model" {
		t.Fatalf("Up should bring back the last line, got %q", string(b.buf))
	}
}

func TestBar_FilesAfterAt(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "docs"), 0o755)
	os.WriteFile(filepath.Join(dir, "docs", "plan.md"), nil, 0o644)
	os.WriteFile(filepath.Join(dir, "notes.txt"), nil, 0o644)
	os.WriteFile(filepath.Join(dir, ".env"), nil, 0o644)
	b, _ := barIn(t, dir)
	b.typeKeys("look at @")
	if got := strings.Join(fills(b.menu), " "); got != "docs/ notes.txt" || b.kind != "file" {
		t.Fatalf("@ offers %q (hidden files only when asked for)", got)
	}
	b.typeKeys("do\t")
	if got := string(b.buf); got != "look at @docs/" {
		t.Fatalf("a folder stays open: %q", got)
	}
	b.suggest()
	b.typeKeys("\t")
	if got := string(b.buf); got != "look at @docs/plan.md " {
		t.Fatalf("file filled as %q", got)
	}
	// Enter on a file menu sends what was typed: a message is not a pick.
	b.buf, b.cur = nil, 0
	b.typeKeys("see @no\r")
	if got := <-b.lines; got != "see @no" {
		t.Fatalf("sent %q", got)
	}
	// /cd offers folders only.
	b.typeKeys("/cd ")
	if got := strings.Join(fills(b.menu), " "); got != "docs/" {
		t.Fatalf("/cd offers %q", got)
	}
}

func TestBar_TypedWhileItWorksBecomesANote(t *testing.T) {
	b, chat := barIn(t, t.TempDir())
	b.r.busy = true
	b.typeKeys("use the other file\r")
	if len(b.lines) != 0 {
		t.Fatal("a line typed during a reply must not start a new turn")
	}
	if !b.r.A.HasInbox() || !strings.Contains(chat.String(), "added") {
		t.Fatalf("the note should wait for the model: %q", chat.String())
	}
	chat.Reset()
	b.typeKeys("/mode full\r")
	if len(b.lines) != 0 || !strings.Contains(chat.String(), "commands wait") {
		t.Fatalf("a command typed during a reply must not run: %q", chat.String())
	}
	if b.r.A.Policy.Mode() != agent.ModeAsk {
		t.Fatal("the mode changed during a reply")
	}
}

func TestBar_KeysThatStopAndSwitch(t *testing.T) {
	b, _ := barIn(t, t.TempDir())
	stopped := 0
	b.r.busy, b.r.cancelTurn = true, func() { stopped++ }
	b.typeKeys("\x1b")
	b.typeKeys("\x03")
	if stopped != 2 {
		t.Fatalf("Esc and Ctrl-C should each stop the reply, stopped %d", stopped)
	}
	b.typeKeys("\x1b[Z")
	if b.r.A.Policy.Mode() != agent.ModeAsk {
		t.Fatal("Shift+Tab must not change the mode during a reply")
	}
	b.typeKeys("\x14")
	if b.r.think != "full" {
		t.Fatalf("Ctrl-T: thinking %q, want full", b.r.think)
	}
	// An ask is cancelled, the reply is not stopped a third time.
	b.r.asking = true
	b.typeKeys("\x1b")
	select {
	case <-b.errs:
	default:
		t.Fatal("Esc at a question should cancel it")
	}
	if stopped != 2 {
		t.Fatal("Esc at a question stopped the reply")
	}
	// At rest: Ctrl-C clears the line first, then leaves.
	b.r.busy, b.r.asking = false, false
	b.typeKeys("abc\x03")
	if len(b.buf) != 0 || len(b.errs) != 0 {
		t.Fatal("Ctrl-C should clear a typed line and stay")
	}
	b.typeKeys("\x03")
	if len(b.errs) != 1 {
		t.Fatal("Ctrl-C on an empty line leaves")
	}
}

func TestBar_ShiftTabNeverReachesFull(t *testing.T) {
	b, _ := barIn(t, t.TempDir())
	b.r.A.Policy = agent.NewPolicy(agent.ModePlan, nil, nil)
	seen := []string{}
	for i := 0; i < 8; i++ {
		b.typeKeys("\x1b[Z")
		seen = append(seen, b.r.A.Policy.Mode())
	}
	if strings.Join(seen[:4], " ") != "ask edits lite plan" {
		t.Fatalf("Shift+Tab order %v", seen)
	}
	if strings.Contains(strings.Join(seen, " "), agent.ModeFull) {
		t.Fatalf("Shift+Tab reached full: %v", seen)
	}
}

func TestBar_MeterAndFooter(t *testing.T) {
	if fill, mark := meterCells(0, 32000, 80, 10); fill != 0 || mark != 8 {
		t.Errorf("empty: fill %d mark %d", fill, mark)
	}
	if fill, _ := meterCells(100, 32000, 80, 10); fill != 1 {
		t.Errorf("a used context shows at least one cell, got %d", fill)
	}
	if fill, _ := meterCells(40000, 32000, 80, 10); fill != 10 {
		t.Errorf("over full stays in the line, got %d", fill)
	}
	if fill, mark := meterCells(5, 0, 80, 10); fill != 0 || mark != -1 {
		t.Errorf("no known size: fill %d mark %d", fill, mark)
	}

	b, _ := barIn(t, t.TempDir())
	foot := b.footer()
	for _, want := range []string{"of 32", "shortens at 80%", "gemma-4-26b", "mode ask", "auditor off", "thinking lite"} {
		if !strings.Contains(foot, want) {
			t.Errorf("footer %q lacks %q", foot, want)
		}
	}
	b.w = 140
	b.r.A.Shield = &guard.Shield{URL: "http://guard"}
	b.r.A.Effort = "low"
	b.r.think = "off"
	if foot = b.footer(); !strings.Contains(foot, "auditor on") || !strings.Contains(foot, "thinking off · effort low") {
		t.Errorf("footer %q", foot)
	}
	b.r.A.Policy.Taint("README.md")
	if foot = b.footer(); !strings.Contains(foot, "auditor: careful (/trust)") {
		t.Errorf("after a flag the footer should say careful: %q", foot)
	}
	// A narrow window drops pieces from the end, never the meter.
	b.w = 44
	foot = b.footer()
	if !strings.Contains(foot, "shortens at") || strings.Contains(foot, "thinking") || len([]rune(foot)) > 44 {
		t.Errorf("narrow footer %q", foot)
	}
}

func TestBar_Wanted(t *testing.T) {
	yes, no := true, false
	t.Setenv("TERM", "xterm-256color")
	t.Setenv("STUDIO_CLI_BAR", "")
	cfg := &config.Config{}
	if !barWanted(cfg, true, "linux") || barWanted(cfg, false, "linux") {
		t.Error("on for a terminal, off for a pipe")
	}
	if barWanted(cfg, true, "windows") {
		t.Error("Windows is opt-in")
	}
	if !barWanted(&config.Config{Bar: &yes}, true, "windows") || barWanted(&config.Config{Bar: &no}, true, "linux") {
		t.Error("the config switch decides")
	}
	t.Setenv("STUDIO_CLI_BAR", "off")
	if barWanted(&config.Config{Bar: &yes}, true, "linux") {
		t.Error("STUDIO_CLI_BAR=off wins")
	}
	t.Setenv("STUDIO_CLI_BAR", "on")
	t.Setenv("TERM", "dumb")
	if barWanted(cfg, true, "linux") {
		t.Error("never on a dumb terminal")
	}
}

func TestBar_OutputGoesAboveTheBar(t *testing.T) {
	b, _ := barIn(t, t.TempDir())
	term := b.out.(*bytes.Buffer)
	b.curRow, b.curCol = 28, 3
	barOut{b}.Write([]byte("one\ntwo\r\n"))
	got := term.String()
	if !strings.Contains(got, "\x1b8one\r\ntwo\r\n\x1b7") || strings.Contains(got, "\r\r\n") {
		t.Errorf("chat text should go to the saved place with full line ends: %q", got)
	}
	if !strings.HasSuffix(got, "\x1b[28;3H\x1b[?25h") {
		t.Errorf("the cursor should go back to the bar: %q", got)
	}
}

// ---- /settings ----

func (b *bar) rowTexts() []string {
	var out []string
	for _, r := range b.panel.shown() {
		out = append(out, r.text)
	}
	return out
}

func (b *bar) pick(t *testing.T, text string) {
	t.Helper()
	for i, r := range b.panel.shown() {
		if strings.Contains(r.text, text) {
			b.panel.sel = i
			b.typeKeys("\r")
			return
		}
	}
	t.Fatalf("no row %q in %v", text, b.rowTexts())
}

func TestPanel_AddAServerWithAPastedKey(t *testing.T) {
	b, chat := barIn(t, t.TempDir())
	cfg := b.r.A.Cfg
	cfg.Path = filepath.Join(cfg.Home, "config.json")
	cfg.Providers = map[string]config.Provider{"argos": {BaseURL: "http://argos:8080/v1", Model: "gemma-4-26b"}}
	cfg.Provider = "argos"
	cfg.MCP = map[string]config.MCPServer{}
	b.r.A.Client = &llm.Client{BaseURL: "http://argos:8080/v1"}

	b.typeKeys("/settings\r")
	if b.panel == nil || len(b.lines) != 0 || chat.Len() != 0 {
		t.Fatal("/settings should open the menu and send nothing to the chat")
	}
	b.pick(t, "Model servers")
	b.pick(t, "Add a model server")
	b.typeKeys("Open Router!\r")
	b.typeKeys("\x15https://openrouter.ai/api/v1/\r")
	if b.panel.edit == nil || !b.panel.edit.secret {
		t.Fatal("the key field should hide what is typed")
	}
	b.typeKeys("sk-or-secret-123\r")
	p, ok := cfg.Providers["openrouter"]
	if !ok || p.BaseURL != "https://openrouter.ai/api/v1" || p.KeyEnv != "STUDIO_CLI_KEY_OPENROUTER" {
		t.Fatalf("saved server %+v", cfg.Providers)
	}
	if config.Getenv(p.KeyEnv) != "sk-or-secret-123" || os.Getenv(p.KeyEnv) != "" {
		t.Fatal("the key should be readable by Studio-cli and not put into the environment the model's bash inherits")
	}
	raw, _ := os.ReadFile(cfg.Path)
	if strings.Contains(string(raw), "sk-or-secret") || !strings.Contains(string(raw), "openrouter") {
		t.Fatalf("config.json must name the key, never hold it: %s", raw)
	}
	st, err := os.Stat(filepath.Join(cfg.Home, "keys.env"))
	if err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("keys.env should be yours alone: %v %v", st, err)
	}
	if chat.Len() != 0 || len(b.hist) > 1 {
		t.Fatalf("nothing typed in the menu may reach the chat or the history: %q %v", chat.String(), b.hist)
	}
	// The new server's page is open: use it.
	b.pick(t, "Use this server")
	if cfg.Provider != "openrouter" || b.r.A.Client.BaseURL != "https://openrouter.ai/api/v1" || b.r.A.Client.Key != "sk-or-secret-123" {
		t.Fatalf("this chat should talk to the new server now: %s %s", cfg.Provider, b.r.A.Client.BaseURL)
	}
	// A variable's name is kept as a name.
	b.pick(t, "Key")
	b.typeKeys("OPENROUTER_API_KEY\r")
	if cfg.Providers["openrouter"].KeyEnv != "OPENROUTER_API_KEY" {
		t.Fatalf("a NAME is the variable to read: %+v", cfg.Providers["openrouter"])
	}
	// Esc goes back a page at a time, then closes.
	b.typeKeys("\x1b")
	b.typeKeys("\x1b")
	if b.panel == nil || b.panel.page() != "main" {
		t.Fatal("Esc should go back to the first page")
	}
	b.typeKeys("\x1b")
	if b.panel != nil {
		t.Fatal("Esc on the first page closes the menu")
	}
}

func TestPanel_MCPServersAndSwitches(t *testing.T) {
	b, _ := barIn(t, t.TempDir())
	cfg := b.r.A.Cfg
	cfg.Path = filepath.Join(cfg.Home, "config.json")
	cfg.Providers = map[string]config.Provider{"argos": {BaseURL: "http://argos:8080/v1"}}
	cfg.Provider, cfg.Mode = "argos", "ask"
	cfg.MCP = map[string]config.MCPServer{"radio": {URL: "http://radio:8170/mcp", From: "STUDIO_RADIO_URL"}}
	b.r.A.MCP, b.r.A.MCPFrom = map[string]*mcp.Client{}, map[string]string{}

	b.typeKeys("/settings\r")
	b.pick(t, "MCP servers")
	b.pick(t, "Add an MCP server")
	b.typeKeys("wiki\r")
	b.typeKeys("ftp://nope\r")
	if _, ok := cfg.MCP["wiki"]; ok || !b.panel.bad {
		t.Fatal("an address that is not http must be refused")
	}
	b.pick(t, "Add an MCP server")
	b.typeKeys("wiki\r")
	b.typeKeys("http://127.0.0.1:1/mcp\r")
	b.typeKeys("\r") // no key
	s, ok := cfg.MCP["wiki"]
	if !ok || s.URL != "http://127.0.0.1:1/mcp" || len(s.Headers) != 0 {
		t.Fatalf("saved %+v", cfg.MCP)
	}
	raw, _ := os.ReadFile(cfg.Path)
	if !strings.Contains(string(raw), "wiki") || strings.Contains(string(raw), "radio") {
		t.Fatalf("only servers from the settings file are written back: %s", raw)
	}
	// Typing narrows the list; the add row stays.
	b.typeKeys("rad")
	if got := strings.Join(b.rowTexts(), "|"); !strings.Contains(got, "radio") || strings.Contains(got, "wiki") || !strings.Contains(got, "Add an MCP") {
		t.Fatalf("narrowed to %q", got)
	}
	b.typeKeys("\x15")
	b.pick(t, "wiki")
	b.pick(t, "Turn off")
	if !cfg.MCP["wiki"].Disabled {
		t.Fatal("Turn off should stick")
	}
	b.typeKeys("\x1b\x1b") // back to the first page
	if b.panel == nil || b.panel.page() != "main" {
		t.Fatal("two Esc from a server's page should land on the first page")
	}

	// The mode switch never offers full.
	seen := ""
	for i := 0; i < 6; i++ {
		b.pick(t, "Mode at start")
		seen += cfg.Mode + " "
	}
	if strings.Contains(seen, "full") || !strings.Contains(seen, "plan") {
		t.Fatalf("modes stepped through: %s", seen)
	}
	b.pick(t, "Thinking shown")
	if b.r.think != "full" || cfg.Thinking != "full" {
		t.Fatalf("thinking %q", b.r.think)
	}
	// While a reply is being made the menu stays shut.
	b.typeKeys("\x03")
	b.r.busy = true
	b.typeKeys("/settings\r")
	if b.panel != nil {
		t.Fatal("/settings must wait until the reply is done")
	}
}

func TestBar_PlainFileNamesOfferTheFile(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "notes.txt"), nil, 0o644)
	b, _ := barIn(t, dir)
	b.typeKeys("what is in notes.t")
	if got := fills(b.menu); len(got) != 1 || got[0] != "notes.txt" {
		t.Fatalf("a file name being typed should offer the file: %v", got)
	}
	b.typeKeys("\t")
	if string(b.buf) != "what is in notes.txt " {
		t.Fatalf("Tab filled %q", string(b.buf))
	}
	b.buf, b.cur = nil, 0
	b.typeKeys("Fix it. Then test")
	if len(b.menu) != 0 {
		t.Fatalf("a sentence must not open a menu: %v", fills(b.menu))
	}
}

func TestREPL_BashIsShownAsWhatItDoes(t *testing.T) {
	r := &REPL{Out: &bytes.Buffer{}}
	got := r.bashHead([]byte(`{"description":"List the files in docs","command":"ls -la docs; echo '=='; cat docs/plan.md"}`))
	if got != "● List the files in docs\n  $ ls -la docs; echo '=='; cat docs/plan.md\n" {
		t.Errorf("with a description: %q", got)
	}
	got = r.bashHead([]byte(`{"command":"set -e\ncd app\nmake test","background":true}`))
	if got != "● bash  (in the background)\n  $ set -e … +2 lines\n" {
		t.Errorf("without one: %q", got)
	}
}

func TestPanel_SavedKeysAreGuarded(t *testing.T) {
	for _, cmd := range []string{"cat ~/.studio-cli/keys.env", "grep KEY keys.env", "head /home/me/.studio-cli/keys.env"} {
		if !agent.Prying(cmd) {
			t.Errorf("%q reads the saved keys and should be asked about in every mode", cmd)
		}
	}
	if agent.Prying("cat monkeys.environment") {
		t.Error("an unrelated file name tripped the guard")
	}
}

func TestBar_NoRowIsWiderThanTheWindow(t *testing.T) {
	b, _ := barIn(t, t.TempDir())
	b.w, b.h = 60, 30
	b.r.fd = -1 // no real terminal: keep the made-up size
	screen := b.out.(*bytes.Buffer)
	for _, typed := range []string{"/", "t", "\x15/settings\r"} {
		b.typeKeys(typed)
		screen.Reset()
		b.draw()
		for _, row := range strings.Split(screen.String(), "\x1b[2K")[1:] {
			if i := strings.Index(row, "\x1b["); i >= 0 {
				row = row[:i]
			}
			if n := len([]rune(row)); n > 60 {
				t.Errorf("after %q a row is %d wide in a 60 column window: %q", typed, n, row)
			}
		}
	}
}
