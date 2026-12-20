package getmytools

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
)

// Lite mode: no chat model. A ranker model scores every tool against the ask,
// and code makes the move, with the same kind of rules as Studio's Lite ranker
// cop (hermes-studio PR 21): a clear winner is handed alone; close ones are
// handed together (the tool version of asking back); a fit that shares no word
// with the ask needs a very sure score; a doing ask gets a doing tool; nothing
// close hands nothing and names the nearest. An optional second ranker must
// agree on a single pick. No ranker answer: the word scores run the same rules.

// LiteRules are the thresholds. Rankers score on very different scales (one
// model's best fit is 0.07, another's 0.98), so the rules look at how far the
// best tool stands out from the rest of the toolbox, not at the raw score.
type LiteRules struct {
	Stand float64 // the best must stand this many spreads above the toolbox's middle, or nothing fits (default 4)
	Close float64 // a tool with this share of the best's lead is close, and is handed too (default 0.6)
	Clear float64 // the best goes alone when the runner-up has less than this share of its lead (default 0.4)
	Fit   float64 // optional floor on the raw best score, 0..1 (default off)
}

func (r LiteRules) withDefaults() LiteRules {
	if r.Stand <= 0 {
		r.Stand = 4
	}
	if r.Close <= 0 || r.Close >= 1 {
		r.Close = 0.6
	}
	if r.Clear <= 0 || r.Clear >= r.Close {
		r.Clear = math.Min(0.4, r.Close*0.66)
	}
	return r
}

// RankDoc is the text a ranker reads for one tool.
func RankDoc(t Tool) string {
	s := t.Server + " / " + t.Orig + ": " + firstLine(t.About, 300)
	if len(t.Args) > 0 {
		s += " (takes " + strings.Join(t.Args, ", ") + ")"
	}
	return s
}

var (
	doingAsk  = regexp.MustCompile(`(?i)\b(start|stop|restart|kick|reboot|pause|unpause|resume|kill|turn (on|off)|switch|set|change|add|create|make|delete|remove|send|post|run|launch|update|install|approve|deny|move|lock|unlock|open|close|play|cancel|rename|book|order)\b`)
	readAsk   = regexp.MustCompile(`(?i)\b(is|are|show|check|list|what|which|how|why|when|where|find|look|see|status|tell|read|any|whats|what's)\b`)
	readTool  = regexp.MustCompile(`(?i)(^|_)(get|list|search|show|read|find|status|info|logs?|history|check|lookup|query|stats|describe)(_|$)`)
	doingTool = regexp.MustCompile(`(?i)(^|_)(action|start|stop|restart|set|create|add|delete|remove|send|post|run|update|toggle|turn|pause|approve|move|write|cancel|exec|kill|reboot|install|book|play)(_|$)`)
)

type scoredTool struct {
	name  string
	tool  Tool
	score float64
}

