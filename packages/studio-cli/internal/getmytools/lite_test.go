package getmytools

import (
	"context"
	"errors"
	"fmt"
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
