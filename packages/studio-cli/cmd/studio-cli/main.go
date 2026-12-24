// Studio-cli: a bash-first agent for the terminal that uses the house's own
// models (Argos, or Hermes Studio's model gateway) and the house's apps.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/getmytools"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/prompts"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/workshop"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"syscall"
	"time"

	"golang.org/x/term"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/acp"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/agent"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/mcp"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/skills"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/studio"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/tools"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/ui"
)

var version = "0.7.0"

const usage = `Studio-cli: a bash-first agent for your terminal, on your own models.

  studio-cli                      chat in this folder
  studio-cli "fix the failing test"   chat, starting with this message
  studio-cli -p "what uses port 8080?"   answer once and exit (pipes work: cat log | studio-cli -p "why?")
  studio-cli -c                   carry on the last chat in this folder
  studio-cli -r <id>              open a saved chat

  studio-cli setup                pick the model server and model
  studio-cli doctor               check the model server, tools and the house's apps
  studio-cli models               list the server's models
  studio-cli sessions             list saved chats
  studio-cli coordinator          this PC's coordinator chat: it lists, reads and asks your other chats here
  studio-cli mcp list | tools <server> | call <server> <tool> '<json>'
  studio-cli skills add <git-url|folder> | list | remove <pack>   skill packs (superpowers, Anthropic's skills …)
  studio-cli workshop connect <url> | status | off | on | forget
  studio-cli getmytools on | off | status | forget   house MCP tools behind get_tool (also /getmytools)
                                  the house's Workshop: give its address and paste its API key
  studio-cli prompts add <file|https-url> [name] | list | show | on | off | update | remove <name>
                                  add-on system prompts: added to every chat (also in /settings)
  studio-cli studio chats | read <chat> | ask <chat> "text" | start "text"   your Hermes Studio's chats
  studio-cli studio projects | tell <project>[@<studio>] "text"   its projects; a note for a project's coordinator
  studio-cli key add <NAME> [--note TEXT] [--allow ask|always|never] | list | allow <NAME> <rule> | note <NAME> TEXT | rm <NAME>
                                  keys for agents (HA_TOKEN …): typed hidden, kept encrypted, used only as $NAME in a command
  studio-cli acp                  speak the Agent Client Protocol on stdin/stdout (Hermes Studio, Zed)

Flags
  --model NAME        model to use            --mode ask|edits|lite|full|plan   what needs your Yes (default ask)
  --lite, --yolo-lite same as --mode lite: runs what stays in this folder or /tmp, asks for the rest
  --full, --yolo      same as --mode full     --file FILE    attach a picture, sound, video or document (may repeat; --image too)
  --sandbox docker    run bash in a clean-room container that sees only this folder
  --sandbox workshop  run bash in a Workshop workspace on another machine: the folder is copied in,
                      nothing is shared, no network unless --network; /pull (or --pull with -p) brings changes back
  --sandbox-image IMG its image               --no-network   the clean room gets no network
  --tools bash        bash and view_image only (default: standard)
  --cwd DIR           work in DIR             --max-turns N
  --output-format text|json|stream-json   for -p
  --append-system-prompt TEXT             --no-mcp   --project-mcp (use ./.mcp.json without asking)
  --append-system-prompt-file PATH        the same, read from a file

Settings: ~/.studio-cli/config.json (STUDIO_CLI_HOME moves it). Environment: STUDIO_CLI_BASE_URL,
STUDIO_CLI_API_KEY, STUDIO_CLI_MODEL; or ARGOS_URL and ARGOS_API_KEY as Hermes Studio uses them.`

type multi []string

func (m *multi) String() string     { return strings.Join(*m, ",") }
func (m *multi) Set(v string) error { *m = append(*m, v); return nil }

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "studio-cli: "+err.Error())
	os.Exit(1)
}

