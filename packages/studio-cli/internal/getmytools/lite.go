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
	// Meaning is how much the embedding's closeness counts next to the ranker
	// after a shortlist, in yardstick spreads per log-odds point (default 0.5, < 0 = off).
	Meaning float64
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
	// Tags stay out: tested 2026-12-22, they cost the 0.6B ranker 2-3 asks in 64.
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
	return liteMove(want, all, scores, nil, false, rules, mem, max)
}

// liteMove is LiteMove with an optional yardstick: ref are ranker scores of
// tools spread across the whole toolbox (not candidates). After a shortlist the
// ranker has scored only near tools, so their own middle and spread say
// nothing (15 look-alikes make anything look like a clear pick); the
// yardstick stands in for the rest of the toolbox.
func liteMove(want string, all []Tool, scores, ref []float64, raw bool, rules LiteRules, mem map[string]float64, max int) Pick {
	rules = rules.withDefaults()
	if max < 1 {
		max = 1
	}
	squash := raw // raw: the scores already are log-odds
	for _, s := range append(append([]float64{}, scores...), ref...) {
		if s < 0 || s > 1 {
			squash = true
		}
	}
	// Rules work on the log-odds scale: a ranker's far tools all sit near 0 as
	// probabilities (so any fit looks thousands of spreads up), but spread out
	// as log-odds. Scores outside 0..1 already are log-odds.
	sq1 := func(s float64) float64 {
		if squash {
			return s
		}
		s = math.Min(math.Max(s, 1e-6), 1-1e-6)
		return math.Log(s / (1 - s))
	}
	list := make([]scoredTool, 0, len(all))
	for i, t := range all {
		list = append(list, scoredTool{t.Name, t, sq1(scores[i])})
	}
	if len(list) == 0 {
		return Pick{By: "ranker", Note: "the toolbox is empty"}
	}
	sort.SliceStable(list, func(i, j int) bool { return list[i].score > list[j].score })
	rawBest := list[0].score
	// The middle and the spread of the toolbox, leaving out the top few (they are
	// the candidates), or of the yardstick when there is one.
	var rest []float64
	if len(ref) >= 3 {
		for _, s := range ref {
			rest = append(rest, sq1(s))
		}
		sort.Sort(sort.Reverse(sort.Float64Slice(rest)))
	} else {
		for _, c := range list[min(len(list)-1, 5):] {
			rest = append(rest, c.score)
		}
	}
	mid := rest[len(rest)/2]
	var sum, sq float64
	for _, c := range rest {
		sum += c
	}
	mean := sum / float64(len(rest))
	for _, c := range rest {
		sq += (c - mean) * (c - mean)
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
	if prob := 1 / (1 + math.Exp(-rawBest)); stand < need || (rules.Fit > 0 && prob < rules.Fit) || lead <= 0 {
		return Pick{By: "ranker", Note: fmt.Sprintf("no tool stands out (best %.2f, %.1f spreads up)", prob, stand), Near: near()}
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
	var refDocs []string
	var refTools []Tool
	var cos map[string]float64
	if short, ref, c := p.shortlist(ctx, want, all, ranked); short != nil {
		refTools, cos = ref, c
		all = short
		docs = docs[:0]
		for _, t := range all {
			docs = append(docs, RankDoc(t))
		}
		for _, t := range ref {
			refDocs = append(refDocs, RankDoc(t))
		}
	}
	by := "ranker"
	var refScores []float64
	scores, err := p.Rank(ctx, want, append(append([]string{}, docs...), refDocs...))
	if err == nil && len(scores) == len(all)+len(refDocs) {
		scores, refScores = scores[:len(all)], scores[len(all):]
	} else {
		scores, by = p.wordScores(want, all), "words"
	}
	rules, raw := p.Rules, false
	if len(refScores) > 0 {
		// After a shortlist every candidate is plausible: mix in how close the
		// embedding put each tool (against the yardstick's spread) and use the
		// shortlist's bar. Tuned on 153 house asks with Qwen3-Reranker-0.6B on a
		// CPU: 84% -> 89%.
		scores, refScores = mixMeaning(all, scores, refTools, refScores, cos, rules.Meaning)
		raw = true
		if rules.Stand <= 0 {
			rules.Stand = 3
		}
		if rules.Close <= 0 {
			rules.Close = 0.5
		}
	}
	pick := liteMove(want, all, scores, refScores, raw, rules, mem, max)
	pick.By = by
	// Error check: a second ranker must make the same single pick, or both picks are handed.
	if p.Check != nil && by == "ranker" && len(pick.Tools) == 1 {
		if cs, err := p.Check(ctx, want, append(append([]string{}, docs...), refDocs...)); err == nil && len(cs) == len(all)+len(refDocs) {
			cs, cr := cs[:len(all)], cs[len(all):]
			if raw {
				cs, cr = mixMeaning(all, cs, refTools, cr, cos, rules.Meaning)
			}
			second := liteMove(want, all, cs, cr, raw, rules, mem, max)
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
// the ranker sees all. ref is the yardstick: RefTools tools taken evenly from
// the rest of the toolbox by embedding rank, so the ranker's scores for them
// say what "no fit" looks like for this ask.
func (p *Picker) shortlist(ctx context.Context, want string, all []Tool, ranked []scored) (short, ref []Tool, cos map[string]float64) {
	n := p.Shortlist
	if n <= 0 {
		n = 12
	}
	if p.Embed == nil || len(all) <= n {
		return nil, nil, nil
	}
	vecs, err := p.toolVecs(ctx, all)
	if err != nil {
		return nil, nil, nil
	}
	qv, err := p.Embed(ctx, []string{EmbedQuery(want)})
	if err != nil || len(qv) != 1 {
		return nil, nil, nil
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
	cos = map[string]float64{}
	for _, c := range list {
		cos[c.t.Name] = c.cos
	}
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
	var far []Tool
	for _, c := range list {
		if !in[c.t.Name] {
			far = append(far, c.t)
		}
	}
	k := p.RefTools
	if k == 0 {
		k = 12
	}
	if k > 0 && len(far) > 0 {
		k = min(k, len(far))
		for i := 0; i < k; i++ {
			ref = append(ref, far[i*len(far)/k])
		}
	}
	return out, ref, cos
}

// logOdds puts a 0..1 ranker score on the log-odds scale (scores outside 0..1 already are).
func logOdds(s float64) float64 {
	if s < 0 || s > 1 {
		return s
	}
	s = math.Min(math.Max(s, 1e-6), 1-1e-6)
	return math.Log(s / (1 - s))
}

// mixMeaning adds w times each tool's embedding closeness, in yardstick
// spreads, to its log-odds ranker score. w 0 = 0.5; w < 0 = ranker only.
func mixMeaning(all []Tool, scores []float64, ref []Tool, refScores []float64, cos map[string]float64, w float64) ([]float64, []float64) {
	if w == 0 {
		w = 0.5
	}
	if w < 0 {
		w = 0
	}
	var mean, sd float64
	for _, t := range ref {
		mean += cos[t.Name]
	}
	mean /= float64(len(ref))
	for _, t := range ref {
		sd += (cos[t.Name] - mean) * (cos[t.Name] - mean)
	}
	sd = math.Sqrt(sd/float64(len(ref))) + 1e-9
	out := make([]float64, len(scores))
	for i, t := range all {
		out[i] = logOdds(scores[i]) + w*(cos[t.Name]-mean)/sd
	}
	outRef := make([]float64, len(refScores))
	for i, t := range ref {
		outRef[i] = logOdds(refScores[i]) + w*(cos[t.Name]-mean)/sd
	}
	return out, outRef
}

func vecKey(doc string) string {
	h := sha256.Sum256([]byte(doc))
	return hex.EncodeToString(h[:12])
}

// Vectors are tool vectors by tool text hash, made once per embedding model.
// With a File they are read at first use and written when new tools appear.
type Vectors struct {
	File  string
	once  sync.Once
	mu    sync.Mutex
	build sync.Mutex // one embedding pass at a time: asks that arrive together wait, not repeat it
	m     map[string][]float64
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
	v.build.Lock()
	defer v.build.Unlock()
	keys := make([]string, len(all))
	var missing []int
	v.mu.Lock()
	for i, t := range all {
		keys[i] = vecKey(vecText(t))
		if _, ok := v.m[keys[i]]; !ok {
			missing = append(missing, i)
		}
	}
	v.mu.Unlock()
	// A tool with examples is the mean of its examples' vectors, each put as
	// an ask; without, its description's vector.
	type piece struct {
		tool int
		text string
	}
	var pieces []piece
	for _, k := range missing {
		if ex := all[k].Examples; len(ex) > 0 {
			for _, e := range ex {
				pieces = append(pieces, piece{k, EmbedQuery(e)})
			}
		} else {
			pieces = append(pieces, piece{k, RankDoc(all[k])})
		}
	}
	sums := map[int][]float64{}
	for i := 0; i < len(pieces); i += 64 {
		part := pieces[i:min(i+64, len(pieces))]
		texts := make([]string, len(part))
		for j, pc := range part {
			texts[j] = pc.text
		}
		vs, err := p.Embed(ctx, texts)
		if err != nil {
			return nil, err
		}
		if len(vs) != len(part) {
			return nil, fmt.Errorf("the embedding model gave %d vectors for %d texts", len(vs), len(part))
		}
		for j, pc := range part {
			u := unit(vs[j])
			if sums[pc.tool] == nil {
				sums[pc.tool] = make([]float64, len(u))
			}
			for d := range u {
				if d < len(sums[pc.tool]) {
					sums[pc.tool][d] += u[d]
				}
			}
		}
	}
	v.mu.Lock()
	for k, sum := range sums {
		v.m[keys[k]] = unit(sum)
	}
	v.mu.Unlock()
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

// vecText is what a tool's vector is made from (its key on disk).
func vecText(t Tool) string {
	if len(t.Examples) == 0 {
		return RankDoc(t)
	}
	return RankDoc(t) + "\x00examples\x00" + strings.Join(t.Examples, "\x00")
}

// chooseEmbed is Lite with no ranker: the embedding's closeness is the score
// (best with Examples), and the same rules make the move. ok false = the
// embedding model failed.
func (p *Picker) chooseEmbed(ctx context.Context, want string, all []Tool, ranked []scored, max int) (Pick, bool) {
	vecs, err := p.toolVecs(ctx, all)
	if err != nil {
		return Pick{}, false
	}
	qv, err := p.Embed(ctx, []string{EmbedQuery(want)})
	if err != nil || len(qv) != 1 {
		return Pick{}, false
	}
	q := unit(qv[0])
	scores := make([]float64, len(all))
	for i := range all {
		for j, x := range vecs[i] {
			if j < len(q) {
				scores[i] += x * q[j]
			}
		}
	}
	mem := map[string]float64{}
	for _, s := range ranked {
		mem[s.name] = s.mem
	}
	// Closeness spreads differently from a ranker's log-odds: a lower bar, and
	// close means 0.8 of the lead (tuned on 214 house asks with example asks:
	// 88% right, 2.1 tools per ask).
	rules := p.Rules
	if rules.Stand <= 0 {
		rules.Stand = 2
	}
	if rules.Close <= 0 {
		rules.Close = 0.8
	}
	pick := liteMove(want, all, scores, nil, true, rules, mem, max)
	pick.By = "embedding"
	return pick, true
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
