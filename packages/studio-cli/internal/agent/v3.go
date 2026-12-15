package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/compactor"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/hooks"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/loopcut"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/mcp"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/meter"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/studio"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/tools"
)

// errLoop is why a reply's stream was cut: it was repeating itself.
var errLoop = errors.New("the reply was repeating itself")

// meterLevels sit under the 80 % point where the chat is shortened, so the
// last warning is seen before it happens.
var meterLevels = [3]int{50, 65, 75}

func (a *Agent) loopCut() bool { return a.Cfg.LoopCut == nil || *a.Cfg.LoopCut }

func (a *Agent) fastCompact() bool { return a.Cfg.Compact != "model" }

// archivePath is where turns folded out of the chat are kept for recall.
func (a *Agent) archivePath() string {
	if a.sub || a.Store.Dir == "" {
		return ""
	}
	return filepath.Join(a.Store.Dir, filepath.Base(a.Meta.ID)+".archive.jsonl")
}

// hookBase is what every hook is told.
func (a *Agent) hookBase() hooks.Base {
	return hooks.Base{Cwd: a.Env.Cwd(), SessionID: a.Meta.ID, Model: a.Model, Mode: a.Policy.Mode()}
}

// runHooks runs a stage and shows the hooks' notes. No hooks: no cost.
func (a *Agent) runHooks(ctx context.Context, stage string, payload any) hooks.Outcome {
	if a.sub || a.HookRunner == nil || !a.HookRunner.Has(stage) {
		return hooks.Outcome{}
	}
	out := a.HookRunner.Run(ctx, stage, payload)
	for _, n := range out.Notes {
		a.note("%s", n)
	}
	return out
}

// stats is the meter's view of the chat.
func (a *Agent) stats(turn int) meter.Stats {
	return meter.Stats{ContextUsed: a.ContextUsed(), ContextMax: a.Cfg.ContextTokens, PromptTokens: a.Total.Prompt,
		CompletionTokens: a.Total.Completion, CachedTokens: a.Cached, Cost: a.Total.Cost, Elapsed: time.Since(a.started),
		Turns: turn, MaxTurns: a.Cfg.MaxTurns}
}

// Meter is the full meter, for /context.
func (a *Agent) Meter() string {
	s := meter.Full(a.stats(a.Turns))
	if v := Speed(a.GenTokens, a.GenTime); v != "" {
		s += "\nspeed    " + v
	}
	return s + fmt.Sprintf("\nshorten  at %d%% full", a.Cfg.CompactPercent())
}

// EffortNow is the thinking level sent with a request: this chat's, else the config's.
func (a *Agent) EffortNow() string {
	if a.Effort != "" {
		if a.Effort == "off" {
			return ""
		}
		return a.Effort
	}
	return a.Cfg.Effort
}

// Speed writes tokens over time as "42 tok/s", or "" when there is too little to say.
func Speed(tokens int, d time.Duration) string {
	if tokens < 5 || d < 200*time.Millisecond {
		return ""
	}
	v := float64(tokens) / d.Seconds()
	if v < 10 {
		return fmt.Sprintf("%.1f tok/s", v)
	}
	return fmt.Sprintf("%.0f tok/s", v)
}

// compactFast folds a.Messages[1:cut] into a digest built by code. The
// folded turns go to the archive first, so recall can still read them.
func (a *Agent) compactFast(cut int) {
	prev, from := "", 1
	if len(a.Messages) > 1 && strings.HasPrefix(a.Messages[1].Content, compactor.Header) {
		prev, from = a.Messages[1].Content, 2
	}
	if cut <= from {
		return
	}
	older := a.Messages[from:cut]
	base := 0
	if p := a.archivePath(); p != "" {
		base, _ = compactor.CountArchive(p)
		if err := compactor.AppendArchive(p, older); err != nil {
			a.note("couldn't keep the old turns for recall: %v", err)
		}
	}
	digest := compactor.Compile(older, prev, compactor.Options{ArchiveBase: base})
	tail := append([]llm.Message{}, a.Messages[cut:]...)
	a.Messages = append([]llm.Message{a.Messages[0], {Role: "user", Content: digest}}, tail...)
}

