package ui

import (
	"context"
	"fmt"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/prompts"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/workshop"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/agent"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/mcp"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/skills"
)

// The panel is /settings: pages of rows in the text bar's menu. Up and Down
// move, Enter picks, Esc goes back a page, typing narrows a long list. A row
// that needs words (an address, a key) turns the line you type on into that
// field. Everything it changes is saved at once and used by this chat.

const panelMax = 10 // rows a page may show

type prow struct {
	text, hint string
	act        func()
	fixed      bool // stays when the list is narrowed (an "add" row)
}

// pedit is a field being typed.
type pedit struct {
	label  string
	secret bool
	done   func(string)
}

type panel struct {
	b      *bar
	pages  []string // "main", "servers", "server:argos", "models", "mcp", "mcp:radio", "skills", "pack:name"
	sel    int
	rows   []prow
	edit   *pedit
	note   string // what the last action did
	bad    bool   // the note is a problem
	models []string
	asked  string // the server the model list was asked from
	busy   string // "connecting to radio …"
}

func (b *bar) openPanel() {
	b.buf, b.cur, b.menu = nil, 0, nil
	b.panel = &panel{b: b, pages: []string{"main"}}
}

func (p *panel) page() string { return p.pages[len(p.pages)-1] }

func (p *panel) open(page string) {
	p.pages = append(p.pages, page)
	p.sel, p.b.buf, p.b.cur = 0, nil, 0
}

func (p *panel) back() {
	p.b.buf, p.b.cur, p.sel = nil, 0, 0
	if p.edit != nil {
		p.edit = nil
		return
	}
	if len(p.pages) <= 1 {
		p.b.panel = nil
		return
	}
	p.pages = p.pages[:len(p.pages)-1]
}

func (p *panel) say(format string, args ...any) { p.note, p.bad = fmt.Sprintf(format, args...), false }
func (p *panel) fail(format string, args ...any) {
	p.note, p.bad = fmt.Sprintf(format, args...), true
}

// ask turns the typing line into a field.
func (p *panel) ask(label string, secret bool, start string, done func(string)) {
	p.edit = &pedit{label: label, secret: secret, done: done}
	p.b.buf = []rune(start)
	p.b.cur = len(p.b.buf)
}

// enter is the Enter key while the panel is open. Call with r.mu held.
func (p *panel) enter() {
	b := p.b
	if e := p.edit; e != nil {
		text := strings.TrimSpace(string(b.buf))
		p.edit, b.buf, b.cur = nil, nil, 0
		e.done(text)
		return
	}
	rows := p.shown()
	if len(rows) == 0 {
		return
	}
	row := rows[min(p.sel, len(rows)-1)]
	b.buf, b.cur = nil, 0
	if row.act != nil {
		row.act()
	}
}

// shown is the page's rows, narrowed by what is typed.
func (p *panel) shown() []prow {
	p.build()
	if p.edit != nil {
		return nil
	}
	typed := strings.ToLower(strings.TrimSpace(string(p.b.buf)))
	if typed == "" {
		return p.rows
	}
	var out []prow
	for _, r := range p.rows {
		if r.fixed || strings.Contains(strings.ToLower(r.text), typed) {
			out = append(out, r)
		}
	}
	return out
}

func (p *panel) title() string {
	names := map[string]string{"main": "settings", "servers": "model servers", "models": "default model", "mcp": "MCP servers", "skills": "skills", "prompts": "add-on prompts", "workshop": "workshop"}
	var parts []string
	for _, pg := range p.pages {
		if n, ok := names[pg]; ok {
			parts = append(parts, n)
		} else if _, name, ok := strings.Cut(pg, ":"); ok {
			parts = append(parts, name)
		}
	}
	return strings.Join(parts, " › ")
}

func onOff(on bool) string {
	if on {
		return "on"
	}
	return "off"
}

// keyState says how a key is set, never the key.
func keyState(env string) string {
	switch {
	case env == "":
		return "no key"
	case config.Getenv(env) == "":
		return "key " + env + " (not set)"
	case strings.HasPrefix(env, "STUDIO_CLI_KEY_"):
		return "key saved"
	}
	return "key from " + env
}

