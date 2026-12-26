// Package config reads Ithaca's settings: a JSON file, then the
// environment, then flags. Secrets are named by env var, never stored.
package config

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/runs"
)

// Provider is one OpenAI-compatible endpoint.
type Provider struct {
	BaseURL string            `json:"base_url"`
	KeyEnv  string            `json:"api_key_env,omitempty"`
	Model   string            `json:"model,omitempty"`
	Headers map[string]string `json:"headers,omitempty"`
}

// RunApp is one app's run gateway.
type RunApp struct {
	URL    string `json:"url"`
	KeyEnv string `json:"key_env,omitempty"` // the env var that holds the key
}

// RunApps is every run gateway Ithaca knows: the settings file's, then
// STUDIO_CLI_RUNS_<NAME>_URL and _KEY from the environment (they win).
func (c *Config) RunApps() map[string]*runs.App {
	out := map[string]*runs.App{}
	for name, a := range c.Runs {
		name = strings.ToLower(strings.TrimSpace(name))
		if name == "" || strings.TrimSpace(a.URL) == "" {
			continue
		}
		out[name] = &runs.App{Name: name, URL: strings.TrimRight(strings.TrimSpace(a.URL), "/"), Key: os.Getenv(a.KeyEnv), From: "settings"}
	}
	for name, a := range runs.FromEnv(os.Environ()) {
		out[name] = a
	}
	return out
}

// MCPServer is one MCP server: a web address or a local command.
type MCPServer struct {
	URL      string            `json:"url,omitempty"`
	Headers  map[string]string `json:"headers,omitempty"` // values may use ${ENV_NAME}
	Command  string            `json:"command,omitempty"`
	Args     []string          `json:"args,omitempty"`
	Env      map[string]string `json:"env,omitempty"`
	Disabled bool              `json:"disabled,omitempty"`
	// From says where the entry came from, for the /mcp list.
	From string `json:"-"`
	// Raw: values are used as given, with no ${NAME} filling (servers a client passed in).
	Raw bool `json:"-"`
}

// StudioLink is a Hermes Studio on this or another machine.
type StudioLink struct {
	URL      string `json:"url,omitempty"`
	TokenEnv string `json:"token_env,omitempty"` // default STUDIO_TOKEN, then HERMES_WEB_UI_TOKEN
	// MCP: use the MCP servers Studio offers through its gateway.
	// "" or "off": only this machine's own servers. "backup": own servers first,
	// Studio's for names that are missing here or don't answer. "first":
	// Studio's first, own as the backup. "only": Studio's and no own servers.
	MCP string `json:"mcp,omitempty"`
	// Profile: the Studio profile whose settings this machine follows (getmytools); "" = the account's active one.
	Profile string `json:"profile,omitempty"`
}

// Token reads the Studio token from the environment.
func (l StudioLink) Token() string {
	if l.TokenEnv != "" {
		return os.Getenv(l.TokenEnv)
	}
	if t := os.Getenv("STUDIO_TOKEN"); t != "" {
		return t
	}
	return os.Getenv("HERMES_WEB_UI_TOKEN")
}

// Guard is the auditor: a classifier for incoming text and an optional model for commands.
type Guard struct {
	URL       string  `json:"url,omitempty"` // a text-classification server (POST /predict)
	KeyEnv    string  `json:"api_key_env,omitempty"`
	Threshold float64 `json:"threshold,omitempty"` // default 0.5 (guard.DefaultThreshold)
	// Scan: which results are checked. web and mcp by default; files and bash can be added.
	Scan []string `json:"scan,omitempty"`
	// OnHit: "warn" (default: the model is told, and the chat asks before changes) or "block" (the text is withheld too).
	OnHit string `json:"on_hit,omitempty"`
	// CommandModel, when set, looks at each changing command in full mode; a doubt becomes a question.
	CommandModel string `json:"command_model,omitempty"`
}

// Scans reports whether results of a kind are checked.
func (g Guard) Scans(kind string) bool {
	if g.URL == "" {
		return false
	}
	list := g.Scan
	if len(list) == 0 {
		list = []string{"web", "mcp"}
	}
	for _, k := range list {
		if k == kind {
			return true
		}
	}
	return false
}