func main() {
	hideArgs()
	fixDNS()
	ui.Version = version
	args := os.Args[1:]
	if len(args) > 0 {
		switch args[0] {
		case "help", "-h", "--help":
			fmt.Println(usage)
			return
		case "version", "--version", "-v":
			fmt.Println("studio-cli " + version)
			return
		case "setup":
			setup()
			return
		case "doctor":
			doctor()
			return
		case "models":
			models(len(args) > 1 && args[1] == "--json")
			return
		case "sessions":
			sessions(len(args) > 1 && args[1] == "--all")
			return
		case "studio":
			studioCmd(args[1:])
			return
		case "runs":
			runsCmd(args[1:])
			return
		case "workshop-exec":
			os.Exit(tools.WorkshopExec(args[1:], os.Stdout))
		case "skills":
			skillsCmd(args[1:])
			return
		case "prompts", "prompt":
			promptsCmd(args[1:])
			return
		case "workshop":
			workshopCmd(args[1:])
			return
		case "mcp":
			mcpCommand(args[1:])
			return
		case "key", "keys":
			os.Exit(keyCmd(args[1:], os.Stdin, os.Stdout, os.Stderr))
		case "getmytools":
			os.Exit(getMyToolsCmd(args[1:], os.Stdout, os.Stderr))
		}
	}
	coord := len(args) > 0 && args[0] == "coordinator"
	if coord {
		args = args[1:]
	}
	isACP := len(args) > 0 && (args[0] == "acp" || args[0] == "--acp")
	if isACP {
		args = args[1:]
	}

	fs := flag.NewFlagSet("studio-cli", flag.ContinueOnError)
	fs.Usage = func() { fmt.Fprintln(os.Stderr, usage) }
	var (
		print, cont, full, noMCP, projectMCP    bool
		resume, model, mode, format, cwd, extra string
		extraFile                               string
		toolset, sandbox, sandboxImage          string
		noNetwork, yolo, lite, network, pull    bool
		maxTurns                                int
		images                                  multi
	)
	fs.BoolVar(&print, "p", false, "")
	fs.BoolVar(&print, "print", false, "")
	fs.BoolVar(&cont, "c", false, "")
	fs.BoolVar(&cont, "continue", false, "")
	fs.StringVar(&resume, "r", "", "")
	fs.StringVar(&resume, "resume", "", "")
	fs.StringVar(&model, "model", "", "")
	fs.StringVar(&mode, "mode", "", "")
	fs.BoolVar(&full, "full", false, "")
	fs.BoolVar(&full, "dangerously-skip-permissions", false, "")
	fs.BoolVar(&yolo, "yolo", false, "")
	fs.BoolVar(&lite, "lite", false, "")
	fs.BoolVar(&lite, "yolo-lite", false, "")
	fs.StringVar(&sandbox, "sandbox", "", "")
	fs.StringVar(&sandboxImage, "sandbox-image", "", "")
	fs.BoolVar(&network, "network", false, "")
	fs.BoolVar(&pull, "pull", false, "")
	fs.BoolVar(&noNetwork, "no-network", false, "")
	fs.StringVar(&format, "output-format", "text", "")
	fs.StringVar(&cwd, "cwd", "", "")
	fs.StringVar(&extra, "append-system-prompt", "", "")
	fs.StringVar(&extraFile, "append-system-prompt-file", "", "")
	fs.StringVar(&toolset, "tools", "", "")
	fs.IntVar(&maxTurns, "max-turns", 0, "")
	fs.BoolVar(&noMCP, "no-mcp", false, "")
	fs.BoolVar(&projectMCP, "project-mcp", false, "")
	fs.Var(&images, "image", "")
	fs.Var(&images, "file", "")
	if err := fs.Parse(args); err != nil {
		os.Exit(2)
	}
	prompt := strings.Join(fs.Args(), " ")
	if extraFile != "" {
		// A caller's prompt can be longer than one argument may be.
		raw, err := os.ReadFile(extraFile)
		if err != nil {
			fatal(fmt.Errorf("can't read --append-system-prompt-file: %v", err))
		}
		extra = strings.TrimSpace(extra + "\n\n" + string(raw))
	}

	cfg, err := config.Load()
	if err != nil {
		fatal(err)
	}
	if model != "" {
		cfg.Model = model
	}
	if os.Getenv(agent.AskedEnv) != "" && !cfg.CoordinatorOn() {
		fatal(errors.New("chats on this PC may not ask each other: the coordinator is turned off (\"coordinator\": false)"))
	}
	coordFile := filepath.Join(cfg.Home, "coordinator")
	if coord {
		if !cfg.CoordinatorOn() {
			fatal(errors.New("the coordinator is turned off. Turn it on with \"coordinator\": true in " + cfg.Path + " (or /coordinator on in a chat)"))
		}
		// The coordinator is one standing chat for the whole PC, so it lives in your home folder wherever you start it.
		if home, err := os.UserHomeDir(); err == nil && cwd == "" {
			cwd = home
		}
		host, _ := os.Hostname()
		extra = strings.TrimSpace(extra + "\n\n" + agent.CoordinatorPrompt(host))
		if raw, err := os.ReadFile(coordFile); err == nil && resume == "" {
			id := strings.TrimSpace(string(raw))
			if _, _, err := (agent.Store{Dir: filepath.Join(cfg.Home, "sessions")}).Load(id); err == nil {
				resume = id
			}
		}
	}
	if lite {
		mode = agent.ModeLite
	}
	if full || yolo {
		mode = agent.ModeFull
	}
	if format != "text" && format != "json" && format != "stream-json" {
		fatal(errors.New("--output-format is text, json or stream-json"))
	}
	if mode != "" {
		if !agent.ValidMode(mode) {
			fatal(errors.New("--mode is ask, edits, lite, full or plan"))
		}
		cfg.Mode = mode
	}
	if toolset != "" {
		if toolset != "bash" && toolset != "standard" {
			fatal(errors.New("--tools is bash or standard"))
		}
		cfg.Tools = toolset
	}
	if maxTurns > 0 {
		cfg.MaxTurns = maxTurns
	}
	switch sandbox {
	case "":
	case "off", "none":
		cfg.Sandbox.Kind = ""
	case "docker":
		cfg.Sandbox.Kind = "docker"
	case "workshop":
		cfg.Sandbox.Kind = "workshop"
		if cfg.Sandbox.Network == "" {
			cfg.Sandbox.Network = "off" // Workshop's rule: no network unless asked
		}
	default:
		fatal(errors.New("--sandbox is docker, workshop or off"))
	}
	if network {
		cfg.Sandbox.Network = "on"
	}
	pullBack = pull
	if sandboxImage != "" {
		cfg.Sandbox.Image = sandboxImage
	}
	if noNetwork {
		cfg.Sandbox.Network = "off"
		if cfg.Sandbox.Kind == "" {
			cfg.Sandbox.Kind = "docker"
		}
	}
	if cwd != "" {
		if err := os.Chdir(cwd); err != nil {
			fatal(fmt.Errorf("can't work in %s: %v", cwd, err))
		}
	}
	dir, err := os.Getwd()
	if err != nil {
		fatal(err)
	}
	if noMCP {
		cfg.MCP = map[string]config.MCPServer{}
	}

	if isACP {
		srv := &acp.Server{Cfg: cfg, Version: version, NewAgent: func(ctx context.Context, cwd string, hooks agent.Hooks) (*agent.Agent, error) {
			return agent.New(ctx, agent.Options{Cfg: cfg, Cwd: cwd, Hooks: hooks, Extra: extra})
		}}
		if err := srv.Serve(os.Stdin, os.Stdout); err != nil {
			fatal(err)
		}
		return
	}

	stdinTTY := term.IsTerminal(int(os.Stdin.Fd()))
	headless := print || !stdinTTY
	if !noMCP {
		if servers, path := config.ProjectMCP(dir); len(servers) > 0 {
			ok := projectMCP || slices.Contains(cfg.TrustedMCP, path)
			if !ok && !headless {
				names := make([]string, 0, len(servers))
				for n, s := range servers {
					names = append(names, n+" ("+strings.TrimSpace(s.Command+" "+s.URL)+")")
				}
				sort.Strings(names)
				fmt.Printf("This folder has MCP servers in %s:\n  %s\nThey can run commands on this machine. Use them? [y/N] ", path, strings.Join(names, "\n  "))
				line, _ := bufio.NewReader(os.Stdin).ReadString('\n')
				if a := strings.ToLower(strings.TrimSpace(line)); a == "y" || a == "yes" {
					ok = true
					cfg.TrustedMCP = append(cfg.TrustedMCP, path)
					if err := cfg.Save(); err != nil {
						fmt.Fprintln(os.Stderr, "couldn't save that answer:", err)
					}
				}
			}
			if ok {
				for n, s := range servers {
					if _, taken := cfg.MCP[n]; !taken {
						cfg.MCP[n] = s
					}
				}
			}
		}
	}

	if headless && !stdinTTY {
		if t := strings.TrimSpace(readPiped(prompt != "")); t != "" {
			if prompt == "" {
				prompt = t
			} else {
				prompt += "\n\n" + pipedBlock(t, cfg.Sandbox.Kind == "")
			}
		}
	}
	if headless && prompt == "" {
		fatal(errors.New("nothing to do: give a prompt (studio-cli -p \"…\") or pipe one in"))
	}

	ctx := context.Background()
	a, err := agent.New(ctx, agent.Options{Cfg: cfg, Cwd: dir, Extra: extra,
		Hooks: agent.Hooks{Note: func(s string) { fmt.Fprintln(os.Stderr, s) }}})
	if err != nil {
		fatal(err)
	}
	defer a.Close()
	if cont && resume == "" {
		if list := a.Store.List(dir); len(list) > 0 {
			resume = list[0].ID
		}
	}
	if resume != "" {
		if err := a.Resume(resume); err != nil {
			fatal(err)
		}
	}

	keepCoord := func() {
		if coord {
			if err := os.WriteFile(coordFile, []byte(a.Meta.ID+"\n"), 0o600); err != nil {
				fmt.Fprintln(os.Stderr, "couldn't remember the coordinator chat:", err)
			}
		}
	}
	keepCoord()
	if !headless {
		r := ui.New(a)
		if coord {
			fmt.Println("This PC's coordinator: it can list, read and ask your other Studio-cli chats. /coordinator off turns that off.")
		}
		if resume != "" {
			fmt.Printf("Carrying on \"%s\" (%d messages).\n", a.Meta.Title, len(a.Messages)-1)
		}
		err := r.Loop(prompt, images)
		keepCoord() // /new inside it starts a fresh coordinator chat
		if err != nil {
			a.Close()
			fatal(err)
		}
		return
	}
	code := runOnce(a, prompt, images, format)
	keepCoord()
	a.Close() // os.Exit skips the deferred one, and the clean room must go
	os.Exit(code)
}