// recallTool reads turns that were folded out of the chat.
func (a *Agent) recallTool() *tools.Tool {
	type in struct {
		Query  string `json:"query"`
		Page   int    `json:"page"`
		Expand []int  `json:"expand"`
	}
	return &tools.Tool{
		Kind: tools.KindSelf,
		Def: llm.ToolDef{Name: "recall",
			Description: "Search the exact text of earlier turns of this chat that were folded into the automatic digest. query: words (any may match, best first) or /regex/; empty lists the latest 20 entries. page: next 5 hits. expand: entry numbers (#N) to read in full.",
			Schema:      json.RawMessage(`{"type":"object","properties":{"query":{"type":"string"},"page":{"type":"integer","minimum":1},"expand":{"type":"array","items":{"type":"integer"}}}}`)},
		Summary: func(args json.RawMessage) string {
			var x in
			_ = json.Unmarshal(args, &x)
			return x.Query
		},
		Run: func(ctx context.Context, args json.RawMessage) tools.Result {
			var x in
			if err := json.Unmarshal(args, &x); err != nil {
				return tools.Errorf("the arguments aren't valid: %v", err)
			}
			es, err := compactor.LoadArchive(a.archivePath())
			if err != nil {
				return tools.Errorf("couldn't read the old turns: %v", err)
			}
			if len(es) == 0 {
				return tools.Result{Text: "Nothing has been folded out of this chat yet: everything is still above."}
			}
			if len(x.Expand) > 0 {
				return tools.Result{Text: compactor.Expand(es, x.Expand, 20000)}
			}
			return tools.Result{Text: compactor.Recall(es, x.Query, compactor.RecallOptions{Page: x.Page})}
		},
	}
}

// forgetTool lets the model drop old tool results it no longer needs.
func (a *Agent) forgetTool() *tools.Tool {
	type in struct {
		Action string   `json:"action"`
		IDs    []string `json:"ids"`
	}
	return &tools.Tool{
		Kind: tools.KindSelf,
		Def: llm.ToolDef{Name: "forget",
			Description: "Free room in your context by dropping old tool results you no longer need. action=list shows the biggest old results. action=drop with ids replaces each with a one-line stub. The newest messages are never dropped. Each drop makes the server re-read the chat after that point, so drop several at once, rarely, and only when the meter says the context is over half full.",
			Schema:      json.RawMessage(`{"type":"object","properties":{"action":{"type":"string","enum":["list","drop"]},"ids":{"type":"array","items":{"type":"string"},"description":"tool result ids from list"}},"required":["action"]}`)},
		Summary: func(args json.RawMessage) string {
			var x in
			_ = json.Unmarshal(args, &x)
			return strings.TrimSpace(x.Action + " " + strings.Join(x.IDs, " "))
		},
		Run: func(ctx context.Context, args json.RawMessage) tools.Result {
			var x in
			if err := json.Unmarshal(args, &x); err != nil {
				return tools.Errorf("the arguments aren't valid: %v", err)
			}
			if x.Action != "drop" {
				if list := meter.Candidates(a.Messages, 8, 1500); list != "" {
					return tools.Result{Text: list}
				}
				return tools.Result{Text: "No old tool result is big enough to be worth dropping."}
			}
			// Keep the full text for recall before it is replaced by a stub.
			if p := a.archivePath(); p != "" {
				want := map[string]bool{}
				for _, id := range x.IDs {
					want[id] = true
				}
				var keep []llm.Message
				for _, m := range a.Messages[:max(0, len(a.Messages)-8)] {
					if m.Role == "tool" && want[m.ToolCallID] {
						keep = append(keep, m)
					}
				}
				if err := compactor.AppendArchive(p, keep); err != nil {
					return tools.Errorf("couldn't keep the old results for recall, so nothing was dropped: %v", err)
				}
			}
			msgs, freed := meter.Prune(a.Messages, x.IDs, 8)
			if freed == 0 {
				return tools.Result{Text: "Nothing dropped: those ids are recent, unknown or already dropped. Run forget with action list."}
			}
			a.Messages, a.last = msgs, 0
			return tools.Result{Text: "Freed " + itoa(freed) + " characters. recall can still read the dropped results."}
		},
	}
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}

// loopWatch feeds a reply's two streams to the repeat detectors and cuts
// the stream when one of them finds a loop.
type loopWatch struct {
	text, think   *loopcut.Detector
	answer        strings.Builder
	verdict       loopcut.Verdict
	thinking, hit bool
	cancel        context.CancelCauseFunc
}

func newLoopWatch(cancel context.CancelCauseFunc) *loopWatch {
	return &loopWatch{text: loopcut.New(loopcut.Options{}), think: loopcut.New(loopcut.Options{Thinking: true}), cancel: cancel}
}

func (w *loopWatch) feed(s string, thinking bool) {
	if w.hit {
		return
	}
	d := w.text
	if thinking {
		d = w.think
	} else {
		w.answer.WriteString(s)
	}
	if v := d.Feed(s); v.Loop {
		w.hit, w.verdict, w.thinking = true, v, thinking
		w.cancel(errLoop)
	}
}

