package meter

import (
	"strings"
	"testing"
	"time"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
)

func at(pct int) Stats { return Stats{ContextUsed: pct * 1000, ContextMax: 100000} }

func TestMeter_NothingAt30Percent(t *testing.T) {
	var tr Tracker
	for i := 0; i < 5; i++ {
		if got := tr.Line(at(30)); got != "" {
			t.Fatalf("at 30%% the meter should stay quiet, got %q", got)
		}
	}
	if got := tr.Line(Stats{}); got != "" {
		t.Fatalf("no context size known should give nothing, got %q", got)
	}
}

func TestMeter_ThresholdsFireOnceAndReArm(t *testing.T) {
	var tr Tracker
	l := tr.Line(at(52))
	if !strings.Contains(l, "52%") || !strings.Contains(l, "short") {
		t.Fatalf("50%% note missing: %q", l)
	}
	if got := tr.Line(at(55)); got != "" {
		t.Fatalf("50%% note said twice: %q", got)
	}
	l = tr.Line(at(71))
	if !strings.Contains(l, "todo list") || strings.Contains(l, "\n") {
		t.Fatalf("70%% note should ask to write things down, on one line: %q", l)
	}
	if got := tr.Line(at(75)); got != "" {
		t.Fatalf("70%% note said twice: %q", got)
	}
	l = tr.Line(at(86))
	if !strings.Contains(l, "shortened soon") {
		t.Fatalf("85%% note missing: %q", l)
	}
	if got := tr.Line(at(90)); got != "" {
		t.Fatalf("85%% note said twice: %q", got)
	}
	// After a compaction the chat is small again; the levels are news again.
	tr.Reset()
	if got := tr.Line(at(30)); got != "" {
		t.Fatalf("after reset 30%% should be quiet: %q", got)
	}
	if got := tr.Line(at(51)); !strings.Contains(got, "51%") {
		t.Fatalf("50%% note should re-arm after Reset: %q", got)
	}
}

func TestMeter_JumpGivesOnlyHighestNote(t *testing.T) {
	var tr Tracker
	l := tr.Line(at(88))
	if !strings.Contains(l, "shortened soon") || strings.Contains(l, "todo list or a notes") {
		t.Fatalf("a jump should give only the 85%% note: %q", l)
	}
	if got := tr.Line(at(72)); got != "" {
		t.Fatalf("lower levels are spent after a jump: %q", got)
	}
}

func TestMeter_CustomLevelsAndForgetTip(t *testing.T) {
	tr := Tracker{Levels: [3]int{40, 60, 78}, Forget: true}
	if l := tr.Line(at(41)); !strings.Contains(l, "forget") {
		t.Fatalf("custom first level with forget tip: %q", l)
	}
	if l := tr.Line(at(79)); !strings.Contains(l, "shortened soon") {
		t.Fatalf("custom last level: %q", l)
	}
}

func TestMeter_TurnsLeftWarning(t *testing.T) {
	var tr Tracker
	s := Stats{MaxTurns: 40}
	for turn := 1; turn <= 35; turn++ {
		s.Turns = turn
		if got := tr.Line(s); got != "" {
			t.Fatalf("turn %d: too early to warn: %q", turn, got)
		}
	}
	s.Turns = 37
	if got := tr.Line(s); !strings.Contains(got, "3 of 40 turns left") {
		t.Fatalf("turns warning missing: %q", got)
	}
	s.Turns = 38
	if got := tr.Line(s); got != "" {
		t.Fatalf("turns warning said twice: %q", got)
	}
	// A new run: the count goes back down, so the warning re-arms.
	s.Turns = 1
	tr.Line(s)
	s.Turns = 38
	if got := tr.Line(s); !strings.Contains(got, "2 of 40") {
		t.Fatalf("turns warning should re-arm on a new run: %q", got)
	}
}

func TestMeter_BothNotesOnOneLine(t *testing.T) {
	var tr Tracker
	got := tr.Line(Stats{ContextUsed: 71000, ContextMax: 100000, Turns: 9, MaxTurns: 10})
	if strings.Count(got, "[meter]") != 1 || strings.Contains(got, "\n") || !strings.Contains(got, "turns left") || !strings.Contains(got, "71%") {
		t.Fatalf("want one line with both notes: %q", got)
	}
}

func TestMeter_Full(t *testing.T) {
	got := Full(Stats{ContextUsed: 23456, ContextMax: 32768, PromptTokens: 120000, CachedTokens: 90000, CompletionTokens: 4321,
		Cost: 0.0123, Elapsed: 192 * time.Second, Turns: 12, MaxTurns: 40})
	for _, want := range []string{"23,456 of 32,768", "71%", "cached 90,000, 75%", "out 4,321", "$0.0123", "3m12s", "12 of 40"} {
		if !strings.Contains(got, want) {
			t.Errorf("Full lacks %q:\n%s", want, got)
		}
	}
	if got := Full(Stats{}); !strings.Contains(got, "none reported") {
		t.Errorf("Full with nothing known:\n%s", got)
	}
}