// pipedBlock is how piped input reaches the model. A long pipe is saved to a
// file and only its ends are shown: models count and search badly by eye, and
// a big log would fill the context. In a clean room the file could not be
// seen, so there the text stays in the prompt.
func pipedBlock(t string, toFile bool) string {
	lines := strings.Split(t, "\n")
	if !toFile || (len(lines) <= 60 && len(t) <= 12000) {
		return "[Piped in]\n" + t
	}
	f, err := os.CreateTemp("", "studio-cli-piped-*.txt")
	if err != nil {
		return "[Piped in]\n" + t
	}
	_, werr := f.WriteString(t + "\n")
	if cerr := f.Close(); werr != nil || cerr != nil {
		os.Remove(f.Name())
		return "[Piped in]\n" + t
	}
	clipAll := func(ls []string) string {
		out := make([]string, len(ls))
		for i, l := range ls {
			if len(l) > 300 {
				l = strings.ToValidUTF8(l[:300], "") + " …"
			}
			out[i] = l
		}
		return strings.Join(out, "\n")
	}
	head, tail := lines, []string(nil)
	if len(lines) > 30 {
		head, tail = lines[:20], lines[len(lines)-10:]
	}
	b := fmt.Sprintf("[Piped in: %d lines, %d bytes, saved as %s. Only its ends are shown here. Use bash or read_file on that file for the rest, and to count or search.]\n%s", len(lines), len(t), f.Name(), clipAll(head))
	if tail != nil {
		b += fmt.Sprintf("\n… (%d more lines in the file) …\n%s", len(lines)-30, clipAll(tail))
	}
	return b
}

// readPiped reads what was piped in. With a prompt already given, stdin is
// optional: a program that starts us with an open, silent stdin (cron, a
// service, another agent) must not make us wait for ever, so we give the
// first byte three seconds.
func readPiped(optional bool) string {
	if st, err := os.Stdin.Stat(); err == nil && st.Mode()&os.ModeCharDevice != 0 {
		return "" // /dev/null and the like
	}
	type chunk struct {
		b   []byte
		err error
	}
	first := make(chan chunk, 1)
	go func() {
		buf := make([]byte, 64*1024)
		n, err := os.Stdin.Read(buf)
		first <- chunk{buf[:n], err}
	}()
	var c chunk
	if optional {
		select {
		case c = <-first:
		case <-time.After(3 * time.Second):
			return ""
		}
	} else {
		c = <-first
	}
	if c.err != nil {
		return string(c.b)
	}
	rest, _ := io.ReadAll(io.LimitReader(os.Stdin, 4<<20))
	return string(c.b) + string(rest)
}

// runOnce is -p: one prompt, one answer, no questions.
// pullBack: with -p, bring changed files back from a Workshop room when the run ends.
var pullBack bool