// WorkshopLink is where Workshop is and which key Ithaca uses there.
type WorkshopLink struct {
	URL    string `json:"url,omitempty"`     // e.g. http://unraid:8175 (no /mcp)
	KeyEnv string `json:"key_env,omitempty"` // the variable (or keys.env entry) with the key
	Off    bool   `json:"off,omitempty"`     // keep the settings but don't use Workshop
}

// WorkshopAddr is Workshop's address and key: the settings first, then
// STUDIO_WORKSHOP_URL / STUDIO_WORKSHOP_KEY (env or keys.env). from says which.
func (c *Config) WorkshopAddr() (url, key, keyEnv, from string) {
	if c.Workshop.Off {
		return "", "", "", "off"
	}
	if c.Workshop.URL != "" {
		env := c.Workshop.KeyEnv
		if env == "" {
			env = "STUDIO_WORKSHOP_KEY"
		}
		return strings.TrimRight(c.Workshop.URL, "/"), Getenv(env), env, "settings"
	}
	if u := Getenv("STUDIO_WORKSHOP_URL"); u != "" {
		return strings.TrimRight(u, "/"), Getenv("STUDIO_WORKSHOP_KEY"), "STUDIO_WORKSHOP_KEY", "STUDIO_WORKSHOP_URL"
	}
	return "", "", "", ""
}

// UseWorkshop sets (or with url "" removes) the Workshop link, live: the MCP
// entry is remade so a Rebuild picks it up. It saves the settings.
func (c *Config) UseWorkshop(url, keyEnv string) error {
	c.Workshop = WorkshopLink{URL: strings.TrimRight(strings.TrimSpace(url), "/"), KeyEnv: keyEnv}
	if s, ok := c.MCP["workshop"]; ok && s.From != "config" {
		delete(c.MCP, "workshop")
	}
	c.addWorkshopMCP()
	return c.SetKey("workshop", c.Workshop)
}

func (c *Config) addWorkshopMCP() {
	if s, ok := c.MCP["workshop"]; ok && s.From == "config" {
		return // an own "mcp" entry named workshop wins
	}
	u, key, env, from := c.WorkshopAddr()
	if u == "" {
		delete(c.MCP, "workshop")
		return
	}
	s := MCPServer{URL: u + "/mcp", From: from}
	if from == "settings" {
		s.From = "workshop"
	}
	if key != "" {
		s.Headers = map[string]string{"Authorization": "Bearer ${" + env + "}"}
	}
	c.MCP["workshop"] = s
}

// Sandbox runs the model's bash in a throwaway Docker container.
type Sandbox struct {
	Kind    string `json:"kind,omitempty"`    // "" (this machine), "docker" or "workshop" (a workspace on Workshop: STUDIO_WORKSHOP_URL and _KEY)
	Image   string `json:"image,omitempty"`   // default ubuntu:24.04
	Network string `json:"network,omitempty"` // "on" (default) or "off"
	Mount   string `json:"mount,omitempty"`   // "rw" (default) or "ro": how the working folder is shared
	Root    bool   `json:"root,omitempty"`    // run as root inside (to install packages); default: your own user
	Memory  string `json:"memory,omitempty"`  // default 4g
	CPUs    string `json:"cpus,omitempty"`    // default 2
}

// Permissions are the saved allow and deny rules, such as "bash:git *".
type Permissions struct {
	Allow []string `json:"allow,omitempty"`
	Deny  []string `json:"deny,omitempty"`
}

