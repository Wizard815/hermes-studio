package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/getmytools"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/tools"
)

// getmytools, built in: when it is on, the MCP servers' tools are not in the
// model's list. The model asks get_tool for what it wants to do; the picker
// (a decision model that sees every tool, one line each) hands one to three,
// which join the list as mcp__<server>__<tool>. use_tool runs a handed tool
// by name (for models that only look at the list once); put_back drops one.
// The basic tools (bash, files, web, todo, task, keys, studio, chats, runs)
// always stay in the list.

type gmtState struct {
	held []string          // handed tools, in the order handed
	why  map[string]string // tool -> the ask it was handed for
	used map[string]bool
}

// GetMyToolsOn says whether the MCP tools sit behind the picker in this chat.
func (a *Agent) GetMyToolsOn() bool { return a.Cfg.GetMyToolsOn() && a.mcpCount() > 0 }

// MCPToolCount is how many tools the MCP servers have.
func (a *Agent) MCPToolCount() int { return a.mcpCount() }

// GetMyToolsHeld is the tools the picker handed this chat.
func (a *Agent) GetMyToolsHeld() []string { return append([]string(nil), a.gmt.held...) }

// SetGetMyTools turns the picker on or off for this chat and saves it (set here: it stops following Studio).
func (a *Agent) SetGetMyTools(on bool) error {
	a.Cfg.GetMyTools.On = on
	a.Cfg.GetMyTools.Local = true
	a.GetMyToolsFrom = ""
	err := a.Cfg.SetKey("getmytools", a.Cfg.GetMyTools)
	a.Rebuild()
	return err
}

// FollowStudioGetMyTools takes on, model and tools per ask from the linked
// Studio's Settings → Tools card, unless they were set on this machine. Not
// saved: the Studio card stays the one place to change them. A Studio that
// doesn't answer leaves this machine's own setting.
func (a *Agent) FollowStudioGetMyTools(ctx context.Context) error {
	if a.Studio == nil || a.Cfg.GetMyTools.Local {
		return nil
	}
	s, err := a.Studio.GetMyTools(ctx, a.Cfg.Studio.Profile)
	if err != nil {
		return err
	}
	g := &a.Cfg.GetMyTools
	g.On, g.Model, g.Max = s.On, s.Model, s.Max
	g.Mode, g.RankerModel, g.RankerURL, g.RankerCheck, g.EmbedModel = s.Mode, s.RankerModel, s.RankerURL, s.RankerCheck, s.EmbedModel
	profile := a.Cfg.Studio.Profile
	if profile == "" {
		profile = "active profile"
	}
	a.GetMyToolsFrom = "Studio (" + profile + ")"
	return nil
}

// FollowStudio drops this machine's own getmytools setting and follows the linked Studio again.
func (a *Agent) FollowStudio(ctx context.Context) error {
	if a.Studio == nil {
		return fmt.Errorf("no Studio is linked (STUDIO_URL and STUDIO_TOKEN)")
	}
	a.Cfg.GetMyTools.Local = false
	if err := a.FollowStudioGetMyTools(ctx); err != nil {
		return err
	}
	err := a.Cfg.SetKey("getmytools", a.Cfg.GetMyTools)
	a.Rebuild()
	return err
}

// GetMyToolsForget wipes what the picker learned.
func (a *Agent) GetMyToolsForget() error { return a.gmtMemory().Forget() }

func (a *Agent) gmtMemory() *getmytools.Memory {
	if a.Cfg.GetMyTools.NoMemory {
		return nil
	}
	return getmytools.OpenMemory(filepath.Join(a.Cfg.Home, "getmytools"))
}

func (a *Agent) gmtReset() { a.gmt = gmtState{} }

// shelf is every MCP tool the picker holds, by the name the model calls it.
func (a *Agent) shelf() ([]getmytools.Tool, map[string]*tools.Tool) {
	names := make([]string, 0, len(a.MCP))
	for n := range a.MCP {
		names = append(names, n)
	}
	sort.Strings(names)
	var all []getmytools.Tool
	byName := map[string]*tools.Tool{}
	for _, server := range names {
		c := a.MCP[server]
		for _, t := range c.Tools {
			tt := a.mcpTool(server, c, t)
			var args []string
			var sch struct {
				Properties map[string]json.RawMessage `json:"properties"`
			}
			_ = json.Unmarshal(t.InputSchema, &sch)
			for k := range sch.Properties {
				args = append(args, k)
			}
			sort.Strings(args)
			all = append(all, getmytools.Tool{Name: tt.Def.Name, Server: server, Orig: t.Name, About: t.Description, Args: args})
			byName[tt.Def.Name] = tt
		}
	}
	a.gmtAttachExamples(all)
	return getmytools.Tag(all, a.gmtTagRules()), byName
}