// build fills p.rows for the page on top.
func (p *panel) build() {
	b, r := p.b, p.b.r
	a, cfg := r.A, r.A.Cfg
	p.rows = nil
	add := func(text, hint string, act func()) { p.rows = append(p.rows, prow{text: text, hint: hint, act: act}) }
	kind, name, _ := strings.Cut(p.page(), ":")
	switch kind {
	case "main":
		_, _, active, _ := cfg.Active()
		on, off := 0, 0
		for _, s := range cfg.MCP {
			if s.Disabled {
				off++
			} else {
				on++
			}
		}
		add("Model servers", fmt.Sprintf("%d set up · using %s", len(cfg.Providers), active), func() { p.open("servers") })
		add("Default model", a.Model, func() { p.open("models") })
		add("MCP servers", fmt.Sprintf("%d on, %d off", on, off), func() { p.open("mcp") })
		add("Skills", fmt.Sprintf("%d packs", len(skills.Packs(cfg.Home))), func() { p.open("skills") })
		if u, _, _, from := cfg.WorkshopAddr(); u != "" {
			add("Workshop", u+" · throwaway jobs and workspaces", func() { p.open("workshop") })
		} else if from == "off" {
			add("Workshop", "off · Enter: settings", func() { p.open("workshop") })
		} else {
			add("Workshop", "not set · address + API key", func() { p.open("workshop") })
		}
		gmt := "off · Enter: settings"
		if cfg.GetMyToolsOn() {
			gmt = fmt.Sprintf("on · %d house tools behind get_tool", a.MCPToolCount())
		}
		add("getmytools", gmt, func() { p.open("getmytools") })
		on, all := 0, prompts.List(cfg.Home, cfg.PromptsOff)
		for _, pr := range all {
			if pr.On {
				on++
			}
		}
		add("Add-on prompts", fmt.Sprintf("%d on, %d off · added to every chat's system prompt", on, len(all)-on), func() { p.open("prompts") })
		theme := cfg.Theme
		if theme == "" {
			theme = "default"
		}
		add("Theme", theme+"  (Enter: next)", func() {
			names := ThemeNames()
			next := names[0]
			for i, n := range names {
				if n == theme {
					next = names[(i+1)%len(names)]
				}
			}
			if th, err := PickTheme(next, cfg.Colors); err == nil {
				r.th, cfg.Theme = th, next
				p.saved(cfg.SetKey("theme", next), "Theme is "+next+".")
			}
		})
		add("Thinking shown", r.think+"  (Enter: next)", func() {
			r.cycleThinking()
			cfg.Thinking = r.think
			p.saved(cfg.SetKey("thinking", r.think), "Thinking shown: "+r.think+".")
		})
		add("Mode at start", cfg.Mode+"  (Enter: next; full only by /mode full)", func() {
			order := []string{agent.ModeAsk, agent.ModeEdits, agent.ModeLite, agent.ModePlan}
			next := order[0]
			for i, m := range order {
				if m == cfg.Mode {
					next = order[(i+1)%len(order)]
				}
			}
			cfg.Mode = next
			a.Policy.SetMode(next)
			a.Rebuild()
			p.saved(cfg.SetKey("mode", next), "Mode is "+next+", now and for new chats.")
		})
		add("Chat shortens at", fmt.Sprintf("%d%% full  (Enter: next)", cfg.CompactPercent()), func() {
			next := map[int]int{60: 70, 70: 80, 80: 90, 90: 60}[cfg.CompactPercent()]
			if next == 0 {
				next = 80
			}
			cfg.CompactAt = next
			p.saved(cfg.SetKey("compact_at", next), fmt.Sprintf("The chat shortens itself at %d%% full.", next))
		})
		add("Close", "Esc", func() { b.panel = nil })

	case "servers":
		_, _, active, _ := cfg.Active()
		for _, n := range cfg.ProviderNames() {
			n, pr := n, cfg.Providers[n]
			mark := "○ "
			hint := pr.BaseURL + " · " + keyState(pr.KeyEnv)
			if n == active {
				mark, hint = "● ", hint+" · in use"
			}
			if n == "env" {
				hint += " · from STUDIO_CLI_BASE_URL"
			}
			add(mark+n, hint, func() { p.open("server:" + n) })
		}
		p.rows = append(p.rows, prow{text: "+ Add a model server", hint: "Argos, Studio's Model API, OpenRouter, any OpenAI-style address", fixed: true, act: p.addServer})

	case "server":
		pr, ok := cfg.Providers[name]
		if !ok {
			p.back()
			p.build()
			return
		}
		_, _, active, _ := cfg.Active()
		fromEnv := name == "env"
		if name != active {
			add("Use this server", "switch this chat and new chats to it", func() { p.useServer(name) })
		} else {
			add("In use", "this chat talks to it now", nil)
		}
		add("Pick its model", orNone(pr.Model), func() { p.open("models") })
		if fromEnv {
			add("Address", pr.BaseURL+" · set by STUDIO_CLI_BASE_URL, change it there", nil)
			add("Key", keyState(pr.KeyEnv), nil)
			return
		}
		add("Address", pr.BaseURL, func() {
			p.ask("address", false, pr.BaseURL, func(v string) {
				if v = cleanURL(v); v == "" {
					p.fail("An address starts with http:// or https://.")
					return
				}
				pr.BaseURL = v
				cfg.Providers[name] = pr
				p.saved(cfg.SaveProviders(), "Address saved.")
				if name == active {
					_ = a.UseProvider()
					p.models, p.asked = nil, ""
				}
			})
		})
		add("Key", keyState(pr.KeyEnv), func() {
			p.ask("key (paste it, or type the NAME of a variable; empty: none)", true, "", func(v string) {
				env, err := cfg.KeyFor(name, v)
				if err != nil {
					p.fail("%v", err)
					return
				}
				pr.KeyEnv = env
				cfg.Providers[name] = pr
				p.saved(cfg.SaveProviders(), "Key: "+keyState(env)+".")
				if name == active {
					_ = a.UseProvider()
					p.models, p.asked = nil, ""
				}
			})
		})
		add("Remove", "take this server out of the settings", func() {
			if name == active && len(cfg.Providers) == 1 {
				p.fail("This is the only server. Add another one first.")
				return
			}
			delete(cfg.Providers, name)
			if cfg.Provider == name {
				cfg.Provider = cfg.ProviderNames()[0]
				_ = a.UseProvider()
			}
			p.back()
			p.saved(cfg.SaveProviders(), "Removed "+name+".")
		})

	case "models":
		// The list is for the server whose page is open, or the one in use.
		server := ""
		for _, pg := range p.pages {
			if k, n, _ := strings.Cut(pg, ":"); k == "server" {
				server = n
			}
		}
		_, _, active, _ := cfg.Active()
		if server == "" {
			server = active
		}
		p.fetchModels(server)
		if p.asked == server && p.models == nil && p.busy == "" && p.note == "" {
			p.say("Asking %s for its models …", server)
		}
		for _, id := range p.models {
			id := id
			mark := "  "
			if id == a.Model && server == active {
				mark = "● "
			}
			add(mark+id, "", func() { p.pickModel(server, id) })
		}
		p.rows = append(p.rows, prow{text: "Type a model name", hint: "for a model the list does not show", fixed: true, act: func() {
			p.ask("model", false, "", func(v string) {
				if v != "" {
					p.pickModel(server, v)
				}
			})
		}})

	case "mcp":
		if name != "" {
			break
		}
		names := make([]string, 0, len(cfg.MCP))
		for n := range cfg.MCP {
			names = append(names, n)
		}
		sort.Strings(names)
		for _, n := range names {
			n, s := n, cfg.MCP[n]
			where := s.URL
			if where == "" {
				where = strings.TrimSpace(s.Command + " " + strings.Join(s.Args, " "))
			}
			mark, state := "○ ", "off"
			switch c := a.MCP[n]; {
			case s.Disabled:
			case c != nil:
				mark, state = "● ", fmt.Sprintf("on · %d tools", len(c.Tools))
			default:
				mark, state = "✗ ", "not answering"
			}
			add(mark+n, clipRunes(where, 50)+" · "+state, func() { p.open("mcp:" + n) })
		}
		for n, from := range a.MCPFrom {
			if _, own := cfg.MCP[n]; !own && from == "Studio" {
				add("● "+n, "through Hermes Studio's gateway · change it in Studio", nil)
			}
		}
		p.rows = append(p.rows, prow{text: "+ Add an MCP server", hint: "a web address, or a command that starts one", fixed: true, act: p.addMCP})
	}
	if kind == "mcp" && name != "" {
		p.rows = nil
		s, ok := cfg.MCP[name]
		if !ok {
			p.back()
			p.build()
			return
		}
		own := s.From == "config"
		c := a.MCP[name]
		switch {
		case s.Disabled:
			add("Turn on", "connect it for this chat and new chats", func() { p.mcpSwitch(name, true) })
		case c != nil:
			add("Turn off", fmt.Sprintf("on now · %d tools", len(c.Tools)), func() { p.mcpSwitch(name, false) })
		default:
			add("Try again", "it did not answer", func() { p.mcpConnect(name) })
			add("Turn off", "stop trying at the start of a chat", func() { p.mcpSwitch(name, false) })
		}
		if !own {
			add("Address", orNone(s.URL)+" · set by "+s.From+", change it there", nil)
			return
		}
		if s.URL != "" {
			add("Address", s.URL, func() {
				p.ask("address", false, s.URL, func(v string) {
					if v = cleanURL(v); v == "" {
						p.fail("An address starts with http:// or https://.")
						return
					}
					s.URL = v
					cfg.MCP[name] = s
					p.saved(cfg.SaveMCP(), "Address saved.")
					p.mcpConnect(name)
				})
			})
			add("Key", keyState(bearerEnv(s)), func() {
				p.ask("key (paste it, or type the NAME of a variable; empty: none)", true, "", func(v string) {
					env, err := cfg.KeyFor("MCP_"+name, v)
					if err != nil {
						p.fail("%v", err)
						return
					}
					setBearer(&s, env)
					cfg.MCP[name] = s
					p.saved(cfg.SaveMCP(), "Key: "+keyState(env)+".")
					p.mcpConnect(name)
				})
			})
		} else {
			add("Command", strings.TrimSpace(s.Command+" "+strings.Join(s.Args, " ")), nil)
		}
		add("Remove", "take it out of the settings", func() {
			a.DropMCP(name)
			delete(cfg.MCP, name)
			a.Rebuild()
			p.back()
			p.saved(cfg.SaveMCP(), "Removed "+name+".")
		})
	}

	switch kind {
	case "skills":
		for _, pk := range skills.Packs(cfg.Home) {
			pk := pk
			add(pk.Name, fmt.Sprintf("%d skills · %s", pk.Skills, clipRunes(pk.Source, 50)), func() { p.open("pack:" + pk.Name) })
		}
		found := skills.Find(agent.SkillDirs(cfg.Home, a.Env.Cwd()))
		p.rows = append(p.rows, prow{text: "+ Add a skill pack", hint: fmt.Sprintf("a git address or a folder · the model can read %d skills now", len(found)), fixed: true, act: func() {
			p.ask("git address or folder", false, "", func(v string) {
				if v == "" {
					return
				}
				p.busy = "getting " + v + " …"
				go func() {
					ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
					defer cancel()
					pack, list, err := skills.Install(ctx, cfg.Home, v)
					r.mu.Lock()
					defer r.mu.Unlock()
					p.busy = ""
					if err != nil {
						p.fail("%v", err)
					} else {
						a.Rebuild()
						p.say("Added %s: %d skills.", pack, len(list))
					}
					if r.bar == b {
						b.draw()
					}
				}()
			})
		}})
	case "workshop":
		p.workshopPage(add)
	case "getmytools":
		p.getMyToolsPage(add)
	case "prompts":
		for _, pr := range prompts.List(cfg.Home, cfg.PromptsOff) {
			pr := pr
			mark, hint := "● ", "on · Enter: turn off"
			if !pr.On {
				mark, hint = "○ ", "off · Enter: turn on"
			}
			from := pr.Source
			if from == "" {
				from = pr.Path
			}
			add(mark+pr.Name, hint+" · "+clipRunes(from, 50), func() {
				err := cfg.SetPromptOn(pr.Name, !pr.On)
				a.Rebuild()
				state := "on"
				if pr.On {
					state = "off"
				}
				p.saved(err, pr.Name+" is "+state+", for this chat and new ones.")
			})
		}
		p.rows = append(p.rows, prow{text: "+ Add a prompt", hint: "a .md file here or an https address · or drop files in " + clipRunes(prompts.Dir(cfg.Home), 40), fixed: true, act: func() {
			p.ask("file or https address", false, "", func(v string) {
				if v == "" {
					return
				}
				if !strings.Contains(v, "://") {
					if h, err := os.UserHomeDir(); err == nil && strings.HasPrefix(v, "~/") {
						v = filepath.Join(h, v[2:])
					} else if !filepath.IsAbs(v) {
						v = filepath.Join(a.Env.Cwd(), v)
					}
				}
				p.busy = "getting " + v + " …"
				go func() {
					ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
					defer cancel()
					pr, err := prompts.Add(ctx, cfg.Home, v, "")
					r.mu.Lock()
					defer r.mu.Unlock()
					p.busy = ""
					if err != nil {
						p.fail("%v", err)
					} else {
						_ = cfg.SetPromptOn(pr.Name, true)
						a.Rebuild()
						p.say("Added %s (%d bytes); it is on.", pr.Name, pr.Bytes)
					}
					if r.bar == b {
						b.draw()
					}
				}()
			})
		}})
	case "pack":
		add("Remove this pack", "its skills leave the model's list", func() {
			err := skills.Remove(cfg.Home, name)
			a.Rebuild()
			p.back()
			p.saved(err, "Removed "+name+".")
		})
		add("Back", "", func() { p.back() })
	}
}