// Config is everything a run needs.
type Config struct {
	Provider  string              `json:"provider,omitempty"`
	Providers map[string]Provider `json:"providers,omitempty"`
	Model     string              `json:"model,omitempty"`
	// VisionModel, when set, looks at pictures for a main model that can't.
	VisionModel string `json:"vision_model,omitempty"`
	// Mode: ask, edits, lite, full, plan.
	Mode string `json:"mode,omitempty"`
	// Tools: "standard" (bash first, plus file, picture, web, todo, task tools) or "bash" (bash and view_image only).
	Tools         string               `json:"tools,omitempty"`
	ContextTokens int                  `json:"context_tokens,omitempty"`
	MaxTokens     int                  `json:"max_tokens,omitempty"`
	MaxTurns      int                  `json:"max_turns,omitempty"`
	BashTimeout   int                  `json:"bash_timeout_seconds,omitempty"`
	MCP           map[string]MCPServer `json:"mcp,omitempty"`
	// MCPDirectMax: with more MCP tools than this, the model gets mcp_tools/mcp_call instead of every schema.
	MCPDirectMax int         `json:"mcp_direct_max,omitempty"`
	SearchURL    string      `json:"search_url,omitempty"` // a SearXNG address
	ArgosURL     string      `json:"argos_url,omitempty"`  // Argos without /v1, for saved contexts
	Priority     string      `json:"argos_priority,omitempty"`
	Permissions  Permissions `json:"permissions,omitempty"`
	Studio       StudioLink  `json:"studio,omitempty"`
	// Runs: apps with a run gateway (/v1/runs): A.U.T.O, T.I.T.A.N, Overseer, Workshop. The key is named, never saved.
	Runs    map[string]RunApp `json:"runs,omitempty"`
	Guard   Guard             `json:"guard,omitempty"`
	Sandbox Sandbox           `json:"sandbox,omitempty"`
	// Compact: "fast" (default: a digest built by code, no model call, old turns kept for recall) or "model" (the model writes a summary).
	Compact string `json:"compact,omitempty"`
	// Markdown: false shows replies as the model wrote them, marks and all.
	Markdown *bool `json:"markdown,omitempty"`
	// Bar: false turns off the text bar pinned to the bottom of the terminal (the menu and the footer with it);
	// true turns it on where it is off by default (a Windows console). STUDIO_CLI_BAR=on|off wins.
	Bar *bool `json:"bar,omitempty"`
	// LoopCut: false stops Ithaca from cutting replies that repeat themselves.
	LoopCut *bool `json:"loop_cut,omitempty"`
	// Forget: true gives the model a forget tool to drop old tool results itself.
	Forget bool `json:"forget,omitempty"`
	// Workshop is the house's Workshop (throwaway jobs and workspaces): its
	// address and the name of the variable or keys.env entry that holds this
	// caller's key. Set it in /settings → Workshop or with `ithaca workshop connect`.
	// STUDIO_WORKSHOP_URL and STUDIO_WORKSHOP_KEY still work when it is empty.
	Workshop WorkshopLink `json:"workshop,omitempty"`
	// PromptsOff names add-on prompts (files in <home>/prompts) that are not added to chats.
	PromptsOff []string `json:"prompts_off,omitempty"`
	// HooksEnv names secret-looking env vars that hooks may still see.
	HooksEnv []string `json:"hooks_env,omitempty"`
	// TrustedMCP lists project .mcp.json files the user said yes to.
	TrustedMCP []string `json:"trusted_mcp,omitempty"`
	Homelab    *bool    `json:"homelab,omitempty"` // false: don't add Studio, Radio Tower, Workshop from env
	// Theme: one of ui.Themes (default, light, dark, forest, castle …). Colors overrides parts of it
	// (title, accent, prompt, warn, dim) with "#rrggbb" or a 0-255 colour number.
	// Coordinator: false turns off the chats tool and `ithaca coordinator`: chats on this PC then can't read or ask each other.
	Coordinator *bool `json:"coordinator,omitempty"`
	// GetMyTools: when on, the MCP servers' tools sit behind a tool picker
	// (get_tool, use_tool, put_back) and the model holds only the basic tools.
	// /getmytools turns it on or off; STUDIO_CLI_GETMYTOOLS=on|off wins.
	GetMyTools GetMyTools `json:"getmytools,omitempty"`
	// Keys: false turns off the key vault for agents (the keys tool and bash's keys); `ithaca key` still works.
	Keys *bool `json:"keys,omitempty"`
	// Effort is sent to the model server as reasoning_effort: minimal, low, medium, high, xhigh or max. Empty sends nothing.
	Effort string `json:"effort,omitempty"`
	// Thinking: how much of the model's thinking the screen shows: off, lite (one line, default) or full.
	Thinking string `json:"thinking,omitempty"`
	// CompactAt: the chat is shortened when the context is this full, in percent (50 to 95, default 80).
	CompactAt int               `json:"compact_at,omitempty"`
	Theme     string            `json:"theme,omitempty"`
	Colors    map[string]string `json:"colors,omitempty"`

	Home string `json:"-"`
	Path string `json:"-"`
}