func runOnce(a *agent.Agent, prompt string, images []string, format string) int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	enc := json.NewEncoder(os.Stdout)
	emit := func(v map[string]any) {
		if format == "stream-json" {
			_ = enc.Encode(v)
		}
	}
	needNewline := false
	a.Hooks = agent.Hooks{
		Text: func(s string) {
			if format == "text" {
				fmt.Print(s)
				needNewline = !strings.HasSuffix(s, "\n")
			}
			emit(map[string]any{"type": "text", "text": s})
		},
		Reasoning: func(s string) { emit(map[string]any{"type": "thinking", "text": s}) },
		ToolStart: func(id, name, kind, summary string, args json.RawMessage) {
			if format == "text" {
				if needNewline {
					fmt.Println()
					needNewline = false
				}
				first, _, _ := strings.Cut(summary, "\n")
				fmt.Fprintf(os.Stderr, "● %s  %s\n", name, tools.Clip(first, 200))
			}
			emit(map[string]any{"type": "tool_start", "id": id, "name": name, "input": args})
		},
		ToolEnd: func(id, name string, res tools.Result, took time.Duration) {
			emit(map[string]any{"type": "tool_end", "id": id, "name": name, "output": res.Text, "is_error": res.IsError, "seconds": took.Seconds()})
		},
		Note: func(s string) {
			if format == "text" {
				fmt.Fprintln(os.Stderr, s)
			}
			emit(map[string]any{"type": "note", "text": s})
		},
	}
	msg, notes, err := a.Attach(context.Background(), prompt, images)
	for _, n := range notes {
		if format == "text" {
			fmt.Fprintln(os.Stderr, n)
		}
	}
	if err != nil {
		fatal(err)
	}
	emit(map[string]any{"type": "start", "session_id": a.Meta.ID, "model": a.Model, "cwd": a.Env.Cwd()})
	answer, err := a.Run(ctx, msg)
	result := map[string]any{"type": "result", "result": answer, "session_id": a.Meta.ID, "is_error": err != nil,
		"turns": a.Turns,
		"usage": map[string]any{"input_tokens": a.Total.Prompt, "output_tokens": a.Total.Completion, "cost": a.Total.Cost}}
	if a.Env.Box.Remote() {
		// The room is closed when this run ends: what it changed comes back now (--pull) or is gone.
		pctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		changed, cerr := a.Env.Box.Changed(pctx)
		room := map[string]any{"changed": changed, "pulled": 0}
		switch {
		case cerr != nil:
			fmt.Fprintln(os.Stderr, "studio-cli: couldn't list what changed in the Workshop room: "+cerr.Error())
		case len(changed) > 0 && pullBack:
			n, perr := a.Env.Box.Pull(pctx, changed)
			room["pulled"] = n
			if perr != nil {
				fmt.Fprintln(os.Stderr, "studio-cli: bringing files back stopped: "+perr.Error())
			}
			fmt.Fprintf(os.Stderr, "studio-cli: brought %d changed file(s) back from the Workshop room\n", n)
		case len(changed) > 0:
			fmt.Fprintf(os.Stderr, "studio-cli: %d file(s) changed in the Workshop room and were NOT brought back (run with --pull to keep them): %s\n", len(changed), strings.Join(changed[:min(len(changed), 20)], ", "))
		}
		cancel()
		result["room"] = room
	}
	if err != nil {
		result["error"] = err.Error()
		if ctx.Err() != nil {
			// Ctrl-C or a stop signal, not a failure of the model server.
			result["error"] = "stopped before the answer was done. The chat is saved: carry on with studio-cli -c"
			err = errors.New(result["error"].(string))
		}
	}
	switch format {
	case "json", "stream-json":
		_ = enc.Encode(result)
	default:
		if needNewline {
			fmt.Println()
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "studio-cli: "+err.Error())
		}
	}
	if err != nil {
		return 1
	}
	return 0
}

// workshopCmd links Studio-cli to the house's Workshop (also /settings → Workshop).
func workshopCmd(args []string) {
	cfg, err := config.Load()
	if err != nil {
		fatal(err)
	}
	if len(args) == 0 {
		args = []string{"status"}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 11*time.Minute)
	defer cancel()
	needURL := func() string {
		if len(args) < 2 || !strings.HasPrefix(args[1], "http") {
			fatal(fmt.Errorf("usage: studio-cli workshop %s http://<workshop>:8175", args[0]))
		}
		return strings.TrimSuffix(strings.TrimRight(args[1], "/"), "/mcp")
	}
	switch args[0] {
	case "status", "test", "check":
		u, key, env, from := cfg.WorkshopAddr()
		if u == "" {
			if from == "off" {
				fmt.Println("Workshop is turned off (studio-cli workshop on).")
			} else {
				fmt.Println("No Workshop yet. studio-cli workshop connect http://<workshop>:8175")
			}
			return
		}
		l, err := workshop.Client{URL: u}.Check(ctx, key)
		if err != nil {
			fatal(fmt.Errorf("%s (key in %s, from %s): %v", u, env, from, err))
		}
		fmt.Printf("Workshop %s answers: %s. Key in %s (%s).\n", u, l.Line(), env, from)
	case "connect":
		u := needURL()
		fmt.Fprint(os.Stderr, "Paste Workshop's API key (from its page, API keys card; it isn't shown): ")
		key := readSecret()
		if key == "" {
			fatal(errors.New("no key given"))
		}
		l, err := workshop.Client{URL: u}.Check(ctx, key)
		if err != nil {
			fatal(err)
		}
		saveWorkshop(cfg, u, key)
		fmt.Printf("\nConnected: %s.\n", l.Line())
	case "off", "on":
		cfg.Workshop.Off = args[0] == "off"
		if err := cfg.SetKey("workshop", cfg.Workshop); err != nil {
			fatal(err)
		}
		fmt.Printf("Workshop is %s for new chats.\n", args[0])
	case "forget":
		if err := cfg.UseWorkshop("", ""); err != nil {
			fatal(err)
		}
		fmt.Println("Forgot Workshop's address. Its key stays in keys.env until you remove the STUDIO_CLI_KEY_WORKSHOP line; remove it on Workshop's API keys card if it should stop working.")
	default:
		fatal(errors.New("usage: studio-cli workshop connect <url> | status | off | on | forget"))
	}
}

