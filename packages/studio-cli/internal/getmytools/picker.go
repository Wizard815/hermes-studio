// Package getmytools is the tool picker built into Studio-cli, after
// Wizard815/getmytools: when it is on, the model holds only the basic
// tools and asks get_tool for the rest. The picker sees every MCP tool
// (one line each), lets a decision model choose the one to three an ask
// needs, and hands only those over. Code checks the choice: only names
// from the toolbox, at most Max. A failed or empty model answer falls
// back to words (BM25) and what memory learned.
package getmytools

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
)

// Tool is one tool on the shelf.
type Tool struct {
	Name   string // what the model calls it: mcp__<server>__<tool>
	Server string
	Orig   string // the tool's own name on its server
	About  string // its description
	Args   []string
	Tags   []string // kind (reads/does), topics, the person's tags (Tag fills them in)
	Skills []string // skills whose allowed-tools name it
	// Examples are asks this tool is the answer to, written once by a model
	// from its description (Examples). With them the embedding step matches
	// an ask against asks (Tool2Vec), not against the description.
	Examples []string
}

// Pick is the answer to one ask.
type Pick struct {
	Tools []string `json:"tools"`
	By    string   `json:"by"` // model, memory, words, none
	Note  string   `json:"note,omitempty"`
	Near  []string `json:"near,omitempty"`
}

// Picker chooses tools.
type Picker struct {
	// Ask sends one system and user message to the decision model; nil = words and memory only.
	Ask func(ctx context.Context, system, user string) (string, error)
	Mem *Memory
	Max int // tools per ask, default 3
	// Full: with at most this many tools the decision model sees all of them (default 400);
	// with more it sees the best 40 by words.
	Full int
	// About is a line per server (what it covers), from its MCP instructions.
	About map[string]string
	// Rank, when set, is Lite mode: a ranker model scores every tool against
	// the ask (higher = closer) and code picks from the scores; Ask is not used.
	Rank func(ctx context.Context, query string, docs []string) ([]float64, error)
	// Check, when set, is a second ranker: a single pick stands only when it picks the same tool.
	Check func(ctx context.Context, query string, docs []string) ([]float64, error)
	Rules LiteRules
	// Embed, when set with Rank, is the fast first step: an embedding model
	// (/v1/embeddings) narrows the toolbox to Shortlist tools by meaning, and
	// only those go to the ranker. Tool vectors are kept, so an ask costs one
	// short embedding plus Shortlist ranker scores: a ranker on a CPU can keep up.
	Embed     func(ctx context.Context, texts []string) ([][]float64, error)
	Shortlist int // tools the ranker sees after the embedding step (default 12)
	RefTools  int // yardstick tools ranked with a shortlist, spread over the rest of the toolbox (default 12; -1 = none)
	// Vectors keeps the tool vectors (share one per embedding model across
	// pickers; with a File they last between runs). nil = kept in this picker only.
	Vectors *Vectors
}

func (p *Picker) max(n int) int {
	m := p.Max
	if m <= 0 {
		m = 3
	}
	if n > 0 && n < m {
		return n
	}
	return m
}

type scored struct {
	name       string
	score, mem float64
}

func doc(t Tool) string {
	return t.Server + " " + t.Orig + " " + t.Orig + " " + t.About + " " + strings.Join(t.Args, " ")
}

// rank scores tools by words and memory, best first; tools that match nothing are left out.
func (p *Picker) rank(want string, all []Tool) []scored {
	words := Unique(Words(want))
	if len(all) == 0 {
		return nil
	}
	docs := make([][]string, len(all))
	df := map[string]int{}
	var total float64
	for i, t := range all {
		docs[i] = Words(doc(t))
		total += float64(len(docs[i]))
		seen := map[string]bool{}
		for _, w := range docs[i] {
			if !seen[w] {
				seen[w] = true
				df[w]++
			}
		}
	}
	avg := math.Max(total/float64(len(all)), 1)
	n := float64(len(all))
	const k1, b = 1.2, 0.75
	hint := p.Mem.hint(words)
	var out []scored
	for i, t := range all {
		tf := map[string]int{}
		for _, w := range docs[i] {
			tf[w]++
		}
		var text float64
		for _, w := range words {
			f := float64(tf[w])
			if f == 0 {
				continue
			}
			idf := math.Log(1 + (n-float64(df[w])+0.5)/(float64(df[w])+0.5))
			text += idf * f * (k1 + 1) / (f + k1*(1-b+b*float64(len(docs[i]))/avg))
		}
		mem := 2 * math.Log1p(math.Max(hint[t.Name], 0))
		if text == 0 && mem == 0 {
			continue
		}
		out = append(out, scored{name: t.Name, score: text + mem, mem: mem})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].score != out[j].score {
			return out[i].score > out[j].score
		}
		return out[i].name < out[j].name
	})
	return out
}