// Home is Ithaca's own folder: STUDIO_CLI_HOME, else ~/.ithaca. The program was
// called studio-cli, so a ~/.studio-cli from then moves there once.
func Home() string {
	if h := os.Getenv("STUDIO_CLI_HOME"); h != "" {
		return h
	}
	home, err := os.UserHomeDir()
	if err != nil {
		home = "."
	}
	return adoptHome(filepath.Join(home, ".ithaca"), filepath.Join(home, ".studio-cli"))
}

// adoptHome renames the old settings folder to the new name and leaves a link
// at the old one, so settings, keys and saved chats carry over, and an older
// program or a saved path still finds them. Where that can't be done (a mount
// point, no right to make links) the old folder stays in use: one folder, never
// two that drift apart.
func adoptHome(dir, old string) string {
	if _, err := os.Lstat(dir); err == nil {
		return dir
	}
	if _, err := os.Stat(old); err != nil {
		return dir
	}
	if err := os.Rename(old, dir); err != nil {
		if _, err := os.Lstat(dir); err == nil {
			return dir // another Ithaca just moved it
		}
		return old
	}
	if err := os.Symlink(dir, old); err != nil && os.Rename(dir, old) == nil {
		return old
	}
	return dir
}

// Load reads the config file (if any) and applies the environment.
func Load() (*Config, error) {
	c := &Config{Home: Home()}
	c.Path = filepath.Join(c.Home, "config.json")
	if raw, err := os.ReadFile(c.Path); err == nil {
		if err := json.Unmarshal(raw, c); err != nil {
			return nil, fmt.Errorf("%s isn't valid JSON (%v). Fix it or delete it", c.Path, err)
		}
	}
	c.Home = Home()
	c.Path = filepath.Join(c.Home, "config.json")
	if c.Providers == nil {
		c.Providers = map[string]Provider{}
	}
	if c.MCP == nil {
		c.MCP = map[string]MCPServer{}
	}
	for name, s := range c.MCP {
		s.From = "config"
		c.MCP[name] = s
	}
	loadKeys(c.Home)
	c.env()
	if c.Mode == "" {
		c.Mode = "ask"
	}
	if c.Tools == "" {
		c.Tools = "standard"
	}
	if c.ContextTokens <= 0 {
		c.ContextTokens = 64000
	}
	if c.MaxTurns <= 0 {
		c.MaxTurns = 60
	}
	if c.BashTimeout <= 0 {
		c.BashTimeout = 120
	}
	if c.MCPDirectMax <= 0 {
		c.MCPDirectMax = 12
	}
	return c, nil
}

func (c *Config) env() {
	// One endpoint from the environment becomes the provider "env" and wins.
	base, keyEnv := os.Getenv("STUDIO_CLI_BASE_URL"), "STUDIO_CLI_API_KEY"
	if base == "" && c.Provider == "" && len(c.Providers) == 0 {
		// The names Hermes Studio already uses for Argos.
		if a := os.Getenv("ARGOS_URL"); a != "" {
			base, keyEnv = a, "ARGOS_API_KEY"
			if !strings.HasSuffix(strings.TrimRight(base, "/"), "/v1") {
				base = strings.TrimRight(base, "/") + "/v1"
			}
		}
	}
	if base != "" {
		c.Providers["env"] = Provider{BaseURL: base, KeyEnv: keyEnv}
		c.Provider = "env"
	}
	if m := os.Getenv("STUDIO_CLI_MODEL"); m != "" {
		c.Model = m
	}
	if m := os.Getenv("STUDIO_CLI_VISION_MODEL"); m != "" {
		c.VisionModel = m
	}
	if m := os.Getenv("STUDIO_CLI_MODE"); m != "" {
		c.Mode = m
	}
	if e := os.Getenv("STUDIO_CLI_EFFORT"); e != "" {
		c.Effort = e
	}
	if t := os.Getenv("STUDIO_CLI_THEME"); t != "" {
		c.Theme = t
	}
	if s := os.Getenv("STUDIO_CLI_SEARCH_URL"); s != "" {
		c.SearchURL = s
	}
	if c.ArgosURL == "" {
		if a := os.Getenv("ARGOS_URL"); a != "" {
			c.ArgosURL = strings.TrimSuffix(strings.TrimRight(a, "/"), "/v1")
		}
	}
	if c.Studio.URL == "" {
		c.Studio.URL = envOr("STUDIO_URL", os.Getenv("HERMES_WEB_UI_URL"))
	}
	if m := os.Getenv("STUDIO_CLI_STUDIO_GATEWAY"); m != "" {
		c.Studio.MCP = m
	}
	if m := os.Getenv("STUDIO_CLI_COMPACT"); m != "" {
		c.Compact = m
	}
	if u := os.Getenv("STUDIO_CLI_GUARD_URL"); u != "" {
		c.Guard.URL = u
	}
	if m := os.Getenv("STUDIO_CLI_GUARD_COMMAND_MODEL"); m != "" {
		c.Guard.CommandModel = m
	}
	if c.Homelab == nil || *c.Homelab {
		c.homelab()
	}
	if c.Workshop.URL != "" || c.Homelab == nil || *c.Homelab {
		c.addWorkshopMCP()
	}
}