func saveWorkshop(cfg *config.Config, url, key string) {
	env, err := cfg.KeyFor("workshop", key)
	if err != nil {
		fatal(err)
	}
	if err := cfg.UseWorkshop(url, env); err != nil {
		fatal(err)
	}
}

// readSecret reads one line without echo when stdin is a terminal.
func readSecret() string {
	if term.IsTerminal(int(os.Stdin.Fd())) {
		b, err := term.ReadPassword(int(os.Stdin.Fd()))
		if err == nil {
			return strings.TrimSpace(string(b))
		}
	}
	line, _ := bufio.NewReader(os.Stdin).ReadString('\n')
	return strings.TrimSpace(line)
}

// promptsCmd manages the add-on system prompts in <home>/prompts.
func promptsCmd(args []string) {
	cfg, err := config.Load()
	if err != nil {
		fatal(err)
	}
	if len(args) == 0 {
		args = []string{"list"}
	}
	need := func() string {
		if len(args) < 2 {
			fatal(fmt.Errorf("usage: studio-cli prompts %s <name>", args[0]))
		}
		n, err := prompts.CleanName(args[1])
		if err != nil {
			fatal(err)
		}
		return n
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	switch args[0] {
	case "list", "ls":
		list := prompts.List(cfg.Home, cfg.PromptsOff)
		if len(list) == 0 {
			fmt.Printf("No add-on prompts. Put a .md file in %s, or: studio-cli prompts add <file|https-url>\n", prompts.Dir(cfg.Home))
			return
		}
		for _, p := range list {
			state := "on "
			if !p.On {
				state = "off"
			}
			from := p.Source
			if from == "" {
				from = p.Path
			}
			fmt.Printf("  %s  %-24s %6d bytes  %s\n", state, p.Name, p.Bytes, from)
		}
	case "add":
		if len(args) < 2 {
			fatal(errors.New("usage: studio-cli prompts add <file|https-url> [name]"))
		}
		name := ""
		if len(args) > 2 {
			name = args[2]
		}
		p, err := prompts.Add(ctx, cfg.Home, args[1], name)
		if err != nil {
			fatal(err)
		}
		_ = cfg.SetPromptOn(p.Name, true)
		fmt.Printf("Added %s (%d bytes) to %s. New chats get it; /settings or `studio-cli prompts off %s` turns it off.\n", p.Name, p.Bytes, p.Path, p.Name)
	case "show", "cat":
		n := need()
		for _, p := range prompts.List(cfg.Home, nil) {
			if p.Name == n {
				raw, err := os.ReadFile(p.Path)
				if err != nil {
					fatal(err)
				}
				os.Stdout.Write(raw)
				return
			}
		}
		fatal(fmt.Errorf("there is no add-on prompt named %s", n))
	case "on", "off":
		n := need()
		if err := cfg.SetPromptOn(n, args[0] == "on"); err != nil {
			fatal(err)
		}
		fmt.Printf("%s is %s for new chats.\n", n, args[0])
	case "update":
		names := []string{}
		if len(args) > 1 {
			names = append(names, need())
		} else {
			for _, p := range prompts.List(cfg.Home, nil) {
				if p.Source != "" {
					names = append(names, p.Name)
				}
			}
		}
		for _, n := range names {
			p, err := prompts.Update(ctx, cfg.Home, n)
			if err != nil {
				fatal(err)
			}
			fmt.Printf("Updated %s from %s (%d bytes).\n", p.Name, p.Source, p.Bytes)
		}
		if len(names) == 0 {
			fmt.Println("No add-on prompt came from an address, so there is nothing to fetch again.")
		}
	case "remove", "rm":
		n := need()
		if err := prompts.Remove(cfg.Home, n); err != nil {
			fatal(err)
		}
		_ = cfg.SetPromptOn(n, true) // forget it in prompts_off
		fmt.Printf("Removed %s.\n", n)
	default:
		fatal(errors.New("usage: studio-cli prompts add <file|https-url> [name] | list | show | on | off | update | remove <name>"))
	}
}

// skillsCmd installs, lists and removes skill packs. Nothing in a pack is ever run.
func skillsCmd(args []string) {
	home := config.Home()
	if len(args) == 0 {
		args = []string{"list"}
	}
	switch args[0] {
	case "add", "install":
		if len(args) < 2 {
			fatal(errors.New("usage: studio-cli skills add <git-url|folder>"))
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		defer cancel()
		pack, found, err := skills.Install(ctx, home, args[1])
		if err != nil {
			fatal(err)
		}
		fmt.Printf("Installed the pack %q with %d skills into %s. Nothing in it was run.\n", pack, len(found), filepath.Join(home, "skills", pack))
		for _, s := range found {
			fmt.Printf("  %-34s %s\n", s.Name, tools.Clip(strings.ReplaceAll(s.Description, "\n", " "), 90))
		}
	case "list", "ls":
		for _, p := range skills.Packs(home) {
			fmt.Printf("pack %s: %d skills, from %s %s\n", p.Name, p.Skills, p.Source, p.Commit)
		}
		cwd, _ := os.Getwd()
		found, skipped := skills.FindReport(agent.SkillDirs(home, cwd))
		if len(found) == 0 {
			fmt.Println("No skills. Add a pack: studio-cli skills add https://github.com/obra/superpowers")
		}
		for _, s := range found {
			lic := s.License
			if lic == "" {
				lic = "licence not stated"
			}
			fmt.Printf("  %-34s [%s] %s\n", s.Name, lic, s.Path)
		}
		for _, s := range skipped {
			fmt.Printf("  skipped %s: %s\n", s.Path, s.Reason)
		}
	case "remove", "rm":
		if len(args) < 2 {
			fatal(errors.New("usage: studio-cli skills remove <pack>"))
		}
		if err := skills.Remove(home, args[1]); err != nil {
			fatal(err)
		}
		fmt.Printf("Removed the pack %q.\n", args[1])
	default:
		fatal(errors.New("studio-cli skills: add, list or remove"))
	}
}

// studioCmd reaches Hermes Studio's chats from a shell or a script.
func studioCmd(args []string) {
	cfg, err := config.Load()
	if err != nil {
		fatal(err)
	}
	if cfg.Studio.URL == "" || cfg.Studio.Token() == "" {
		fatal(errors.New("Hermes Studio isn't set up: set STUDIO_URL (or HERMES_WEB_UI_URL) and STUDIO_TOKEN (or HERMES_WEB_UI_TOKEN)"))
	}
	c := studio.New(cfg.Studio.URL, cfg.Studio.Token())
	ctx := context.Background()
	need := func(n int, how string) {
		if len(args) < n {
			fatal(errors.New("usage: studio-cli studio " + how))
		}
	}
	var out string
	need(1, `chats | read <chat> | ask <chat> "text" | start "text" [title] | projects | tell <project>[@<studio>] "text"`)
	switch args[0] {
	case "chats":
		folder := ""
		if len(args) > 1 {
			folder = args[1]
		}
		out, err = c.Chats(ctx, folder, 0)
	case "read":
		need(2, "read <chat>")
		out, err = c.Read(ctx, args[1], 0)
	case "ask":
		need(3, `ask <chat> "text"`)
		out, err = c.Ask(ctx, args[1], strings.Join(args[2:], " "), 0)
	case "start":
		need(2, `start "text" [title]`)
		title := ""
		if len(args) > 2 {
			title = args[2]
		}
		out, err = c.Start(ctx, title, args[1], "", "", "")
	case "projects":
		out, err = c.Projects(ctx)
	case "tell":
		need(3, `tell <project>[@<studio>] "text"`)
		out, err = c.Tell(ctx, args[1], strings.Join(args[2:], " "))
	case "assistant":
		text := "status"
		if len(args) > 1 {
			text = strings.Join(args[1:], " ")
		}
		out, err = c.Overall(ctx, text)
	default:
		fatal(errors.New(`studio-cli studio: chats, read, ask, start, projects, tell or assistant`))
	}
	if err != nil {
		fatal(err)
	}
	fmt.Println(out)
}

func client(cfg *config.Config) (*llm.Client, config.Provider, string) {
	p, key, name, err := cfg.Active()
	if err != nil {
		fatal(err)
	}
	headers := map[string]string{}
	for k, v := range p.Headers {
		headers[k] = config.Expand(v)
	}
	return &llm.Client{BaseURL: p.BaseURL, Key: key, Headers: headers}, p, name
}

func models(asJSON bool) {
	cfg, err := config.Load()
	if err != nil {
		fatal(err)
	}
	c, _, _ := client(cfg)
	ids, err := c.Models(context.Background())
	if err != nil {
		fatal(err)
	}
	if asJSON {
		// For programs (Studio's agent card): the list and the one in use.
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"models": ids, "current": cfg.ModelName()})
		return
	}
	for _, id := range ids {
		mark := "  "
		if id == cfg.ModelName() {
			mark = "* "
		}
		fmt.Println(mark + id)
	}
}