const rules = `You are the tool helper for a working AI. It holds only a few basic tools and asks you for the one it needs, like someone under a car asking a kid for the right socket wrench. You hold the toolbox below, sorted by the app (MCP server) each tool belongs to.
How to pick:
1. Find the app first: which machine, place or service is the ask about? The same kind of tool can be in two apps; take the one for the place asked about.
2. Then the tool: match the ask's action (show, check, list, find = a reading tool; start, stop, set, add, send = a doing tool).
3. Give the fewest tools, at most %d. One is best. Give two when two could both be the one meant.
4. Always include the tool that does what was asked. If it needs a name or id found first, give the finding tool too, never the finding tool alone. The working AI fills in the arguments, so a missing id is never a reason to pick none.
Think about what the ask means, not only its words.
Pick only exact names from the toolbox. If no tool can do the job, pick none.
Answer with JSON only: {"tools": ["name"], "note": "a few words on why"}
`

// Choose picks tools for an ask. held are the tools the chat holds now.
func (p *Picker) Choose(ctx context.Context, want string, all []Tool, held []string, n int) Pick {
	max := p.max(n)
	ranked := p.rank(want, all)
	why := ""
	if p.Rank != nil && len(all) > 0 {
		return p.chooseLite(ctx, want, all, ranked, max)
	} else if p.Ask == nil && p.Embed != nil && len(all) > 0 {
		if pick, ok := p.chooseEmbed(ctx, want, all, ranked, max); ok {
			return pick
		}
		why = "the embedding model failed, so words picked"
	} else if p.Ask != nil && len(all) > 0 {
		list := all
		full := p.Full
		if full <= 0 {
			full = 400
		}
		if len(all) > full {
			byName := map[string]Tool{}
			for _, t := range all {
				byName[t.Name] = t
			}
			list = nil
			for i := 0; i < len(ranked) && i < 40; i++ {
				list = append(list, byName[ranked[i].name])
			}
		}
		if len(list) > 0 {
			got, note, err := p.askModel(ctx, want, list, ranked, held, max)
			if err != nil {
				why = "the picker model failed (" + firstLine(err.Error(), 120) + "), so words picked"
			}
			if err == nil {
				if len(got) == 0 {
					return Pick{By: "model", Note: or(note, "none of the tools fits"), Near: top(ranked, 5)}
				}
				return Pick{Tools: got, By: "model", Note: note}
			}
		}
	}
	if len(ranked) == 0 {
		return Pick{By: "none", Note: "nothing in the toolbox matches that ask"}
	}
	var got []string
	by := "words"
	if ranked[0].mem > 0 {
		by = "memory"
	}
	for _, s := range ranked {
		if len(got) < max && s.score >= 0.6*ranked[0].score {
			got = append(got, s.name)
		}
	}
	return Pick{Tools: got, By: by, Note: why}
}