func orNone(s string) string {
	if s == "" {
		return "none"
	}
	return s
}

func cleanURL(v string) string {
	v = strings.TrimRight(strings.TrimSpace(v), "/")
	if !strings.HasPrefix(v, "http://") && !strings.HasPrefix(v, "https://") || strings.ContainsAny(v, " \t") {
		return ""
	}
	return v
}

// bearerEnv finds the variable an MCP server's Authorization header names.
func bearerEnv(s config.MCPServer) string {
	v := s.Headers["Authorization"]
	if i := strings.Index(v, "${"); i >= 0 {
		if j := strings.Index(v[i:], "}"); j > 2 {
			return v[i+2 : i+j]
		}
	}
	return ""
}

func setBearer(s *config.MCPServer, env string) {
	if env == "" {
		delete(s.Headers, "Authorization")
		return
	}
	if s.Headers == nil {
		s.Headers = map[string]string{}
	}
	s.Headers["Authorization"] = "Bearer ${" + env + "}"
}

func (p *panel) saved(err error, done string) {
	if err != nil {
		p.fail("It is on for this chat, but could not be saved: %v", err)
		return
	}
	p.say("%s", done)
}

func safeLabel(v string) string {
	v = strings.ToLower(strings.TrimSpace(v))
	var b strings.Builder
	for _, c := range v {
		if c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '_' {
			b.WriteRune(c)
		}
	}
	return b.String()
}