func sessions(all bool) {
	cfg, err := config.Load()
	if err != nil {
		fatal(err)
	}
	dir, _ := os.Getwd()
	if all {
		dir = ""
	}
	list := agent.Store{Dir: cfg.Home + "/sessions"}.List(dir)
	if len(list) == 0 {
		fmt.Println("No saved chats here. --all shows every folder.")
	}
	for _, m := range list {
		fmt.Printf("%s  %s  %-24s  %s\n", m.ID, m.Updated.Format("2006-01-02 15:04"), tools.Clip(m.Model, 24), tools.Clip(m.Title, 70))
	}
}

func ask(r *bufio.Reader, question, def string) string {
	if def != "" {
		fmt.Printf("%s [%s]: ", question, def)
	} else {
		fmt.Printf("%s: ", question)
	}
	line, _ := r.ReadString('\n')
	if t := strings.TrimSpace(line); t != "" {
		return t
	}
	return def
}

// setup asks for the model server and model and writes the config file.
func setup() {
	cfg, err := config.Load()
	if err != nil {
		fatal(err)
	}
	r := bufio.NewReader(os.Stdin)
	fmt.Println("Studio-cli setup. Enter keeps the value in [brackets].")
	fmt.Println("Model server: any OpenAI-compatible address ending in /v1.")
	fmt.Println("  Argos:          http://<argos>:8080/v1")
	fmt.Println("  Hermes Studio:  http://<studio>:8648/api/ekko-studio/models/v1  (a Model API key from Models → Model API)")
	fmt.Println("  This phone:     http://127.0.0.1:8081/v1  (llama-server in Termux, the phone AI)")
	def := "http://localhost:8080/v1"
	name := "argos"
	if p, _, n, err := cfg.Active(); err == nil && n != "env" {
		def, name = p.BaseURL, n
	} else if a := os.Getenv("ARGOS_URL"); a != "" {
		def = a
	}
	base := strings.TrimRight(ask(r, "Address", def), "/")
	if strings.Contains(base, "/api/ekko-studio/") && name == "argos" {
		name = "studio"
	}
	name = ask(r, "A short name for it", name)
	keyEnv := ask(r, "Name of the environment variable that holds its key (empty for none; the key itself is never saved)", map[string]string{"argos": "ARGOS_API_KEY", "studio": "STUDIO_MODEL_API_KEY"}[name])
	p := config.Provider{BaseURL: base, KeyEnv: keyEnv}
	c := &llm.Client{BaseURL: base, Key: os.Getenv(keyEnv)}
	ids, err := c.Models(context.Background())
	if err != nil {
		fmt.Println("Couldn't list models:", err)
		if keyEnv != "" && os.Getenv(keyEnv) == "" {
			fmt.Printf("%s is not set in this shell.\n", keyEnv)
		}
		p.Model = ask(r, "Model name", cfg.Model)
	} else {
		for i, id := range ids {
			fmt.Printf("  %2d  %s\n", i+1, id)
		}
		pick := ask(r, "Model (number or name)", cfg.ModelName())
		var n int
		if _, err := fmt.Sscanf(pick, "%d", &n); err == nil && n >= 1 && n <= len(ids) {
			pick = ids[n-1]
		}
		p.Model = pick
		vision := ask(r, "A vision model for pictures, if the main model can't see (empty: the main model looks itself)", cfg.VisionModel)
		cfg.VisionModel = vision
	}
	cfg.Providers[name] = p
	delete(cfg.Providers, "env")
	cfg.Provider, cfg.Model = name, ""
	if err := cfg.Save(); err != nil {
		fatal(err)
	}
	fmt.Printf("Saved %s. Run `studio-cli doctor` to check it, then `studio-cli` to chat.\n", cfg.Path)
}