// gmtTagRules are the person's tags from config and the skills that list
// house tools in allowed-tools (read once per session).
func (a *Agent) gmtTagRules() getmytools.TagRules {
	r := getmytools.TagRules{Tags: map[string][]string{}}
	for glob, tags := range a.Cfg.GetMyTools.Tags {
		for _, t := range strings.Split(tags, ",") {
			if t = strings.TrimSpace(t); t != "" {
				r.Tags[glob] = append(r.Tags[glob], t)
			}
		}
	}
	a.gmtMu.Lock()
	defer a.gmtMu.Unlock()
	if a.gmtSkl == nil {
		a.gmtSkl = map[string][]string{}
		for _, sk := range FindSkills(a.Cfg.Home, a.Env.Cwd()) {
			for _, g := range sk.Tools {
				if strings.HasPrefix(g, "mcp__") {
					a.gmtSkl[sk.Name] = append(a.gmtSkl[sk.Name], g)
				}
			}
		}
	}
	r.Skills = a.gmtSkl
	return r
}

// GetMyToolsShelf is the picker's shelf, tagged, for /getmytools tools.
func (a *Agent) GetMyToolsShelf() []getmytools.Tool {
	all, _ := a.shelf()
	return all
}

func (a *Agent) gmtPicker() *getmytools.Picker {
	about := map[string]string{}
	for n, c := range a.MCP {
		about[n] = c.Instructions
	}
	model := a.Cfg.GetMyTools.Model
	if model == "" {
		model = a.Model
	}
	zero := 0.0
	g := a.Cfg.GetMyTools
	if a.Cfg.GetMyToolsLite() {
		rank := func(model string) func(ctx context.Context, query string, docs []string) ([]float64, error) {
			return func(ctx context.Context, query string, docs []string) ([]float64, error) {
				return a.rerank(ctx, model, query, docs)
			}
		}
		pk := &getmytools.Picker{Mem: a.gmtMemory(), Max: a.Cfg.GetMyToolsMax(), About: about,
			Rules: getmytools.LiteRules{Stand: g.RankerStand, Close: g.RankerClose, Clear: g.RankerClear, Fit: g.RankerMin}}
		if g.RankerModel != "" { // no ranker model: the embedding alone picks
			pk.Rank = rank(g.RankerModel)
		}
		if g.RankerCheck != "" && pk.Rank != nil {
			pk.Check = rank(g.RankerCheck)
		}
		if g.EmbedModel != "" {
			pk.Shortlist = g.Shortlist
			pk.Embed = func(ctx context.Context, texts []string) ([][]float64, error) {
				return a.embed(ctx, g.EmbedModel, texts)
			}
			pk.Vectors = a.gmtVectors(g.EmbedModel)
		}
		return pk
	}
	return &getmytools.Picker{
		Mem: a.gmtMemory(), Max: a.Cfg.GetMyToolsMax(), About: about,
		Ask: func(ctx context.Context, system, user string) (string, error) {
			ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
			defer cancel()
			msg, usage, err := a.Client.Chat(ctx, llm.Request{Model: model, MaxTokens: 1500, Temperature: &zero, Effort: "low",
				Messages: []llm.Message{{Role: "system", Content: system}, {Role: "user", Content: user}}}, llm.Events{})
			a.Total.Prompt += usage.Prompt
			a.Total.Completion += usage.Completion
			a.Total.Cost += usage.Cost
			return msg.Text(), err
		},
	}
}

// heldTools are the handed tools as real tools, for the list.
func (a *Agent) heldTools() []*tools.Tool {
	_, byName := a.shelf()
	var out []*tools.Tool
	held := append([]string(nil), a.gmt.held...)
	sort.Strings(held) // grouped by app, and the same order every time
	for _, n := range held {
		if t := byName[n]; t != nil {
			out = append(out, t)
		}
	}
	return out
}