// addServer asks for a name, an address and a key, one after the other.
func (p *panel) addServer() {
	cfg := p.b.r.A.Cfg
	p.ask("name for the server (like argos)", false, "", func(name string) {
		name = safeLabel(name)
		if name == "" || name == "env" {
			p.fail("A name is letters and numbers, like argos or openrouter.")
			return
		}
		if _, ok := cfg.Providers[name]; ok {
			p.fail("%s is already there. Open it to change it.", name)
			return
		}
		p.ask("address (like http://argos:8080/v1)", false, "http://", func(addr string) {
			if addr = cleanURL(addr); addr == "" {
				p.fail("An address starts with http:// or https://. Nothing was added.")
				return
			}
			p.ask("key (paste it, or type the NAME of a variable; empty: none)", true, "", func(key string) {
				env, err := cfg.KeyFor(name, key)
				if err != nil {
					p.fail("%v", err)
					return
				}
				cfg.Providers[name] = config.Provider{BaseURL: addr, KeyEnv: env}
				if cfg.Provider == "" {
					cfg.Provider = name
				}
				p.saved(cfg.SaveProviders(), "Added "+name+". Open it to use it and pick its model.")
				p.open("server:" + name)
			})
		})
	})
}

func (p *panel) useServer(name string) {
	a, cfg := p.b.r.A, p.b.r.A.Cfg
	old := cfg.Provider
	cfg.Provider = name
	if err := a.UseProvider(); err != nil {
		cfg.Provider = old
		p.fail("%v", err)
		return
	}
	p.models, p.asked = nil, ""
	note := "Using " + name + "."
	if m := cfg.Providers[name].Model; m != "" {
		a.Model, cfg.Model = m, ""
		a.Rebuild()
		note += " Model " + m + "."
	} else {
		note += " Pick its model next: this chat still asks for " + a.Model + "."
	}
	if name == "env" {
		p.say("%s", note)
		return
	}
	err := cfg.SaveProviders()
	if _, ok := cfg.Providers["env"]; ok && err == nil {
		note += " STUDIO_CLI_BASE_URL is set, so a new chat starts on that server."
	}
	p.saved(err, note)
}