// kept is the part of the answer worth keeping after a cut.
func (w *loopWatch) kept() string {
	text := w.answer.String()
	if w.thinking {
		return strings.TrimSpace(text)
	}
	if n := w.verdict.KeepLen; n >= 0 && n <= len(text) {
		text = text[:n]
	}
	return strings.TrimSpace(text)
}

// MCPSources splits the MCP servers into the ones to try first and the
// backups, under the order the user picked (studio.mcp): this machine's own
// servers and the ones Studio offers through its gateway. The error says why
// Studio's list is missing; the own servers are still returned.
func MCPSources(ctx context.Context, cfg *config.Config) (first, backup map[string]config.MCPServer, err error) {
	own := cfg.MCP
	mode := strings.ToLower(strings.TrimSpace(cfg.Studio.MCP))
	if mode == "" || mode == "off" {
		return own, nil, nil
	}
	if cfg.Studio.URL == "" || cfg.Studio.Token() == "" {
		return own, nil, errors.New("studio.mcp is set but Studio's address or token is not (STUDIO_URL, STUDIO_TOKEN)")
	}
	link := studio.New(cfg.Studio.URL, cfg.Studio.Token())
	fromStudio := map[string]config.MCPServer{}
	lctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	list, err := link.MCPServers(lctx)
	cancel()
	for _, s := range list {
		url, headers := link.MCPSpec(s.Name)
		fromStudio[s.Name] = config.MCPServer{URL: url, Headers: headers, From: "Studio", Raw: true}
	}
	switch mode {
	case "only":
		return fromStudio, nil, err
	case "first":
		return fromStudio, own, err
	default: // "backup", "on", "both"
		return own, fromStudio, err
	}
}

// connectWithBackup connects the first set, then uses the backup set for
// every name that is missing or did not answer.
func (a *Agent) connectWithBackup(ctx context.Context, first, backup map[string]config.MCPServer) {
	a.ConnectMCP(ctx, first)
	if len(backup) == 0 {
		return
	}
	names := make([]string, 0, len(backup))
	for n := range backup {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, name := range names {
		s := backup[name]
		if s.Disabled || a.MCP[name] != nil {
			continue
		}
		c, err := mcp.Connect(ctx, SpecOf(name, s))
		if err != nil {
			a.note("MCP %s (backup, from %s) is off too: %v", name, sourceName(s), err)
			a.wantMCP(name)
			continue
		}
		if _, tried := first[name]; tried {
			a.note("MCP %s: using the backup from %s.", name, sourceName(s))
		}
		a.MCP[name] = c
		a.MCPFrom[name] = sourceName(s)
	}
}

func sourceName(s config.MCPServer) string {
	if s.From == "Studio" {
		return "Studio"
	}
	return "this machine"
}

func (a *Agent) wantMCP(name string) {
	if a.mcpWanted == nil {
		a.mcpWanted = map[string]bool{}
	}
	a.mcpWanted[name] = true
}

// mcpDown lists the MCP servers that were set up but did not answer when the
// chat started (and that no backup replaced).
func (a *Agent) mcpDown() []string {
	var down []string
	for name := range a.mcpWanted {
		if a.MCP[name] == nil {
			down = append(down, name)
		}
	}
	sort.Strings(down)
	return down
}

// lastWords asks the model, without tools, to say where it got to when the
// turn limit ends a run. It returns "" when that fails.
func (a *Agent) lastWords(ctx context.Context) string {
	if ctx.Err() != nil || a.sub {
		return ""
	}
	ask := llm.Message{Role: "user", Content: "[The turn limit is reached. Do not call any tool. In a few lines: what you did, what you found (with the numbers or file names), and what is still to do.]"}
	msgs := append(append([]llm.Message{}, a.Messages...), ask)
	cctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	msg, usage, err := a.Client.Chat(cctx, llm.Request{Model: a.Model, Messages: msgs, MaxTokens: 600, Effort: a.EffortNow()}, llm.Events{Text: a.Hooks.Text})
	a.Total.Prompt += usage.Prompt
	a.Total.Completion += usage.Completion
	a.Total.Cost += usage.Cost
	if a.Hooks.TextDone != nil {
		a.Hooks.TextDone()
	}
	if err != nil || strings.TrimSpace(msg.Content) == "" {
		return ""
	}
	a.Messages = append(a.Messages, ask, llm.Message{Role: "assistant", Content: msg.Content})
	a.save()
	return msg.Content
}