// LiteMove is the pure part of Lite mode: scores (one per tool, any scale) to a pick.
func LiteMove(want string, all []Tool, scores []float64, rules LiteRules, mem map[string]float64, max int) Pick {
	rules = rules.withDefaults()
	if max < 1 {
		max = 1
	}
	squash := false
	for _, s := range scores {
		if s < 0 || s > 1 {
			squash = true
		}
	}
	list := make([]scoredTool, 0, len(all))
	for i, t := range all {
		s := scores[i]
		if squash {
			s = 1 / (1 + math.Exp(-s))
		}
		list = append(list, scoredTool{t.Name, t, s})
	}
	if len(list) == 0 {
		return Pick{By: "ranker", Note: "the toolbox is empty"}
	}
	sort.SliceStable(list, func(i, j int) bool { return list[i].score > list[j].score })
	rawBest := list[0].score
	// The middle and the spread of the toolbox, leaving out the top few (they are the candidates).
	rest := list[min(len(list)-1, 5):]
	mid := rest[len(rest)/2].score
	var sum, sq float64
	for _, c := range rest {
		sum += c.score
	}
	mean := sum / float64(len(rest))
	for _, c := range rest {
		sq += (c.score - mean) * (c.score - mean)
	}
	spread := math.Sqrt(sq / float64(len(rest)))
	lead := rawBest - mid
	if spread < 1e-9 {
		spread = math.Max(lead, 1e-9) / (rules.Stand * 2) // flat toolbox: any lead counts
	}
	// Memory nudges by up to a fifth of the lead, never outweighs the ranker.
	for i := range list {
		list[i].score += math.Min(0.2, 0.05*mem[list[i].name]) * lead
	}
	sort.SliceStable(list, func(i, j int) bool { return list[i].score > list[j].score })
	best := list[0]
	lead = best.score - mid
	stand := lead / spread
	near := func() []string {
		var out []string
		for i := 0; i < len(list) && i < 5; i++ {
			out = append(out, list[i].name)
		}
		return out
	}
	words := Unique(Words(want))
	shares := func(t Tool) bool {
		have := map[string]bool{}
		for _, w := range Words(doc(t)) {
			have[w] = true
		}
		for _, w := range words {
			if have[w] {
				return true
			}
		}
		return false
	}
	// A fit that shares no word with the ask must stand out more (the ranker cop's rule for a guess).
	need := rules.Stand
	if !shares(best.tool) {
		need *= 1.5
	}
	if stand < need || (rules.Fit > 0 && rawBest < rules.Fit) || lead <= 0 {
		return Pick{By: "ranker", Note: fmt.Sprintf("no tool stands out (best %.2f, %.1f spreads up)", rawBest, stand), Near: near()}
	}
	share := func(c scoredTool) float64 { return (c.score - mid) / lead }
	// The runner-up far behind: the best goes alone.
	if len(list) == 1 || share(list[1]) < rules.Clear {
		return Pick{Tools: []string{best.name}, By: "ranker", Note: fmt.Sprintf("clear pick (%.1f spreads up)", stand)}
	}
	// Close ones go together, the tool version of asking back: the working model picks.
	var close []scoredTool
	for _, c := range list {
		if share(c) < rules.Close {
			break
		}
		close = append(close, c)
	}
	// A doing ask gets a doing tool first, a reading ask a reading tool.
	doing := doingAsk.MatchString(want) && !strings.HasSuffix(strings.TrimSpace(want), "?")
	reading := !doing && readAsk.MatchString(want)
	if len(close) > 1 && (doing || reading) {
		re := readTool
		if doing {
			re = doingTool
		}
		sort.SliceStable(close, func(i, j int) bool {
			return re.MatchString(close[i].tool.Orig) && !re.MatchString(close[j].tool.Orig)
		})
	}
	var got []string
	for _, c := range close {
		if len(got) < max {
			got = append(got, c.name)
		}
	}
	return Pick{Tools: got, By: "ranker", Note: fmt.Sprintf("%d close (%.1f spreads up)", len(close), stand)}
}

// wordScores are the BM25 scores squashed to 0..1 (s / (s + 20)), for when no ranker answers.
func (p *Picker) wordScores(want string, all []Tool) []float64 {
	ranked := p.rank(want, all)
	by := map[string]float64{}
	for _, s := range ranked {
		by[s.name] = s.score
	}
	out := make([]float64, len(all))
	for i, t := range all {
		out[i] = by[t.Name] / (by[t.Name] + 20)
	}
	return out
}

func (p *Picker) chooseLite(ctx context.Context, want string, all []Tool, ranked []scored, max int) Pick {
	docs := make([]string, len(all))
	for i, t := range all {
		docs[i] = RankDoc(t)
	}
	mem := map[string]float64{}
	for _, s := range ranked {
		mem[s.name] = s.mem
	}
	if short := p.shortlist(ctx, want, all, ranked); short != nil {
		all = short
		docs = docs[:0]
		for _, t := range all {
			docs = append(docs, RankDoc(t))
		}
	}
	by := "ranker"
	scores, err := p.Rank(ctx, want, docs)
	if err != nil || len(scores) != len(all) {
		scores, by = p.wordScores(want, all), "words"
	}
	pick := LiteMove(want, all, scores, p.Rules, mem, max)
	pick.By = by
	// Error check: a second ranker must make the same single pick, or both picks are handed.
	if p.Check != nil && by == "ranker" && len(pick.Tools) == 1 {
		if cs, err := p.Check(ctx, want, docs); err == nil && len(cs) == len(all) {
			second := LiteMove(want, all, cs, p.Rules, mem, max)
			if len(second.Tools) != 1 || second.Tools[0] != pick.Tools[0] {
				got := pick.Tools
				for _, n := range second.Tools {
					if !contains(got, n) && len(got) < max {
						got = append(got, n)
					}
				}
				pick.Tools, pick.Note = got, pick.Note+"; the check ranker disagreed"
			}
		}
	}
	return pick
}

// EmbedQuery is how an ask is put to the embedding model (Qwen3-Embedding style instruction).
func EmbedQuery(want string) string {
	return "Instruct: Given a request to an AI assistant, retrieve the tool that does it\nQuery: " + strings.TrimSpace(want)
}