func (a *Agent) gmtUse(name string) {
	if a.gmt.used == nil {
		a.gmt.used = map[string]bool{}
	}
	if !a.gmt.used[name] {
		a.gmt.used[name] = true
		a.gmtMemory().Learn(a.gmt.why[name], name, true)
	}
}

func (a *Agent) getToolTool() *tools.Tool {
	type in struct {
		Want  string `json:"want"`
		Max   int    `json:"max"`
		App   string `json:"app"`
		Tag   string `json:"tag"`
		Skill string `json:"skill"`
	}
	return &tools.Tool{
		Kind: tools.KindRead,
		Def: llm.ToolDef{Name: "get_tool",
			Description: "Ask for the house tools a job needs (MCP servers' tools are not in your list until handed). Say what you want to do and on what, in plain words: \"turn off the kitchen lights\", \"GPU temperatures on Argos\". You get one to three tools with their arguments; they join your list, and use_tool runs them too. If you know which app it is, or the kind of tool, add app or tag to pick only from those.",
			Schema:      json.RawMessage(`{"type":"object","properties":{"want":{"type":"string","description":"what you want to do, and on what"},"max":{"type":"integer","description":"at most this many tools (default 3)"},"app":{"type":"string","description":"optional: only this app's tools (the MCP server name)"},"tag":{"type":"string","description":"optional: only tools with this tag: reads, does, or a topic like containers, lights, logs"},"skill":{"type":"string","description":"optional: only the tools this skill lists"}},"required":["want"]}`)},
		Summary: func(args json.RawMessage) string {
			var x in
			_ = json.Unmarshal(args, &x)
			return tools.Clip(x.Want, 160)
		},
		Run: func(ctx context.Context, args json.RawMessage) tools.Result {
			var x in
			_ = json.Unmarshal(args, &x)
			if strings.TrimSpace(x.Want) == "" {
				return tools.Errorf("say what you want to do in want")
			}
			all, byName := a.shelf()
			f := getmytools.Filter{App: x.App, Tag: x.Tag, Skill: x.Skill}
			if !f.Empty() {
				narrow := getmytools.Narrow(all, f)
				if len(narrow) == 0 {
					return tools.Result{Text: "No tool matches " + filterText(f) + ". Apps: " + strings.Join(gmtApps(all), ", ") + ". Ask without app, tag or skill to pick from every tool."}
				}
				all = narrow
			}
			p := a.gmtPicker().Choose(ctx, x.Want, all, a.gmt.held, x.Max)
			if len(p.Tools) == 0 {
				msg := "No tool handed: " + p.Note + "."
				if len(p.Near) > 0 {
					msg += " Closest: " + strings.Join(p.Near, ", ") + ". Ask again in other words if one of those is it."
				}
				return tools.Result{Text: msg}
			}
			if a.gmt.why == nil {
				a.gmt.why = map[string]string{}
			}
			var b strings.Builder
			fmt.Fprintf(&b, "Handed (%s", p.By)
			if p.Note != "" {
				fmt.Fprintf(&b, ": %s", p.Note)
			}
			b.WriteString("). Call them by name, or with use_tool {tool, arguments}:\n")
			tagged := map[string]getmytools.Tool{}
			for _, t := range all {
				tagged[t.Name] = t
			}
			for _, n := range p.Tools {
				if !holds(a.gmt.held, n) {
					a.gmt.held = append(a.gmt.held, n)
				}
				a.gmt.why[n] = x.Want
			}
			// Grouped by app, so the model sees which app each tool belongs to.
			var handed []getmytools.Tool
			for _, n := range p.Tools {
				handed = append(handed, tagged[n])
			}
			for _, g := range getmytools.Groups(handed) {
				fmt.Fprintf(&b, "%s:\n", g.App)
				for _, gt := range g.Tools {
					t := byName[gt.Name]
					tags := ""
					if len(gt.Tags) > 0 {
						tags = " [" + strings.Join(gt.Tags, ", ") + "]"
					}
					fmt.Fprintf(&b, "- %s%s: %s\n  arguments: %s\n", gt.Name, tags, tools.Clip(strings.Join(strings.Fields(t.Def.Description), " "), 500), tools.Clip(string(t.Def.Schema), 1500))
				}
			}
			a.buildTools()
			return tools.Result{Text: b.String()}
		},
	}
}