// doctor checks everything a chat needs and says what is wrong in plain words.
func doctor() {
	cfg, err := config.Load()
	if err != nil {
		fatal(err)
	}
	ok := func(good bool, format string, a ...any) {
		mark := "ok  "
		if !good {
			mark = "FAIL"
		}
		fmt.Printf("[%s] %s\n", mark, fmt.Sprintf(format, a...))
	}
	bad := 0
	p, key, name, err := cfg.Active()
	if err != nil {
		ok(false, "%v", err)
		os.Exit(1)
	}
	ok(true, "model server %q at %s (key: %s)", name, p.BaseURL, map[bool]string{true: "set", false: "none"}[key != ""])
	c, _, _ := client(cfg)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	ids, err := c.Models(ctx)
	model := cfg.ModelName()
	switch {
	case err != nil:
		ok(false, "%v", err)
		bad++
	case model == "":
		ok(false, "no model is picked. The server has: %s", strings.Join(ids, ", "))
		bad++
	case listedAs(ids, model) == "":
		ok(false, "model %q is not in the server's list (%d models). `studio-cli models` shows them", model, len(ids))
		bad++
	case listedAs(ids, model) != model:
		ok(true, "model %s is on the server as %s (%d models)", model, listedAs(ids, model), len(ids))
	default:
		ok(true, "model %s is on the server (%d models)", model, len(ids))
	}
	if model != "" && err == nil {
		start := time.Now()
		msg, _, err := c.Chat(ctx, llm.Request{Model: model, MaxTokens: 2000, Messages: []llm.Message{{Role: "user", Content: "Call the bash tool with the command: echo ok"}},
			Tools: []llm.ToolDef{{Name: "bash", Description: "Run a bash command.", Schema: json.RawMessage(`{"type":"object","properties":{"command":{"type":"string"}},"required":["command"]}`)}}}, llm.Events{})
		switch {
		case err != nil:
			ok(false, "a test message failed: %v", err)
			bad++
		case len(msg.ToolCalls) == 0:
			ok(false, "the model answered but did not call a tool. Studio-cli needs tool calling: for llama-server start it with --jinja and a chat template that has tools")
			bad++
		default:
			ok(true, "the model calls tools (%s)", time.Since(start).Round(100*time.Millisecond))
		}
	}
	if _, err := exec.LookPath("bash"); err != nil {
		ok(false, "bash is not installed; the main tool needs it")
		bad++
	} else {
		ok(true, "bash is here")
	}
	if _, err := exec.LookPath("studio-batch"); err == nil {
		ok(true, "studio-batch is here")
	}
	if cfg.VisionModel != "" {
		ok(slices.Contains(ids, cfg.VisionModel), "vision model %s", cfg.VisionModel)
	}
	if cfg.SearchURL != "" {
		ok(true, "web search at %s", cfg.SearchURL)
	} else {
		fmt.Println("[ -- ] no web search (set search_url or STUDIO_CLI_SEARCH_URL to a SearXNG address)")
	}
	names := make([]string, 0, len(cfg.MCP))
	for n := range cfg.MCP {
		names = append(names, n)
	}
	sort.Strings(names)
	if len(names) == 0 {
		fmt.Println("[ -- ] no MCP servers (set STUDIO_RADIO_URL, STUDIO_WORKSHOP_URL, HERMES_WEB_UI_URL, or add \"mcp\" to the config)")
	}
	for _, n := range names {
		mc, err := mcp.Connect(ctx, agent.SpecOf(n, cfg.MCP[n]))
		if err != nil {
			ok(false, "%v", err)
			bad++
			continue
		}
		ok(true, "MCP %s: %d tools (from %s)", n, len(mc.Tools), cfg.MCP[n].From)
		mc.Close()
	}
	if bad > 0 {
		os.Exit(1)
	}
}