// shortlist narrows the toolbox by meaning before the ranker: the closest
// Shortlist tools by embedding, plus the best word hits and the tools memory
// links to the ask. Tool vectors are made once and kept (VecFile on disk), so
// an ask costs one short embedding. nil = no embedding step (or it failed):
// the ranker sees all.
func (p *Picker) shortlist(ctx context.Context, want string, all []Tool, ranked []scored) []Tool {
	n := p.Shortlist
	if n <= 0 {
		n = 12
	}
	if p.Embed == nil || len(all) <= n {
		return nil
	}
	vecs, err := p.toolVecs(ctx, all)
	if err != nil {
		return nil
	}
	qv, err := p.Embed(ctx, []string{EmbedQuery(want)})
	if err != nil || len(qv) != 1 {
		return nil
	}
	q := unit(qv[0])
	type near struct {
		t   Tool
		cos float64
	}
	list := make([]near, 0, len(all))
	for i, t := range all {
		var c float64
		for j, x := range vecs[i] {
			if j < len(q) {
				c += x * q[j]
			}
		}
		list = append(list, near{t, c})
	}
	sort.SliceStable(list, func(i, j int) bool { return list[i].cos > list[j].cos })
	in := map[string]bool{}
	var out []Tool
	add := func(t Tool) {
		if !in[t.Name] {
			in[t.Name] = true
			out = append(out, t)
		}
	}
	for i := 0; i < n && i < len(list); i++ {
		add(list[i].t)
	}
	byName := map[string]Tool{}
	for _, t := range all {
		byName[t.Name] = t
	}
	for i, s := range ranked { // words and memory still get a say
		if i < 4 || s.mem > 0 {
			add(byName[s.name])
		}
	}
	return out
}

func vecKey(doc string) string {
	h := sha256.Sum256([]byte(doc))
	return hex.EncodeToString(h[:12])
}

// Vectors are tool vectors by tool text hash, made once per embedding model.
// With a File they are read at first use and written when new tools appear.
type Vectors struct {
	File string
	once sync.Once
	mu   sync.Mutex
	m    map[string][]float64
}

// toolVecs gives a unit vector per tool, embedding only the tools it hasn't seen.
func (p *Picker) toolVecs(ctx context.Context, all []Tool) ([][]float64, error) {
	if p.Vectors == nil {
		p.Vectors = &Vectors{}
	}
	v := p.Vectors
	v.once.Do(func() {
		v.m = map[string][]float64{}
		if v.File == "" {
			return
		}
		if b, err := os.ReadFile(v.File); err == nil {
			_ = json.Unmarshal(b, &v.m)
			if v.m == nil {
				v.m = map[string][]float64{}
			}
		}
	})
	keys := make([]string, len(all))
	var missing []int
	v.mu.Lock()
	for i, t := range all {
		keys[i] = vecKey(RankDoc(t))
		if _, ok := v.m[keys[i]]; !ok {
			missing = append(missing, i)
		}
	}
	v.mu.Unlock()
	for i := 0; i < len(missing); i += 64 {
		part := missing[i:min(i+64, len(missing))]
		texts := make([]string, len(part))
		for j, k := range part {
			texts[j] = RankDoc(all[k])
		}
		vs, err := p.Embed(ctx, texts)
		if err != nil {
			return nil, err
		}
		if len(vs) != len(part) {
			return nil, fmt.Errorf("the embedding model gave %d vectors for %d tools", len(vs), len(part))
		}
		v.mu.Lock()
		for j, k := range part {
			v.m[keys[k]] = unit(vs[j])
		}
		v.mu.Unlock()
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	if len(missing) > 0 && v.File != "" {
		if b, err := json.Marshal(v.m); err == nil {
			_ = os.MkdirAll(filepath.Dir(v.File), 0o700)
			tmp := v.File + ".tmp"
			if os.WriteFile(tmp, b, 0o600) == nil {
				_ = os.Rename(tmp, v.File)
			}
		}
	}
	out := make([][]float64, len(all))
	for i, k := range keys {
		out[i] = v.m[k]
		if out[i] == nil {
			return nil, fmt.Errorf("no vector for %s", all[i].Name)
		}
	}
	return out, nil
}

func unit(v []float64) []float64 {
	var n float64
	for _, x := range v {
		n += x * x
	}
	n = math.Sqrt(n)
	if n == 0 {
		return v
	}
	out := make([]float64, len(v))
	for i, x := range v {
		out[i] = x / n
	}
	return out
}