func (p *panel) pickModel(server, id string) {
	a, cfg := p.b.r.A, p.b.r.A.Cfg
	_, _, active, _ := cfg.Active()
	var err error
	if server == "env" {
		err = cfg.SetKey("model", id)
	} else {
		pr := cfg.Providers[server]
		pr.Model = id
		cfg.Providers[server] = pr
		if err = cfg.SaveProviders(); err == nil {
			err = cfg.DelKey("model") // the server's own model is the default now
		}
	}
	note := "Default model for " + server + " is " + id + "."
	if server == active {
		a.Model, cfg.Model = id, ""
		a.Rebuild()
		note = "Model is " + id + ", now and for new chats."
	}
	p.back()
	p.saved(err, note)
}

// fetchModels asks a server for its models, once, in the background.
func (p *panel) fetchModels(server string) {
	if p.asked == server {
		return
	}
	p.asked, p.models = server, nil
	b, r := p.b, p.b.r
	cfg := r.A.Cfg
	pr, ok := cfg.Providers[server]
	if !ok {
		return
	}
	keep := cfg.Provider
	cfg.Provider = server
	client := *r.A.Client
	if _, key, _, err := cfg.Active(); err == nil {
		client.BaseURL, client.Key = pr.BaseURL, key
	}
	cfg.Provider = keep
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		ids, err := client.Models(ctx)
		r.mu.Lock()
		defer r.mu.Unlock()
		if p.asked != server {
			return
		}
		if err != nil {
			p.fail("%s did not list its models: %v", server, err)
		} else {
			sort.Strings(ids)
			p.models = ids
			p.say("%d models on %s. Type to narrow the list.", len(ids), server)
		}
		if r.bar == b {
			b.draw()
		}
	}()
}