func (p *Picker) askModel(ctx context.Context, want string, list []Tool, ranked []scored, held []string, max int) ([]string, string, error) {
	sorted := append([]Tool(nil), list...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Name < sorted[j].Name })
	var sys strings.Builder
	fmt.Fprintf(&sys, rules, max)
	ok := map[string]string{}
	server := ""
	for _, t := range sorted {
		if t.Server != server {
			server = t.Server
			fmt.Fprintf(&sys, "\n## %s", server)
			if a := firstLine(p.About[server], 200); a != "" {
				fmt.Fprintf(&sys, ": %s", a)
			}
			sys.WriteString("\n")
		}
		ok[strings.ToLower(t.Name)] = t.Name
		fmt.Fprintf(&sys, "- %s: %s", t.Name, firstLine(t.About, 160))
		if len(t.Args) > 0 {
			fmt.Fprintf(&sys, " (takes %s)", strings.Join(t.Args, ", "))
		}
		sys.WriteString("\n")
	}
	var u strings.Builder
	fmt.Fprintf(&u, "Ask: %s\n", strings.TrimSpace(want))
	if len(held) > 0 {
		fmt.Fprintf(&u, "It already holds: %s\n", strings.Join(held, ", "))
	}
	var learned []string
	for _, s := range ranked {
		if s.mem > 0 && len(learned) < 3 {
			learned = append(learned, s.name)
		}
	}
	if len(learned) > 0 {
		fmt.Fprintf(&u, "Used before for asks like this: %s\n", strings.Join(learned, ", "))
	}
	text, err := p.Ask(ctx, sys.String(), u.String())
	if err != nil {
		return nil, "", err
	}
	picked, note, perr := parseChoice(text)
	if perr != nil {
		picked = namesIn(text, sorted)
		if len(picked) == 0 {
			if strings.TrimSpace(thinkRE.ReplaceAllString(text, "")) == "" {
				return nil, "", fmt.Errorf("empty answer")
			}
			return nil, firstLine(text, 200), nil
		}
	}
	// The wall: only names from the list, no repeats, at most max.
	var got []string
	for _, n := range picked {
		real, found := ok[strings.ToLower(strings.TrimSpace(n))]
		if !found {
			real, found = repair(n, sorted)
		}
		if !found || contains(got, real) {
			continue
		}
		got = append(got, real)
		if len(got) == max {
			break
		}
	}
	if len(got) == 0 && len(picked) > 0 {
		return nil, "", fmt.Errorf("the model picked only tools off the list: %v", picked)
	}
	return got, firstLine(note, 200), nil
}

var thinkRE = regexp.MustCompile(`(?s)<think>.*?</think>`)

// parseChoice reads {"tools": [...], "note": "..."}: the last object that parses wins.
func parseChoice(text string) ([]string, string, error) {
	text = thinkRE.ReplaceAllString(text, "")
	type choice struct {
		Tools []string `json:"tools"`
		Note  string   `json:"note"`
	}
	for end := strings.LastIndex(text, "}"); end >= 0; end = strings.LastIndex(text[:end], "}") {
		for start := strings.LastIndex(text[:end], "{"); start >= 0; start = strings.LastIndex(text[:start], "{") {
			var c choice
			if json.Unmarshal([]byte(text[start:end+1]), &c) == nil && (c.Tools != nil || strings.Contains(text[start:end+1], `"tools"`)) {
				return c.Tools, c.Note, nil
			}
		}
	}
	return nil, "", fmt.Errorf("no JSON in the answer")
}

func namesIn(text string, list []Tool) []string {
	type at struct {
		i    int
		name string
	}
	var hits []at
	for _, t := range list {
		if i := strings.Index(text, t.Name); i >= 0 {
			hits = append(hits, at{i, t.Name})
		}
	}
	sort.Slice(hits, func(a, b int) bool { return hits[a].i < hits[b].i })
	var out []string
	for _, h := range hits {
		out = append(out, h.name)
	}
	return out
}

// repair maps a slightly wrong name (no server part, or the tool's own name) to the one tool it must mean.
func repair(n string, list []Tool) (string, bool) {
	n = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(n, "mcp__")))
	if n == "" {
		return "", false
	}
	server, tool, has := strings.Cut(n, "__")
	if !has {
		server, tool = "", n
	}
	var found []string
	for _, t := range list {
		if server != "" && strings.ToLower(t.Server) != server {
			continue
		}
		if strings.ToLower(t.Orig) == tool {
			found = append(found, t.Name)
		}
	}
	if len(found) == 0 && server != "" {
		return repair(tool, list)
	}
	if len(found) == 1 {
		return found[0], true
	}
	return "", false
}

func contains(xs []string, x string) bool {
	for _, y := range xs {
		if y == x {
			return true
		}
	}
	return false
}

func top(s []scored, n int) []string {
	var out []string
	for i := 0; i < len(s) && i < n; i++ {
		out = append(out, s[i].name)
	}
	return out
}

func or(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

func firstLine(s string, n int) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexAny(s, "\n"); i >= 0 {
		s = s[:i]
	}
	if len([]rune(s)) > n {
		s = string([]rune(s)[:n]) + "…"
	}
	return s
}
