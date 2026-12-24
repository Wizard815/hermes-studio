package agent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/getmytools"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
)

// Example asks (Tool2Vec): a model writes a few asks per house tool once,
// from the tool's own description; the embedding step then matches an ask
// against asks, not against descriptions. On the house test this took the
// embedding's top pick from 62-68% to 76-83% right, and an embedding-only
// picker to about 88%. They are kept in <home>/getmytools/examples.json,
// keyed by tool name with a hash of what the model read, so a changed tool
// is written again and the rest are not.

type gmtExample struct {
	Hash string   `json:"hash"`
	Asks []string `json:"asks"`
}

func (a *Agent) gmtExamplesFile() string {
	return filepath.Join(a.Cfg.Home, "getmytools", "examples.json")
}

func exampleHash(t getmytools.Tool) string {
	h := sha256.Sum256([]byte(t.Name + "\x00" + t.About + "\x00" + strings.Join(t.Args, ",")))
	return hex.EncodeToString(h[:8])
}

func (a *Agent) gmtReadExamples() map[string]gmtExample {
	m := map[string]gmtExample{}
	if b, err := os.ReadFile(a.gmtExamplesFile()); err == nil {
		_ = json.Unmarshal(b, &m)
	}
	return m
}

// gmtAttachExamples puts the kept example asks on the shelf's tools (only
// those written for the tool as it is now).
func (a *Agent) gmtAttachExamples(all []getmytools.Tool) {
	if a.Cfg.GetMyTools.NoExamples {
		return
	}
	m := a.gmtReadExamples()
	for i := range all {
		if e, ok := m[all[i].Name]; ok && e.Hash == exampleHash(all[i]) {
			all[i].Examples = e.Asks
		}
	}
}

// GetMyToolsExamples writes example asks for the tools that have none (or
// whose description changed), with the picker model (else the chat's), a
// server's tools at a time. It returns how many tools got examples.
func (a *Agent) GetMyToolsExamples(ctx context.Context, progress func(done, total int)) (int, error) {
	all, _ := a.shelf()
	m := a.gmtReadExamples()
	byServer := map[string][]getmytools.Tool{}
	todo := 0
	for _, t := range all {
		if e, ok := m[t.Name]; ok && e.Hash == exampleHash(t) {
			continue
		}
		byServer[t.Server] = append(byServer[t.Server], t)
		todo++
	}
	if todo == 0 {
		return 0, nil
	}
	model := a.Cfg.GetMyTools.Model
	if model == "" {
		model = a.Model
	}
	servers := make([]string, 0, len(byServer))
	for s := range byServer {
		servers = append(servers, s)
	}
	sort.Strings(servers)
	done := 0
	var lastErr error
	for _, s := range servers {
		list := byServer[s]
		for i := 0; i < len(list); i += 12 {
			part := list[i:min(i+12, len(list))]
			got, err := a.writeExamples(ctx, model, s, part)
			if err != nil {
				lastErr = err
				continue
			}
			for _, t := range part {
				if asks := got[t.Orig]; len(asks) > 0 {
					m[t.Name] = gmtExample{Hash: exampleHash(t), Asks: clipAsks(asks)}
					done++
				}
			}
			if err := a.saveExamples(m); err != nil {
				return done, err
			}
			if progress != nil {
				progress(done, todo)
			}
		}
	}
	if done == 0 && lastErr != nil {
		return 0, lastErr
	}
	return done, nil
}

func clipAsks(asks []string) []string {
	var out []string
	for _, q := range asks {
		q = strings.Join(strings.Fields(q), " ")
		if q != "" && len(q) <= 300 {
			out = append(out, q)
		}
		if len(out) == 8 {
			break
		}
	}
	return out
}

func (a *Agent) saveExamples(m map[string]gmtExample) error {
	b, err := json.MarshalIndent(m, "", " ")
	if err != nil {
		return err
	}
	f := a.gmtExamplesFile()
	if err := os.MkdirAll(filepath.Dir(f), 0o700); err != nil {
		return err
	}
	tmp := f + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, f)
}

func (a *Agent) writeExamples(ctx context.Context, model, server string, part []getmytools.Tool) (map[string][]string, error) {
	about := ""
	if c := a.MCP[server]; c != nil {
		about = strings.Join(strings.Fields(c.Instructions), " ")
		if len(about) > 400 {
			about = about[:400]
		}
	}
	var b strings.Builder
	fmt.Fprintf(&b, "App: %s. %s\nTools:\n", server, about)
	for _, t := range part {
		d := strings.Join(strings.Fields(t.About), " ")
		if len(d) > 300 {
			d = d[:300]
		}
		fmt.Fprintf(&b, "- %s: %s\n", t.Orig, d)
	}
	b.WriteString("\nFor EACH tool, write 6 different short requests a person might type or say to an AI assistant that this exact tool is the right one for. Mix casual and plain wording, name real-sounding things (names, rooms, dates), vary the verbs, and don't just repeat the tool name. Answer with JSON only: {\"tool_name\": [\"request\", ...], ...}")
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	t := 0.7
	msg, usage, err := a.Client.Chat(ctx, llm.Request{Model: model, MaxTokens: 4000, Temperature: &t, Effort: "low",
		Messages: []llm.Message{{Role: "user", Content: b.String()}}}, llm.Events{})
	a.Total.Prompt += usage.Prompt
	a.Total.Completion += usage.Completion
	a.Total.Cost += usage.Cost
	if err != nil {
		return nil, err
	}
	text := msg.Text()
	i, j := strings.Index(text, "{"), strings.LastIndex(text, "}")
	if i < 0 || j <= i {
		return nil, fmt.Errorf("the model's answer had no JSON")
	}
	var out map[string][]string
	if err := json.Unmarshal([]byte(text[i:j+1]), &out); err != nil {
		return nil, fmt.Errorf("the model's answer wasn't JSON: %v", err)
	}
	return out, nil
}