// addMCP asks for a name, then an address or a command, then a key.
func (p *panel) addMCP() {
	cfg := p.b.r.A.Cfg
	p.ask("name for the MCP server (like radio)", false, "", func(name string) {
		name = safeLabel(name)
		if name == "" {
			p.fail("A name is letters and numbers, like radio or wiki.")
			return
		}
		if _, ok := cfg.MCP[name]; ok {
			p.fail("%s is already there. Open it to change it.", name)
			return
		}
		p.ask("address (http://…/mcp) or the command that starts it", false, "", func(where string) {
			if where == "" {
				p.fail("Nothing was added.")
				return
			}
			s := config.MCPServer{From: "config"}
			if u := cleanURL(where); u != "" {
				s.URL = u
			} else if strings.Contains(where, "://") {
				p.fail("That address has a space in it or is not http. Nothing was added.")
				return
			} else {
				parts := strings.Fields(where)
				s.Command, s.Args = parts[0], parts[1:]
				cfg.MCP[name] = s
				p.saved(cfg.SaveMCP(), "Added "+name+".")
				p.mcpConnect(name)
				return
			}
			p.ask("key (paste it, or type the NAME of a variable; empty: none)", true, "", func(key string) {
				env, err := cfg.KeyFor("MCP_"+name, key)
				if err != nil {
					p.fail("%v", err)
					return
				}
				setBearer(&s, env)
				cfg.MCP[name] = s
				p.saved(cfg.SaveMCP(), "Added "+name+".")
				p.mcpConnect(name)
			})
		})
	})
}

func (p *panel) mcpSwitch(name string, on bool) {
	a, cfg := p.b.r.A, p.b.r.A.Cfg
	s := cfg.MCP[name]
	s.Disabled = !on
	cfg.MCP[name] = s
	var err error
	if s.From == "config" {
		err = cfg.SaveMCP()
	}
	if !on {
		a.DropMCP(name)
		a.Rebuild()
		if s.From != "config" {
			p.say("%s is off for this chat. It is set by %s, so a new chat connects to it again.", name, s.From)
			return
		}
		p.saved(err, name+" is off.")
		return
	}
	p.saved(err, name+" is on.")
	p.mcpConnect(name)
}

// mcpConnect connects one server in the background and gives its tools to the model.
func (p *panel) mcpConnect(name string) {
	b, r := p.b, p.b.r
	a := r.A
	s, ok := a.Cfg.MCP[name]
	if !ok || s.Disabled {
		return
	}
	a.DropMCP(name)
	p.busy = "connecting to " + name + " …"
	spec := agent.SpecOf(name, s)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		c, err := mcp.Connect(ctx, spec)
		r.mu.Lock()
		defer r.mu.Unlock()
		p.busy = ""
		if err != nil {
			p.fail("%s did not answer: %v", name, err)
		} else {
			a.DropMCP(name)
			a.MCP[name] = c
			a.Rebuild()
			p.say("%s is connected: %d tools.", name, len(c.Tools))
		}
		if r.bar == b {
			b.draw()
		}
	}()
}