// homelab adds the house's MCP servers from the env names Hermes Studio uses.
func (c *Config) homelab() {
	add := func(name, urlEnv, keyEnv string) {
		u := os.Getenv(urlEnv)
		if u == "" {
			return
		}
		if _, ok := c.MCP[name]; ok {
			return
		}
		s := MCPServer{URL: strings.TrimRight(u, "/") + "/mcp", From: urlEnv}
		if Getenv(keyEnv) != "" {
			s.Headers = map[string]string{"Authorization": "Bearer ${" + keyEnv + "}"}
		}
		c.MCP[name] = s
	}
	add("radio", "STUDIO_RADIO_URL", "STUDIO_RADIO_KEY")
	if c.ArgosURL != "" && os.Getenv("STUDIO_CLI_ARGOS_MCP") == "on" {
		if _, ok := c.MCP["argos"]; !ok {
			s := MCPServer{URL: c.ArgosURL + "/mcp", From: "ARGOS_URL"}
			if os.Getenv("ARGOS_API_KEY") != "" {
				s.Headers = map[string]string{"Authorization": "Bearer ${ARGOS_API_KEY}"}
			}
			c.MCP["argos"] = s
		}
	}
	// Hermes Studio's own MCP server is a local command that talks to Studio.
	// Off by default: the built-in studio tool covers chats without Node (STUDIO_CLI_STUDIO_MCP=on adds all of Studio's tools).
	if u := os.Getenv("HERMES_WEB_UI_URL"); u != "" && os.Getenv("HERMES_WEB_UI_TOKEN") != "" && os.Getenv("STUDIO_CLI_STUDIO_MCP") == "on" {
		if _, ok := c.MCP["studio"]; !ok {
			if path, err := exec.LookPath("ekko-studio-mcp"); err == nil {
				c.MCP["studio"] = MCPServer{Command: path, From: "HERMES_WEB_UI_URL", Env: map[string]string{
					"HERMES_WEB_UI_URL": u, "HERMES_WEB_UI_TOKEN": "${HERMES_WEB_UI_TOKEN}",
					"HERMES_MCP_TOOLSET": envOr("STUDIO_CLI_STUDIO_TOOLSET", "use"),
				}}
			}
		}
	}
}

func envOr(name, def string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return def
}

// Expand fills ${NAME} from the environment.
func Expand(s string) string {
	return os.Expand(s, Getenv)
}

// Active returns the provider in use, its key and its name.
func (c *Config) Active() (Provider, string, string, error) {
	name := c.Provider
	if name == "" && len(c.Providers) > 0 {
		names := c.ProviderNames()
		name = names[0]
	}
	p, ok := c.Providers[name]
	if !ok || p.BaseURL == "" {
		return Provider{}, "", "", fmt.Errorf("no model server is set. Run `ithaca setup`, or set STUDIO_CLI_BASE_URL (for Argos: http://<argos>:8080/v1) and STUDIO_CLI_MODEL")
	}
	key := ""
	if p.KeyEnv != "" {
		key = Getenv(p.KeyEnv)
	}
	return p, key, name, nil
}

