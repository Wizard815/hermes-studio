package getmytools

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

// liteBox is a toolbox of 40 dull tools plus a few that matter.
func liteBox() []Tool {
	var all []Tool
	for i := 0; i < 40; i++ {
		all = append(all, Tool{Name: fmt.Sprintf("misc__tool_%02d", i), Server: "misc", Orig: fmt.Sprintf("tool_%02d", i), About: "does something else"})
	}
	return append(all,
		Tool{Name: "unraid__container_action", Server: "unraid", Orig: "container_action", About: "start, stop or restart a container"},
		Tool{Name: "unraid__get_container_info", Server: "unraid", Orig: "get_container_info", About: "show a container's status and config"},
		Tool{Name: "orb__wiki_read", Server: "orb", Orig: "wiki_read", About: "read a wiki page"},
	)
}

// scoresFor gives the dull tools noise around base and the named ones their score.
func scoresFor(all []Tool, base float64, set map[string]float64) []float64 {
	out := make([]float64, len(all))
	for i, t := range all {
		out[i] = base + float64(i%7)*base/10
		if s, ok := set[t.Name]; ok {
			out[i] = s
		}
	}
	return out
}

func TestPicker_LiteWorksOnAnyScoreScale(t *testing.T) {
	all := liteBox()
	// One ranker's best is 0.07 (Nemotron-like), another's 0.95: the same clear pick.
	for _, scale := range []float64{0.001, 0.0137} {
		s := scoresFor(all, scale, map[string]float64{"unraid__container_action": 70 * scale, "unraid__get_container_info": 10 * scale})
		p := LiteMove("restart the plex container", all, s, LiteRules{}, nil, 3)
		if len(p.Tools) != 1 || p.Tools[0] != "unraid__container_action" {
			t.Fatalf("scale %v: %+v", scale, p)
		}
	}
}

func TestPicker_LiteHandsCloseOnesDoingFirst(t *testing.T) {
	all := liteBox()
	s := scoresFor(all, 0.01, map[string]float64{"unraid__get_container_info": 0.5, "unraid__container_action": 0.45})
	p := LiteMove("restart the plex container", all, s, LiteRules{}, nil, 3)
	if len(p.Tools) != 2 || p.Tools[0] != "unraid__container_action" {
		t.Fatalf("a doing ask should get the doing tool first: %+v", p)
	}
	p = LiteMove("restart the plex container", all, s, LiteRules{}, nil, 1)
	if len(p.Tools) != 1 {
		t.Fatalf("max 1: %+v", p)
	}
}

func TestPicker_LiteHandsNothingWhenNothingStandsOut(t *testing.T) {
	all := liteBox()
	s := scoresFor(all, 0.01, nil)
	p := LiteMove("what's the stock price of AMD", all, s, LiteRules{}, nil, 3)
	if len(p.Tools) != 0 || len(p.Near) == 0 {
		t.Fatalf("flat scores should hand nothing and name the nearest: %+v", p)
	}
	// A lead that shares no word with the ask needs to stand out more.
	s = scoresFor(all, 0.01, map[string]float64{"orb__wiki_read": 0.0125})
	if p := LiteMove("call my mom", all, s, LiteRules{}, nil, 3); len(p.Tools) != 0 {
		t.Fatalf("a small lead with no shared word is a guess: %+v", p)
	}
}

func TestPicker_LiteCheckRankerAndFallback(t *testing.T) {
	all := liteBox()
	first := scoresFor(all, 0.01, map[string]float64{"unraid__container_action": 0.9})
	second := scoresFor(all, 0.01, map[string]float64{"unraid__get_container_info": 0.9})
	p := &Picker{
		Rank:  func(context.Context, string, []string) ([]float64, error) { return first, nil },
		Check: func(context.Context, string, []string) ([]float64, error) { return second, nil },
	}
	got := p.Choose(context.Background(), "restart the plex container", all, nil, 3)
	if len(got.Tools) != 2 || got.By != "ranker" {
		t.Fatalf("a disagreeing check ranker should add its pick: %+v", got)
	}
	p.Check = nil
	p.Rank = func(context.Context, string, []string) ([]float64, error) { return nil, errors.New("down") }
	got = p.Choose(context.Background(), "restart the plex container", all, nil, 3)
	if got.By != "words" || len(got.Tools) == 0 || got.Tools[0] != "unraid__container_action" {
		t.Fatalf("no ranker: words run the same rules: %+v", got)
	}
}