func (a *Agent) useToolTool() *tools.Tool {
	type in struct {
		Tool      string          `json:"tool"`
		Arguments json.RawMessage `json:"arguments"`
	}
	return &tools.Tool{
		Kind: tools.KindMCP,
		Def: llm.ToolDef{Name: "use_tool",
			Description: "Run a tool get_tool handed you, by its name, with its arguments.",
			Schema:      json.RawMessage(`{"type":"object","properties":{"tool":{"type":"string"},"arguments":{"type":"object"}},"required":["tool"]}`)},
		Summary: func(args json.RawMessage) string {
			var x in
			_ = json.Unmarshal(args, &x)
			return x.Tool + " " + tools.Clip(string(x.Arguments), 160)
		},
		Run: func(ctx context.Context, args json.RawMessage) tools.Result {
			var x in
			if err := json.Unmarshal(args, &x); err != nil {
				return tools.Errorf("the arguments aren't valid: %v", err)
			}
			if !holds(a.gmt.held, x.Tool) {
				return tools.Errorf("%q wasn't handed to this chat. Ask get_tool for it first", x.Tool)
			}
			_, byName := a.shelf()
			t := byName[x.Tool]
			if t == nil {
				return tools.Errorf("%q is gone: its server isn't connected now", x.Tool)
			}
			if len(x.Arguments) == 0 {
				x.Arguments = json.RawMessage(`{}`)
			}
			a.gmtUse(x.Tool)
			return t.Run(ctx, x.Arguments)
		},
	}
}

func (a *Agent) putBackTool() *tools.Tool {
	type in struct {
		Tools []string `json:"tools"`
		App   string   `json:"app"`
		Tag   string   `json:"tag"`
	}
	return &tools.Tool{
		Kind: tools.KindRead,
		Def: llm.ToolDef{Name: "put_back",
			Description: "Give back handed tools you are done with, so your list stays short: name them, or give app (or tag) to put back every held tool of that app.",
			Schema:      json.RawMessage(`{"type":"object","properties":{"tools":{"type":"array","items":{"type":"string"}},"app":{"type":"string","description":"put back every held tool of this app"},"tag":{"type":"string","description":"put back every held tool with this tag"}}}`)},
		Summary: func(args json.RawMessage) string {
			var x in
			_ = json.Unmarshal(args, &x)
			s := strings.Join(x.Tools, ", ")
			if x.App != "" {
				s = strings.TrimSpace(s + " app " + x.App)
			}
			if x.Tag != "" {
				s = strings.TrimSpace(s + " tag " + x.Tag)
			}
			return s
		},
		Run: func(ctx context.Context, args json.RawMessage) tools.Result {
			var x in
			_ = json.Unmarshal(args, &x)
			if x.App != "" || x.Tag != "" {
				all, _ := a.shelf()
				for _, t := range getmytools.Narrow(all, getmytools.Filter{App: x.App, Tag: x.Tag}) {
					if holds(a.gmt.held, t.Name) && !holds(x.Tools, t.Name) {
						x.Tools = append(x.Tools, t.Name)
					}
				}
			}
			var kept, back []string
			for _, n := range a.gmt.held {
				if holds(x.Tools, n) {
					back = append(back, n)
					if !a.gmt.used[n] {
						a.gmtMemory().Learn(a.gmt.why[n], n, false)
					}
				} else {
					kept = append(kept, n)
				}
			}
			a.gmt.held = kept
			a.buildTools()
			if len(back) == 0 {
				return tools.Result{Text: "None of those were held."}
			}
			return tools.Result{Text: "Put back: " + strings.Join(back, ", ") + "."}
		},
	}
}

func filterText(f getmytools.Filter) string {
	var p []string
	if f.App != "" {
		p = append(p, "app "+f.App)
	}
	if f.Tag != "" {
		p = append(p, "tag "+f.Tag)
	}
	if f.Skill != "" {
		p = append(p, "skill "+f.Skill)
	}
	return strings.Join(p, " and ")
}

func gmtApps(all []getmytools.Tool) []string {
	var out []string
	for _, g := range getmytools.Groups(all) {
		out = append(out, g.App)
	}
	return out
}