// workshopPage is /settings → Workshop: address, key, test, on/off. Every change applies to this chat at once.
func (p *panel) workshopPage(add func(text, hint string, act func())) {
	b, r := p.b, p.b.r
	a, cfg := r.A, r.A.Cfg
	u, key, env, from := cfg.WorkshopAddr()
	if from == "off" {
		add("Turn Workshop on", "for this chat and new ones", func() {
			cfg.Workshop.Off = false
			err := cfg.SetKey("workshop", cfg.Workshop)
			p.workshopApply(err, "Workshop is on.")
		})
		return
	}
	where := "not set"
	if u != "" {
		where = u
		if from == "STUDIO_WORKSHOP_URL" {
			where += " · from STUDIO_WORKSHOP_URL (saving here takes over)"
		}
	}
	add("Address", where, func() {
		start := u
		if start == "" {
			start = "http://"
		}
		p.ask("Workshop's address (http://<host>:8175)", false, start, func(v string) {
			v = strings.TrimSuffix(cleanURL(v), "/mcp")
			if v == "" {
				p.fail("An address starts with http:// or https://.")
				return
			}
			p.workshopApply(cfg.UseWorkshop(v, env), "Address saved.")
		})
	})
	keyHint := "none · paste the API key from Workshop's page"
	if key != "" {
		keyHint = "set (" + env + ")"
	}
	add("Key", keyHint, func() {
		if u == "" {
			p.fail("Set the address first.")
			return
		}
		p.ask("key (paste it, or type the NAME of a variable)", true, "", func(v string) {
			e, err := cfg.KeyFor("workshop", v)
			if err != nil {
				p.fail("%v", err)
				return
			}
			p.workshopApply(cfg.UseWorkshop(u, e), "Key saved in keys.env.")
		})
	})
	if u != "" {
		add("Test", "ask Workshop who this key is and what it may do", func() {
			p.busy = "asking Workshop …"
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
				defer cancel()
				l, err := workshop.Client{URL: u}.Check(ctx, key)
				r.mu.Lock()
				defer r.mu.Unlock()
				p.busy = ""
				if err != nil {
					p.fail("%v", err)
				} else {
					p.say("Workshop answers: %s.", l.Line())
				}
				if r.bar == b {
					b.draw()
				}
			}()
		})
		add("Turn Workshop off", "keep the settings; the model stops seeing Workshop", func() {
			cfg.Workshop.Off = true
			err := cfg.SetKey("workshop", cfg.Workshop)
			delete(cfg.MCP, "workshop")
			a.DropMCP("workshop")
			a.Rebuild()
			p.saved(err, "Workshop is off for this chat and new ones.")
		})
	}
	if cfg.Sandbox.Kind == "workshop" {
		add("Clean room", "this chat's bash runs in a Workshop workspace (--sandbox workshop); it uses these settings when a chat starts", nil)
	}
}

// workshopApply reconnects Workshop's MCP server after a change, so this chat has it at once.
func (p *panel) workshopApply(err error, done string) {
	a, cfg := p.b.r.A, p.b.r.A.Cfg
	if err != nil {
		p.fail("%v", err)
		return
	}
	cfg.Workshop.Off = false
	_ = cfg.UseWorkshop(cfg.Workshop.URL, cfg.Workshop.KeyEnv)
	a.DropMCP("workshop")
	if _, ok := cfg.MCP["workshop"]; ok {
		p.say("%s", done)
		p.mcpConnect("workshop")
		return
	}
	a.Rebuild()
	p.say("%s", done)
}

