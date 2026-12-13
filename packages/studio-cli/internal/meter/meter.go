// Package meter tells the model (and the person) how full the chat is, and
// lets the model drop old tool output it no longer needs.
//
// The idea comes from freehand (github.com/mlwood-dev/freehand, MIT): give the
// model a meter so it can manage its own room. Freehand shows the meter after
// every turn; that suits frontier models on hosted APIs. Here the models are
// small and run on llama-server, so the meter speaks only when it matters: a
// note on every turn distracts a small model, and the note is only ever
// appended to the newest message so the prompt-cache prefix stays intact.
package meter

import (
	"fmt"
	"strings"
	"time"
)

// Stats is the state of one chat after a model call.
type Stats struct {
	ContextUsed, ContextMax                      int // tokens in the chat now, and the room the model has
	PromptTokens, CompletionTokens, CachedTokens int // totals so far; cached is part of prompt
	Cost                                         float64
	Elapsed                                      time.Duration
	Turns, MaxTurns                              int // model calls in this run, and the cap
}

// DefaultLevels are the context shares (in percent) at which the model hears
// about it. The last one should sit just above where the agent compacts.
var DefaultLevels = [3]int{50, 70, 85}

// Tracker remembers which notes were already given, so each is said once.
// The zero value is ready to use.
type Tracker struct {
	// Levels overrides DefaultLevels when set (all three above zero).
	Levels [3]int
	// Forget says the forget tool is on, so the notes may point to it.
	Forget bool

	fired     [3]bool
	turnsSaid bool
	lastTurn  int
}

// Reset re-arms the context notes. Call it after a compaction: the chat is
// small again, so crossing a level later is news again.
func (t *Tracker) Reset() {
	t.fired = [3]bool{}
}

func (t *Tracker) levels() [3]int {
	if t.Levels[0] > 0 && t.Levels[1] > 0 && t.Levels[2] > 0 {
		return t.Levels
	}
	return DefaultLevels
}

// Line returns a one-line note for the model, or "" when there is nothing
// worth saying. Most turns it returns "".
func (t *Tracker) Line(s Stats) string {
	var notes []string
	if n := t.contextNote(s); n != "" {
		notes = append(notes, n)
	}
	if n := t.turnsNote(s); n != "" {
		notes = append(notes, n)
	}
	if len(notes) == 0 {
		return ""
	}
	return "[meter] " + strings.Join(notes, " ")
}

func (t *Tracker) contextNote(s Stats) string {
	if s.ContextMax <= 0 || s.ContextUsed <= 0 {
		return ""
	}
	pct := s.ContextUsed * 100 / s.ContextMax
	lv := t.levels()
	hit := -1
	for i := range lv {
		if pct >= lv[i] {
			hit = i
		}
	}
	if hit < 0 || t.fired[hit] {
		return ""
	}
	// A jump past several levels gives only the highest note: one line, not three.
	for i := 0; i <= hit; i++ {
		t.fired[i] = true
	}
	head := fmt.Sprintf("Context %d%% full (%s of %s tokens).", pct, short(s.ContextUsed), short(s.ContextMax))
	switch hit {
	case 0:
		tip := "Keep tool output short: use head, tail, grep or line ranges."
		if t.Forget {
			tip += " Drop old results you no longer need with forget."
		}
		return head + " " + tip
	case 1:
		return head + " Write what must survive (goal, findings, next step) into the todo list or a notes file now."
	default:
		return head + " The chat will be shortened soon: older messages become a summary. Make sure the todo list and notes hold what you need."
	}
}

func (t *Tracker) turnsNote(s Stats) string {
	if s.Turns < t.lastTurn {
		// A new run started: the turn count went back down.
		t.turnsSaid = false
	}
	t.lastTurn = s.Turns
	if s.MaxTurns <= 0 || t.turnsSaid {
		return ""
	}
	left := s.MaxTurns - s.Turns
	warn := s.MaxTurns / 10
	if warn < 3 {
		warn = 3
	}
	if left > warn || left < 0 {
		return ""
	}
	t.turnsSaid = true
	return fmt.Sprintf("%d of %d turns left in this run. Finish the step you are on and answer, saying what is left.", left, s.MaxTurns)
}

// Full is the whole meter, for the person (/context) and for a model that asks.
func Full(s Stats) string {
	var b strings.Builder
	if s.ContextMax > 0 {
		fmt.Fprintf(&b, "context  %s of %s tokens (%d%%)\n", comma(s.ContextUsed), comma(s.ContextMax), s.ContextUsed*100/s.ContextMax)
	} else {
		fmt.Fprintf(&b, "context  %s tokens\n", comma(s.ContextUsed))
	}
	cached := ""
	if s.CachedTokens > 0 && s.PromptTokens > 0 {
		cached = fmt.Sprintf(" (cached %s, %d%%)", comma(s.CachedTokens), s.CachedTokens*100/s.PromptTokens)
	}
	fmt.Fprintf(&b, "tokens   in %s%s, out %s\n", comma(s.PromptTokens), cached, comma(s.CompletionTokens))
	if s.Cost > 0 {
		fmt.Fprintf(&b, "cost     %s\n", Money(s.Cost))
	} else {
		b.WriteString("cost     none reported\n")
	}
	fmt.Fprintf(&b, "time     %s\n", s.Elapsed.Round(time.Second))
	if s.MaxTurns > 0 {
		fmt.Fprintf(&b, "turns    %d of %d\n", s.Turns, s.MaxTurns)
	} else {
		fmt.Fprintf(&b, "turns    %d\n", s.Turns)
	}
	return strings.TrimRight(b.String(), "\n")
}

// short writes 23456 as 23.5k: the model needs the size, not the digits.
func short(n int) string {
	if n < 1000 {
		return fmt.Sprint(n)
	}
	return fmt.Sprintf("%.1fk", float64(n)/1000)
}

func comma(n int) string {
	s := fmt.Sprint(n)
	neg := strings.HasPrefix(s, "-")
	s = strings.TrimPrefix(s, "-")
	var b strings.Builder
	for i, r := range s {
		if i > 0 && (len(s)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(r)
	}
	if neg {
		return "-" + b.String()
	}
	return b.String()
}

// Money writes a cost so that small ones do not read as nothing: four
// decimals, or more when the first four would all be zero.
func Money(c float64) string {
	if c > 0 && c < 0.0001 {
		return fmt.Sprintf("$%.6f", c)
	}
	return fmt.Sprintf("$%.4f", c)
}