// mcpCommand is `studio-cli mcp …`: the house's MCP servers from a shell.
func mcpCommand(args []string) {
	cfg, err := config.Load()
	if err != nil {
		fatal(err)
	}
	dir, _ := os.Getwd()
	if servers, path := config.ProjectMCP(dir); slices.Contains(cfg.TrustedMCP, path) {
		for n, s := range servers {
			if _, taken := cfg.MCP[n]; !taken {
				cfg.MCP[n] = s
			}
		}
	}
	// The same order a chat uses: own servers and Studio's gateway, one the backup of the other.
	first, backup, gwErr := agent.MCPSources(context.Background(), cfg)
	if gwErr != nil {
		fmt.Fprintln(os.Stderr, "Studio's MCP servers are off:", gwErr)
	}
	cfg.MCP = map[string]config.MCPServer{}
	for n, s := range backup {
		cfg.MCP[n] = s
	}
	for n, s := range first {
		cfg.MCP[n] = s
	}
	connect := func(name string) *mcp.Client {
		s, ok := cfg.MCP[name]
		if !ok {
			names := make([]string, 0, len(cfg.MCP))
			for n := range cfg.MCP {
				names = append(names, n)
			}
			sort.Strings(names)
			fatal(fmt.Errorf("no MCP server %q. Servers: %s", name, strings.Join(names, ", ")))
		}
		c, err := mcp.Connect(context.Background(), agent.SpecOf(name, s))
		if err != nil {
			if alt, ok := backup[name]; ok && alt.URL+alt.Command != s.URL+s.Command {
				fmt.Fprintf(os.Stderr, "%s did not answer (%v); using the backup.\n", name, err)
				if c, err2 := mcp.Connect(context.Background(), agent.SpecOf(name, alt)); err2 == nil {
					return c
				}
			}
			fatal(err)
		}
		return c
	}
	switch {
	case len(args) == 0 || args[0] == "list":
		names := make([]string, 0, len(cfg.MCP))
		for n := range cfg.MCP {
			names = append(names, n)
		}
		sort.Strings(names)
		if len(names) == 0 {
			fmt.Println("No MCP servers are set.")
		}
		for _, n := range names {
			s := cfg.MCP[n]
			where := strings.TrimSpace(s.URL + " " + s.Command)
			if s.From == "Studio" {
				where = "through Hermes Studio's gateway"
			}
			note := ""
			if _, both := backup[n]; both {
				if _, alsoFirst := first[n]; alsoFirst {
					note = ", with a backup"
				}
			}
			fmt.Printf("%-12s %s  (%s%s)\n", n, where, s.From, note)
		}
	case args[0] == "tools" && len(args) >= 2:
		c := connect(args[1])
		defer c.Close()
		fmt.Print(agent.ListMCPTools(map[string]*mcp.Client{args[1]: c}, "", strings.Join(args[2:], " "), true))
	case args[0] == "call" && len(args) >= 3:
		c := connect(args[1])
		defer c.Close()
		input := json.RawMessage("{}")
		if len(args) >= 4 {
			input = json.RawMessage(args[3])
			if args[3] == "-" {
				raw, _ := io.ReadAll(os.Stdin)
				input = raw
			}
		}
		if !json.Valid(input) {
			fatal(errors.New("the arguments must be one JSON object, in single quotes"))
		}
		res, err := c.Call(context.Background(), args[2], input)
		if err != nil {
			fatal(err)
		}
		fmt.Println(res.Text)
		if len(res.Images) > 0 {
			fmt.Fprintf(os.Stderr, "(%d picture(s) not shown)\n", len(res.Images))
		}
		if res.IsError {
			os.Exit(1)
		}
	default:
		fatal(errors.New("usage: studio-cli mcp list | tools <server> [word] | call <server> <tool> '<json>'"))
	}
}

// listedAs finds a model in a server's list. Argos can list a model under its
// server and family (remote/other/house-main) and still answer to the short
// name, so a short name matches the one entry that ends in it.
func listedAs(ids []string, model string) string {
	if slices.Contains(ids, model) {
		return model
	}
	found := ""
	for _, id := range ids {
		if strings.HasSuffix(id, "/"+model) {
			if found != "" {
				return ""
			}
			found = id
		}
	}
	return found
}

// runsCmd is the house apps' run gateways from the shell:
// studio-cli runs [ops [app] | look <app> <op> [k=v ...] | start <app> <op> --note "why" [k=v ...] | get <app> <run> | list <app> | stop <app> <run>].
// The person typed it, so nothing is asked here; the app still asks its own Yes.
func runsCmd(args []string) {
	cfg, err := config.Load()
	if err != nil {
		fatal(err)
	}
	apps := cfg.RunApps()
	if len(apps) == 0 {
		fatal(fmt.Errorf("no app with a run gateway is set up. Set STUDIO_CLI_RUNS_<APP>_URL and STUDIO_CLI_RUNS_<APP>_KEY (for example STUDIO_CLI_RUNS_AUTO_URL=http://auto:8150), or \"runs\" in the settings file"))
	}
	action := "ops"
	if len(args) > 0 {
		action, args = args[0], args[1:]
	}
	var app, op, id, note string
	kv := map[string]string{}
	var words []string
	for i := 0; i < len(args); i++ {
		switch {
		case args[i] == "--note" && i+1 < len(args):
			note = args[i+1]
			i++
		case strings.Contains(args[i], "=") && len(words) >= 2:
			k, v, _ := strings.Cut(args[i], "=")
			kv[k] = v
		default:
			words = append(words, args[i])
		}
	}
	if len(words) > 0 {
		app = words[0]
	}
	if len(words) > 1 {
		op, id = words[1], words[1]
	}
	ctx, cancel := context.WithTimeout(context.Background(), 11*time.Minute)
	defer cancel()
	out, err := agent.RunsDo(ctx, apps, action, app, op, kv, note, id, 0)
	if err != nil {
		fatal(err)
	}
	fmt.Println(out)
}

// getMyToolsCmd is `studio-cli getmytools on|off|status|forget`.
func getMyToolsCmd(args []string, stdout, stderr io.Writer) int {
	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	if len(args) == 0 {
		args = []string{"status"}
	}
	switch args[0] {
	case "on", "off":
		cfg.GetMyTools.On = args[0] == "on"
		if err := cfg.SetKey("getmytools", cfg.GetMyTools); err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		fmt.Fprintf(stdout, "getmytools is %s for new chats.\n", args[0])
		if cfg.GetMyToolsOn() != cfg.GetMyTools.On {
			fmt.Fprintln(stderr, "STUDIO_CLI_GETMYTOOLS in the environment says otherwise and wins.")
		}
	case "status":
		state := "off"
		if cfg.GetMyToolsOn() {
			state = "on"
		}
		model := cfg.GetMyTools.Model
		if model == "" {
			model = "the chat's model"
		}
		fmt.Fprintf(stdout, "getmytools: %s · picker model: %s · up to %d tools per ask · memory %s\n", state, model, cfg.GetMyToolsMax(),
			map[bool]string{true: "off", false: "on"}[cfg.GetMyTools.NoMemory])
	case "forget":
		if err := getmytools.OpenMemory(filepath.Join(cfg.Home, "getmytools")).Forget(); err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		fmt.Fprintln(stdout, "getmytools forgot what it learned.")
	default:
		fmt.Fprintln(stderr, "usage: studio-cli getmytools on | off | status | forget")
		return 2
	}
	return 0
}