func TestPicker_LiteShortlistsByMeaningAndKeepsToolVectors(t *testing.T) {
	all := liteBox()
	calls, embedded := 0, 0
	// A toy embedding: dimension 0 = "container", 1 = "wiki", 2 = the rest.
	embed := func(_ context.Context, texts []string) ([][]float64, error) {
		calls++
		out := make([][]float64, len(texts))
		for i, s := range texts {
			switch {
			case strings.Contains(s, "container"):
				out[i] = []float64{1, 0, 0.1}
			case strings.Contains(s, "wiki"):
				out[i] = []float64{0, 1, 0.1}
			default:
				out[i] = []float64{0.1, 0.1, 1}
			}
		}
		embedded += len(texts)
		return out, nil
	}
	var seen []int
	rank := func(_ context.Context, _ string, docs []string) ([]float64, error) {
		seen = append(seen, len(docs))
		s := make([]float64, len(docs))
		for i, d := range docs {
			s[i] = 0.01
			if strings.Contains(d, "container_action") {
				s[i] = 0.9
			}
		}
		return s, nil
	}
	file := filepath.Join(t.TempDir(), "vectors.json")
	// Meaning off: the toy embedding puts every container tool in one spot.
	p := &Picker{Rank: rank, Embed: embed, Shortlist: 3, Vectors: &Vectors{File: file}, Rules: LiteRules{Meaning: -1}}
	got := p.Choose(context.Background(), "restart the plex container", all, nil, 3)
	if len(got.Tools) != 1 || got.Tools[0] != "unraid__container_action" {
		t.Fatalf("pick: %+v", got)
	}
	if seen[0] >= len(all) || seen[0] < 3 {
		t.Fatalf("the ranker should see the shortlist, not all %d tools: %v", len(all), seen)
	}
	if embedded != len(all)+1 {
		t.Fatalf("every tool once plus the ask: %d", embedded)
	}
	// A new picker reads the vectors from disk: only the ask is embedded.
	embedded = 0
	q := &Picker{Rank: rank, Embed: embed, Shortlist: 3, Vectors: &Vectors{File: file}}
	q.Choose(context.Background(), "restart the plex container", all, nil, 3)
	if embedded != 1 {
		t.Fatalf("tool vectors should come from %s: embedded %d", file, embedded)
	}
	// Embedding down: the ranker sees every tool.
	seen = nil
	r := &Picker{Rank: rank, Embed: func(context.Context, []string) ([][]float64, error) { return nil, errors.New("down") }}
	r.Choose(context.Background(), "restart the plex container", all, nil, 3)
	if seen[0] != len(all) {
		t.Fatalf("no shortlist without embeddings: %v", seen)
	}
}

func TestPicker_LiteShortlistUsesTheYardstick(t *testing.T) {
	all := liteBox()
	// Fifteen look-alikes after a shortlist: their own spread is tiny, so the
	// best looks thousands of spreads up. Against the yardstick (the rest of
	// the toolbox scores about the same) nothing stands out.
	scores := make([]float64, len(all))
	for i := range scores {
		scores[i] = 0.30
	}
	scores[0] = 0.305
	ref := []float64{0.29, 0.31, 0.28, 0.30, 0.32, 0.27, 0.30, 0.29}
	if got := liteMove("call my mom", all, scores, nil, false, LiteRules{}, nil, 3); len(got.Tools) == 0 {
		t.Fatalf("without a yardstick the look-alikes should hand something (the bug): %+v", got)
	}
	if got := liteMove("call my mom", all, scores, ref, false, LiteRules{}, nil, 3); len(got.Tools) != 0 {
		t.Fatalf("against the yardstick nothing stands out: %+v", got)
	}
	// One tool well above the yardstick is a clear pick.
	scores[0], scores[2] = 0.30, 0.9
	got := liteMove("restart the plex container", all, scores, ref, false, LiteRules{}, nil, 3)
	if len(got.Tools) != 1 || got.Tools[0] != all[2].Name {
		t.Fatalf("clear pick against the yardstick: %+v", got)
	}
}

func TestPicker_LiteMixMeaningBreaksRankerTies(t *testing.T) {
	all := liteBox()[:3]
	ref := liteBox()[3:9]
	cos := map[string]float64{all[0].Name: 0.40, all[1].Name: 0.70, all[2].Name: 0.42}
	for i, r := range ref {
		cos[r.Name] = 0.10 + float64(i%3)*0.02
	}
	// The ranker can't tell the first two apart; the embedding can.
	scores := []float64{0.90, 0.89, 0.02}
	refScores := []float64{0.01, 0.02, 0.01, 0.03, 0.01, 0.02}
	s, r := mixMeaning(all, scores, ref, refScores, cos, 0)
	if !(s[1] > s[0]) {
		t.Fatalf("closer by meaning should win the tie: %v", s)
	}
	got := liteMove("x", all, s, r, true, LiteRules{Stand: 3, Close: 0.5}, nil, 3)
	if len(got.Tools) == 0 || got.Tools[0] != all[1].Name {
		t.Fatalf("pick: %+v", got)
	}
	// w < 0: ranker only.
	s, _ = mixMeaning(all, scores, ref, refScores, cos, -1)
	if !(s[0] > s[1]) {
		t.Fatalf("meaning off should keep the ranker's order: %v", s)
	}
}