// history builds: system, user, then n rounds of assistant call + tool result, then a final user message.
func history(sizes ...int) []llm.Message {
	msgs := []llm.Message{{Role: "system", Content: "sys"}, {Role: "user", Content: "please look at the logs " + strings.Repeat("u", 500)}}
	for i, n := range sizes {
		id := "call_" + string(rune('a'+i))
		c := llm.ToolCall{ID: id, Type: "function"}
		c.Function.Name = "bash"
		c.Function.Arguments = `{"command":"cat /var/log/file` + string(rune('a'+i)) + `.log"}`
		msgs = append(msgs,
			llm.Message{Role: "assistant", ToolCalls: []llm.ToolCall{c}},
			llm.Message{Role: "tool", ToolCallID: id, Content: strings.Repeat("x", n)})
	}
	return append(msgs, llm.Message{Role: "user", Content: "and now?"})
}

func pairingOK(t *testing.T, msgs []llm.Message) {
	t.Helper()
	for i, m := range msgs {
		for j, c := range m.ToolCalls {
			k := i + 1 + j
			if k >= len(msgs) || msgs[k].Role != "tool" || msgs[k].ToolCallID != c.ID {
				t.Fatalf("tool call %s at %d lost its result", c.ID, i)
			}
		}
	}
}

func TestMeter_PruneKeepsPairing(t *testing.T) {
	in := history(5000, 3000, 4000)
	before := in[3].Content
	out, freed := Prune(in, []string{"call_a", "call_b"}, 3)
	if len(out) != len(in) {
		t.Fatalf("Prune must not remove messages: %d -> %d", len(in), len(out))
	}
	pairingOK(t, out)
	if !strings.HasPrefix(out[3].Content, "[dropped by the model to save room: bash cat /var/log/filea.log; use recall") {
		t.Fatalf("stub: %q", out[3].Content)
	}
	if freed != 5000+3000-len(out[3].Content)-len(out[5].Content) {
		t.Fatalf("freed %d does not add up", freed)
	}
	if in[3].Content != before {
		t.Fatal("Prune changed the caller's slice")
	}
}

func TestMeter_PruneRefusesRecentAndNonTool(t *testing.T) {
	in := history(5000, 5000)
	// The last 3 messages (assistant call_b, its result, the user) are protected.
	out, freed := Prune(in, []string{"call_b"}, 3)
	if freed != 0 || out[5].Content != in[5].Content {
		t.Fatalf("a recent result was dropped: freed %d", freed)
	}
	// Ids that name no tool result, and empty ids, do nothing; system and user stay.
	out, freed = Prune(in, []string{"", "sys", "nope"}, 0)
	if freed != 0 || out[0].Content != "sys" || out[1].Content != in[1].Content {
		t.Fatalf("non-tool messages touched: freed %d", freed)
	}
	// A result shorter than its stub is left alone.
	small := history(20)
	if _, freed := Prune(small, []string{"call_a"}, 0); freed != 0 {
		t.Fatalf("a tiny result was replaced by a longer stub: freed %d", freed)
	}
}

func TestMeter_PruneIsIdempotent(t *testing.T) {
	in := history(5000, 5000, 5000)
	once, f1 := Prune(in, []string{"call_a"}, 2)
	twice, f2 := Prune(once, []string{"call_a"}, 2)
	if f1 == 0 || f2 != 0 || twice[3].Content != once[3].Content {
		t.Fatalf("second prune should free nothing: %d then %d", f1, f2)
	}
}

func TestMeter_CandidatesSortedBySize(t *testing.T) {
	in := history(2000, 9000, 4000, 100, 7000)
	got := Candidates(in, 3, 500)
	lines := strings.Split(got, "\n")[1:]
	// call_e is in the protected tail; call_d is under minChars.
	want := []string{"call_b", "call_c", "call_a"}
	if len(lines) != len(want) {
		t.Fatalf("want %d candidates:\n%s", len(want), got)
	}
	for i, id := range want {
		if !strings.HasPrefix(lines[i], id+"  bash  ") {
			t.Fatalf("line %d should be %s:\n%s", i, id, got)
		}
	}
	if !strings.Contains(lines[0], "9,000 chars") || !strings.Contains(lines[0], `"`+strings.Repeat("x", 80)+`…"`) {
		t.Fatalf("size or start missing: %s", lines[0])
	}
	pruned, _ := Prune(in, []string{"call_b"}, 3)
	if strings.Contains(Candidates(pruned, 3, 500), "call_b") {
		t.Fatal("a dropped result is listed again")
	}
	if got := Candidates(history(10), 0, 500); !strings.HasPrefix(got, "No old tool results") {
		t.Fatalf("empty list: %q", got)
	}
}

func TestMeter_SmallCostsAreNotShownAsZero(t *testing.T) {
	if got := Money(0.00004); got != "$0.000040" {
		t.Fatal(got)
	}
	if got := Money(0.0123); got != "$0.0123" {
		t.Fatal(got)
	}
	if got := Money(0); got != "$0.0000" {
		t.Fatal(got)
	}
}