// getMyToolsPage is /settings → getmytools (also /getmytools settings).
func (p *panel) getMyToolsPage(add func(string, string, func())) {
	r := p.b.r
	a, cfg := r.A, r.A.Cfg
	on := cfg.GetMyToolsOn()
	state := "off: the house's MCP tools are in the model's list · Enter: turn on"
	if on {
		state = "on: only the basic tools stay in the list · Enter: turn off"
	}
	add("Tool picker", state, func() {
		want := !cfg.GetMyTools.On
		err := a.SetGetMyTools(want)
		switch {
		case err != nil:
			p.saved(err, "")
		case want != cfg.GetMyToolsOn():
			p.fail("Saved, but STUDIO_CLI_GETMYTOOLS in the environment says otherwise and wins.")
		case want:
			p.say("getmytools is on: %d house tools now sit behind get_tool.", a.MCPToolCount())
		default:
			p.say("getmytools is off: the house tools are back in the list.")
		}
	})
	kind := "full: a chat model reads the whole toolbox and picks · Enter: lite"
	if strings.EqualFold(cfg.GetMyTools.Mode, "lite") {
		kind = "lite: a ranker scores every tool, code picks · Enter: full"
	}
	add("Picker kind", kind, func() {
		if strings.EqualFold(cfg.GetMyTools.Mode, "lite") {
			cfg.GetMyTools.Mode = "full"
		} else {
			cfg.GetMyTools.Mode = "lite"
		}
		cfg.GetMyTools.Local = true
		msg := "Picker kind saved."
		if cfg.GetMyTools.Mode == "lite" && cfg.GetMyTools.RankerModel == "" {
			msg = "Lite saved. Set a ranker model below, or full stays in use."
		}
		p.saved(cfg.SetKey("getmytools", cfg.GetMyTools), msg)
	})
	if strings.EqualFold(cfg.GetMyTools.Mode, "lite") {
		rk := cfg.GetMyTools.RankerModel
		if rk == "" {
			rk = "none yet"
		}
		add("Ranker model", rk+" · Enter: type a /v1/rerank model name", func() {
			p.ask("Ranker model: ", false, cfg.GetMyTools.RankerModel, func(v string) {
				cfg.GetMyTools.RankerModel, cfg.GetMyTools.Local = v, true
				p.saved(cfg.SetKey("getmytools", cfg.GetMyTools), "Ranker model saved.")
			})
		})
		ru := cfg.GetMyTools.RankerURL
		if ru == "" {
			ru = "the chat's model server"
		}
		add("Ranker address", ru+" · Enter: type a /v1 address (empty = the chat's server)", func() {
			p.ask("Ranker address: ", false, cfg.GetMyTools.RankerURL, func(v string) {
				cfg.GetMyTools.RankerURL, cfg.GetMyTools.Local = v, true
				p.saved(cfg.SetKey("getmytools", cfg.GetMyTools), "Ranker address saved.")
			})
		})
		em := cfg.GetMyTools.EmbedModel
		if em == "" {
			em = "none: the ranker scores every tool"
		}
		add("Embedding model", em+" · Enter: a /v1/embeddings model that picks the closest tools first (fast on a CPU)", func() {
			p.ask("Embedding model: ", false, cfg.GetMyTools.EmbedModel, func(v string) {
				cfg.GetMyTools.EmbedModel, cfg.GetMyTools.Local = v, true
				p.saved(cfg.SetKey("getmytools", cfg.GetMyTools), "Embedding model saved.")
			})
		})
		ck := cfg.GetMyTools.RankerCheck
		if ck == "" {
			ck = "none"
		}
		add("Check ranker", ck+" · Enter: a second ranker that must agree on a single pick", func() {
			p.ask("Check ranker: ", false, cfg.GetMyTools.RankerCheck, func(v string) {
				cfg.GetMyTools.RankerCheck, cfg.GetMyTools.Local = v, true
				p.saved(cfg.SetKey("getmytools", cfg.GetMyTools), "Check ranker saved.")
			})
		})
	}
	model := cfg.GetMyTools.Model
	if model == "" {
		model = "the chat's model"
	}
	add("Picker model", model+" · Enter: type a model name (empty = the chat's model)", func() {
		p.ask("Picker model: ", false, cfg.GetMyTools.Model, func(v string) {
			cfg.GetMyTools.Model, cfg.GetMyTools.Local = v, true
			p.saved(cfg.SetKey("getmytools", cfg.GetMyTools), "Picker model saved.")
		})
	})
	add("Tools per ask", fmt.Sprintf("%d  (Enter: next)", cfg.GetMyToolsMax()), func() {
		cfg.GetMyTools.Max, cfg.GetMyTools.Local = cfg.GetMyToolsMax()%5+1, true
		p.saved(cfg.SetKey("getmytools", cfg.GetMyTools), fmt.Sprintf("Up to %d tools per ask.", cfg.GetMyTools.Max))
	})
	mem := "on: learns which tools fit which asks · Enter: turn off"
	if cfg.GetMyTools.NoMemory {
		mem = "off · Enter: turn on"
	}
	add("Memory", mem, func() {
		cfg.GetMyTools.NoMemory = !cfg.GetMyTools.NoMemory
		p.saved(cfg.SetKey("getmytools", cfg.GetMyTools), "Memory saved.")
	})
	add("Forget what it learned", "wipes "+filepath.Join(cfg.Home, "getmytools", "memory.json"), func() {
		if err := a.GetMyToolsForget(); err != nil {
			p.fail("%v", err)
			return
		}
		p.say("Forgotten.")
	})
	if a.Studio != nil {
		src := "set here · Enter: follow the linked Studio's Settings → Tools card instead"
		if a.GetMyToolsFrom != "" {
			src = "following " + a.GetMyToolsFrom + " · change it there, or here to set it on this machine"
		}
		add("Where it's set", src, func() {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if err := a.FollowStudio(ctx); err != nil {
				p.fail("%v", err)
				return
			}
			p.say("Following %s.", a.GetMyToolsFrom)
		})
	}
	if held := a.GetMyToolsHeld(); len(held) > 0 {
		add("Handed in this chat", strings.Join(held, ", "), nil)
	}
}