// ProviderNames lists providers in a steady order.
func (c *Config) ProviderNames() []string {
	names := make([]string, 0, len(c.Providers))
	for n := range c.Providers {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}

// ModelName is the model to use: the flag or env, then the provider's own.
func (c *Config) ModelName() string {
	if c.Model != "" {
		return c.Model
	}
	if p, _, _, err := c.Active(); err == nil {
		return p.Model
	}
	return ""
}

// Save writes the file-backed part of the config (never env values).
func (c *Config) Save() error {
	out := *c
	out.Providers = map[string]Provider{}
	for n, p := range c.Providers {
		if n != "env" {
			out.Providers[n] = p
		}
	}
	if out.Provider == "env" {
		out.Provider = ""
	}
	out.MCP = map[string]MCPServer{}
	for n, s := range c.MCP {
		if s.From == "config" {
			out.MCP[n] = s
		}
	}
	raw, err := json.MarshalIndent(out, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(c.Home, 0o700); err != nil {
		return err
	}
	return os.WriteFile(c.Path, append(raw, '\n'), 0o600)
}

// CoordinatorOn reports whether chats on this PC may reach each other. On
// unless the config says false or STUDIO_CLI_COORDINATOR is off.
func (c *Config) CoordinatorOn() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("STUDIO_CLI_COORDINATOR"))) {
	case "0", "off", "false", "no":
		return false
	case "1", "on", "true", "yes":
		return true
	}
	return c.Coordinator == nil || *c.Coordinator
}

// GetMyTools is the built-in tool picker (docs/ithaca.md, "getmytools").
type GetMyTools struct {
	On    bool   `json:"on,omitempty"`
	Model string `json:"model,omitempty"` // the decision model; empty = the chat's model
	Max   int    `json:"max,omitempty"`   // tools per ask, 1-5 (default 3)
	// Mode: "full" (default: a chat model reads the whole toolbox and picks) or
	// "lite" (a ranker model scores every tool and code picks; no chat model).
	Mode string `json:"mode,omitempty"`
	// Ranker for lite: a /v1/rerank endpoint (llama-server --rerank, Argos, OpenRouter) and its model.
	// URL empty = the chat's model server; KeyEnv empty = the chat server's key.
	RankerURL    string  `json:"ranker_url,omitempty"`
	RankerModel  string  `json:"ranker_model,omitempty"`
	RankerKeyEnv string  `json:"ranker_key_env,omitempty"`
	RankerCheck  string  `json:"ranker_check,omitempty"` // a second ranker model that must agree on a single pick
	RankerStand  float64 `json:"ranker_stand,omitempty"` // the best must stand this many spreads above the rest (default 4)
	RankerClose  float64 `json:"ranker_close,omitempty"` // share of the best's lead that counts as close (default 0.6)
	RankerClear  float64 `json:"ranker_clear,omitempty"` // runner-up under this share: the best goes alone (default 0.4)
	RankerMin    float64 `json:"ranker_min,omitempty"`   // optional floor on the raw best score (default off)
	// EmbedModel (lite): a /v1/embeddings model that narrows the toolbox to
	// Shortlist tools by meaning first; tool vectors are kept on disk, so the
	// ranker scores ~12 tools per ask instead of all of them (fast on a CPU).
	EmbedModel string `json:"embed_model,omitempty"`
	EmbedURL   string `json:"embed_url,omitempty"` // empty = the ranker's address
	Shortlist  int    `json:"shortlist,omitempty"` // tools after the embedding step (default 12)
	// Tags are the person's own tags: a tool name glob ("mcp__unraid__container_*",
	// "faith__home_*") -> comma-separated tags. They join the code-made ones
	// (reads/does and topics) for get_tool's tag filter, groups and the ranker.
	Tags map[string]string `json:"tags,omitempty"`
	// NoExamples: true = the example asks (/getmytools examples) are not used.
	NoExamples bool `json:"no_examples,omitempty"`
	// NoMemory: true = it learns nothing across chats.
	NoMemory bool `json:"no_memory,omitempty"`
	// Local: true = set here (/getmytools or /settings). False with a linked
	// Studio = on, model and max follow that Studio's Settings → Tools card.
	Local bool `json:"local,omitempty"`
}