func holds(xs []string, x string) bool {
	for _, y := range xs {
		if y == x {
			return true
		}
	}
	return false
}

// gmtVectors is the kept tool vectors for one embedding model (memory + ~/.studio-cli/getmytools/vectors-<model>.json).
func (a *Agent) gmtVectors(model string) *getmytools.Vectors {
	a.gmtMu.Lock()
	defer a.gmtMu.Unlock()
	if a.gmtVecs == nil {
		a.gmtVecs = map[string]*getmytools.Vectors{}
	}
	if v := a.gmtVecs[model]; v != nil {
		return v
	}
	safe := strings.Map(func(r rune) rune {
		if r == '-' || r == '.' || r == '_' || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			return r
		}
		return '_'
	}, model)
	v := &getmytools.Vectors{File: filepath.Join(a.Cfg.Home, "getmytools", "vectors-"+safe+".json")}
	a.gmtVecs[model] = v
	return v
}

// embed asks a /v1/embeddings endpoint (llama-server --embedding, Argos) for one vector per text.
func (a *Agent) embed(ctx context.Context, model string, texts []string) ([][]float64, error) {
	g := a.Cfg.GetMyTools
	base := strings.TrimRight(g.EmbedURL, "/")
	if base == "" {
		base = strings.TrimRight(g.RankerURL, "/")
	}
	if base == "" {
		base = strings.TrimRight(a.Client.BaseURL, "/")
	}
	if !strings.HasSuffix(base, "/v1") {
		base += "/v1"
	}
	key := a.Client.Key
	if g.RankerKeyEnv != "" {
		key = config.Getenv(g.RankerKeyEnv)
	}
	body, _ := json.Marshal(map[string]any{"model": model, "input": texts})
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/embeddings", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Argos-Priority", "low")
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 64<<20))
	if res.StatusCode/100 != 2 {
		return nil, fmt.Errorf("embedding model %s: %d %s", model, res.StatusCode, tools.Clip(string(raw), 200))
	}
	var out struct {
		Data []struct {
			Index     int       `json:"index"`
			Embedding []float64 `json:"embedding"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	vs := make([][]float64, len(texts))
	for _, d := range out.Data {
		if d.Index >= 0 && d.Index < len(vs) {
			vs[d.Index] = d.Embedding
		}
	}
	for _, v := range vs {
		if len(v) == 0 {
			return nil, fmt.Errorf("embedding model %s left a text without a vector", model)
		}
	}
	return vs, nil
}

// rerank asks a /v1/rerank endpoint (llama-server --rerank, Argos, OpenRouter) for one score per doc.
func (a *Agent) rerank(ctx context.Context, model, query string, docs []string) ([]float64, error) {
	base := strings.TrimRight(a.Cfg.GetMyTools.RankerURL, "/")
	if base == "" {
		base = strings.TrimRight(a.Client.BaseURL, "/")
	}
	if !strings.HasSuffix(base, "/v1") {
		base += "/v1"
	}
	key := a.Client.Key
	if a.Cfg.GetMyTools.RankerKeyEnv != "" {
		key = config.Getenv(a.Cfg.GetMyTools.RankerKeyEnv)
	}
	body, _ := json.Marshal(map[string]any{"model": model, "query": tools.Clip(query, 2000), "documents": docs})
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/rerank", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Argos-Priority", "low")
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if res.StatusCode/100 != 2 {
		return nil, fmt.Errorf("ranker %s: %d %s", model, res.StatusCode, tools.Clip(string(raw), 200))
	}
	var out struct {
		Results []struct {
			Index int      `json:"index"`
			Score *float64 `json:"relevance_score"`
			Alt   *float64 `json:"score"`
		} `json:"results"`
		Usage struct {
			Cost float64 `json:"cost"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("ranker %s: the answer is not JSON", model)
	}
	a.Total.Cost += out.Usage.Cost
	scores := make([]float64, len(docs))
	seen := 0
	for _, r := range out.Results {
		v := r.Score
		if v == nil {
			v = r.Alt
		}
		if v == nil || r.Index < 0 || r.Index >= len(docs) {
			continue
		}
		scores[r.Index] = *v
		seen++
	}
	if seen != len(docs) {
		return nil, fmt.Errorf("ranker %s scored %d of %d tools", model, seen, len(docs))
	}
	return scores, nil
}