// GetMyToolsOn says if the picker is on: STUDIO_CLI_GETMYTOOLS, else the saved switch.
func (c *Config) GetMyToolsOn() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("STUDIO_CLI_GETMYTOOLS"))) {
	case "0", "off", "false", "no":
		return false
	case "1", "on", "true", "yes":
		return true
	}
	return c.GetMyTools.On
}

// GetMyToolsLite says the picker is a ranker (lite mode) with a ranker model set.
func (c *Config) GetMyToolsLite() bool {
	// Lite needs a ranker or an embedding model (embedding only: no ranker, best with example asks).
	return strings.EqualFold(c.GetMyTools.Mode, "lite") && (strings.TrimSpace(c.GetMyTools.RankerModel) != "" || strings.TrimSpace(c.GetMyTools.EmbedModel) != "")
}

// GetMyToolsMax is tools per ask, 1-5.
func (c *Config) GetMyToolsMax() int {
	n := c.GetMyTools.Max
	if n <= 0 {
		return 3
	}
	return min(n, 5)
}

// Efforts are the thinking levels a model server may take as reasoning_effort.
var Efforts = []string{"minimal", "low", "medium", "high", "xhigh", "max"}

// ValidEffort reports whether e is a level (or empty: send nothing).
func ValidEffort(e string) bool {
	if e == "" {
		return true
	}
	for _, x := range Efforts {
		if x == e {
			return true
		}
	}
	return false
}

// CompactPercent is where the chat gets shortened: compact_at kept within 50 to 95, 80 when unset.
func (c *Config) CompactPercent() int {
	switch {
	case c.CompactAt == 0:
		return 80
	case c.CompactAt < 50:
		return 50
	case c.CompactAt > 95:
		return 95
	}
	return c.CompactAt
}

// SetKey changes one top-level setting in the config file and leaves the rest
// of the file as it is, so nothing that came from the environment is written.
func (c *Config) SetKey(key string, value any) error {
	doc := map[string]json.RawMessage{}
	if raw, err := os.ReadFile(c.Path); err == nil && len(bytes.TrimSpace(raw)) > 0 {
		if err := json.Unmarshal(raw, &doc); err != nil {
			return fmt.Errorf("%s: %v", c.Path, err)
		}
	} else if err != nil && !os.IsNotExist(err) {
		return err
	}
	v, err := json.Marshal(value)
	if err != nil {
		return err
	}
	doc[key] = v
	raw, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(c.Home, 0o700); err != nil {
		return err
	}
	return os.WriteFile(c.Path, append(raw, '\n'), 0o600)
}

// SetPromptOn turns an add-on prompt on or off (prompts_off) and saves it.
func (c *Config) SetPromptOn(name string, on bool) error {
	off := []string{}
	for _, n := range c.PromptsOff {
		if n != name {
			off = append(off, n)
		}
	}
	if !on {
		off = append(off, name)
	}
	c.PromptsOff = off
	return c.SetKey("prompts_off", off)
}

// ProjectMCP reads a project's .mcp.json (Claude Code's format).
func ProjectMCP(dir string) (map[string]MCPServer, string) {
	path := filepath.Join(dir, ".mcp.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, ""
	}
	var f struct {
		Servers map[string]MCPServer `json:"mcpServers"`
	}
	if json.Unmarshal(raw, &f) != nil || len(f.Servers) == 0 {
		return nil, ""
	}
	for n, s := range f.Servers {
		s.From = ".mcp.json"
		f.Servers[n] = s
	}
	return f.Servers, path
}

// MarkdownOn says whether replies are shown styled in a terminal.
func (c *Config) MarkdownOn() bool {
	if v := os.Getenv("STUDIO_CLI_MARKDOWN"); v != "" {
		return v != "off" && v != "0" && v != "false"
	}
	return c.Markdown == nil || *c.Markdown
}

// KeysOn reports whether agents may use the key vault (docs/agent-keys.md).
// On unless the config says false or STUDIO_CLI_KEYS is off.
func (c *Config) KeysOn() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("STUDIO_CLI_KEYS"))) {
	case "off", "false", "0", "no":
		return false
	}
	return c.Keys == nil || *c.Keys
}
