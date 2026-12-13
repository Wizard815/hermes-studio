package loopcut

import (
	"encoding/base64"
	"fmt"
	"math/rand"
	"strings"
	"testing"
	"unicode/utf8"
)

func feedAll(text string, size int) Verdict { return feedOpt(Options{}, text, size) }

func feedOpt(o Options, text string, size int) Verdict {
	d := New(o)
	var v Verdict
	for i := 0; i < len(text); i += size {
		v = d.Feed(text[i:min(len(text), i+size)])
	}
	return v
}

func mustLoop(t *testing.T, name, text string) Verdict {
	t.Helper()
	v := feedAll(text, 7)
	if !v.Loop {
		t.Fatalf("%s: no loop found in %d bytes", name, len(text))
	}
	if v.KeepLen <= 0 || v.KeepLen > len(text) || !utf8.ValidString(text[:v.KeepLen]) {
		t.Fatalf("%s: bad KeepLen %d", name, v.KeepLen)
	}
	return v
}

func mustNotLoop(t *testing.T, name, text string) {
	t.Helper()
	for _, size := range []int{1, 13, 2000} {
		for _, thinking := range []bool{false, true} {
			if thinking && strings.HasPrefix(name, "answer only:") {
				continue
			}
			if v := feedOpt(Options{Thinking: thinking}, text, size); v.Loop {
				t.Fatalf("%s (thinking %v): false alarm (%s) at %d, repeated %q", name, thinking, v.Why, v.KeepLen, v.Repeated)
			}
		}
	}
}

// A long, varied prose paragraph source for "good" text.
func prose(n int) string {
	words := strings.Fields(`the server keeps a small cache of model files and loads the right one when a
		request names it so the first answer is slow and later answers come fast because the weights stay in
		memory until another model needs the room which is why the order of requests matters more than their
		size when the card has little memory left and the queue grows during the evening`)
	r := rand.New(rand.NewSource(int64(n)))
	var b strings.Builder
	for i := 0; b.Len() < n; i++ {
		b.WriteString(words[r.Intn(len(words))])
		switch {
		case i%13 == 12:
			b.WriteString(". ")
		case i%61 == 60:
			b.WriteString(".\n\n")
		default:
			b.WriteByte(' ')
		}
	}
	return b.String()
}

func TestLoopcut_FalseAlarms(t *testing.T) {
	var table strings.Builder
	table.WriteString("func TestParse(t *testing.T) {\n\ttests := []struct {\n\t\tname string\n\t\tin   string\n\t\twant int\n\t}{\n")
	for i := 0; i < 60; i++ {
		fmt.Fprintf(&table, "\t\t{name: \"case %d\", in: \"%d\", want: %d},\n", i, i*3, i*3)
	}
	table.WriteString("\t}\n\tfor _, tt := range tests {\n\t\tif got := Parse(tt.in); got != tt.want {\n\t\t\tt.Errorf(\"%s: got %d\", tt.name, got)\n\t\t}\n\t}\n}\n")

	var tests strings.Builder // many near-identical test funcs, blank lines between
	for i := 0; i < 20; i++ {
		fmt.Fprintf(&tests, "func TestCase%d(t *testing.T) {\n\tif got := Double(%d); got != %d {\n\t\tt.Fatalf(\"got %%d, want %d\", got)\n\t}\n}\n\n", i, i, 2*i, 2*i)
	}

	var errs strings.Builder // the same error check, many times, as Go has it
	for i := 0; i < 30; i++ {
		fmt.Fprintf(&errs, "\tv%d, err := step%d(ctx)\n\tif err != nil {\n\t\treturn fmt.Errorf(\"step %d: %%w\", err)\n\t}\n", i, i, i)
	}

	var js strings.Builder
	js.WriteString("[\n")
	for i := 0; i < 200; i++ {
		fmt.Fprintf(&js, "  {\"id\": %d, \"name\": \"item-%d\", \"active\": true, \"tags\": [\"a\", \"b\"]},\n", i, i)
	}
	js.WriteString("]\n")

	var csv strings.Builder
	csv.WriteString("date,host,cpu,mem\n")
	for i := 0; i < 300; i++ {
		fmt.Fprintf(&csv, "2026-12-%02d,node%d,%d.%d,%d\n", i%28+1, i%4, i%100, i%10, 1000+i*7)
	}

	braces := "func a() {\n\tif x {\n\t\tfor {\n\t\t\tswitch {\n\t\t\tcase y:\n\t\t\t\tz()\n\t\t\t}\n\t\t}\n\t}\n}\n}\n}\n}\n}\n}\n}\n"

	imports := "import (\n\t\"context\"\n\t\"encoding/json\"\n\t\"errors\"\n\t\"fmt\"\n\t\"io\"\n\t\"net/http\"\n\t\"os\"\n\t\"path/filepath\"\n\t\"sort\"\n\t\"strings\"\n\t\"sync\"\n\t\"time\"\n)\n"

	var md strings.Builder
	md.WriteString("| Model | Size | Speed | Notes |\n|---|---|---|---|\n")
	for i := 0; i < 40; i++ {
		fmt.Fprintf(&md, "| qwen-%d | %dB | %d tok/s | runs on the card |\n", i, i+1, 90-i)
	}

	var bullets strings.Builder
	for i := 0; i < 30; i++ {
		fmt.Fprintf(&bullets, "- **Step %d:** run the check for package number %d and write down what it says\n\n", i, i)
	}

	var plan strings.Builder
	for i, s := range []string{"Read the config file", "Find where the port is set", "Change the port", "Run the tests", "Start the server", "Check the logs", "Write the notes", "Tell Wizard"} {
		fmt.Fprintf(&plan, "%d. %s.\n", i+1, s)
	}

	var logs strings.Builder
	for i := 0; i < 400; i++ {
		fmt.Fprintf(&logs, "2026-12-13T10:%02d:%02d INFO worker: processed batch %d in %d ms\n", i/60, i%60, i, 100+i%37)
	}

	rules := "Title\n" + strings.Repeat("-", 120) + "\n\nText under it.\n\n" + strings.Repeat("=", 200) + "\n" + strings.Repeat("~", 80) + "\n"

	poem := `The river runs past the mill at night,
the miller sleeps with the lamp alight.

Oh carry me down, oh carry me home,
over the water and over the foam.

The wheel goes round and the stones go grind,
the flour falls soft as the weather's kind.

Oh carry me down, oh carry me home,
over the water and over the foam.

`

	raw := make([]byte, 6000)
	rand.New(rand.NewSource(1)).Read(raw)
	b64 := base64.StdEncoding.EncodeToString(raw)

	var stanzas strings.Builder // a long plan where each step shares a frame
	for i := 0; i < 12; i++ {
		fmt.Fprintf(&stanzas, "Next I will open file number %d, read its header and check that the version field is set to the release we expect, then note the result.\n\n", i)
	}

	cases := map[string]string{
		"go table test":     table.String(),
		"go test funcs":     tests.String(),
		"go error checks":   errs.String(),
		"json array":        js.String(),
		"csv":               csv.String(),
		"closing braces":    braces,
		"import block":      imports,
		"markdown table":    md.String(),
		"bullet list":       bullets.String(),
		"numbered plan":     plan.String(),
		"log lines":         logs.String(),
		"ascii rules":       rules,
		"poem with refrain": poem,
		"base64":            b64,
		"prose":             prose(20000),
		// In thinking, paragraphs that differ only by a number are restatements.
		"answer only: framed steps": stanzas.String(),
		"fenced code":               "```go\n" + tests.String() + "```\n",
	}
	for name, text := range cases {
		mustNotLoop(t, name, text)
	}
}

func TestLoopcut_SameSentenceSixTimes(t *testing.T) {
	s := "I should check the config file again. "
	good := "Let me look at the problem first. "
	if v := feedAll(good+strings.Repeat(s, 5), 3); v.Loop {
		t.Fatalf("5 copies already a loop: %s", v.Why)
	}
	text := good + strings.Repeat(s, 6) + "x"
	v := mustLoop(t, "sentence", text)
	if want := len(good) + len(s); v.KeepLen != want {
		t.Fatalf("KeepLen %d, want %d (after the first copy)", v.KeepLen, want)
	}
	if !strings.Contains(v.Repeated, "check the config") {
		t.Fatalf("Repeated %q", v.Repeated)
	}
	// One per line counts too.
	mustLoop(t, "lines", strings.Repeat("Checking whether the server is up\n", 7))
}

func TestLoopcut_SameParagraphThreeTimes(t *testing.T) {
	p := "The port is set in config.yaml under server.port, and the default there is 8080, which clashes with the proxy.\n\n"
	head := prose(600) + "\n\n"
	if v := feedAll(head+p+p, 5); v.Loop {
		t.Fatalf("two copies already a loop: %s", v.Why)
	}
	v := mustLoop(t, "paragraph", head+p+p+p)
	if want := len(head) + len(p); v.KeepLen != want {
		t.Fatalf("KeepLen %d, want %d", v.KeepLen, want)
	}
	if !strings.HasPrefix(v.Repeated, "The port is set") {
		t.Fatalf("Repeated %q", v.Repeated)
	}
}

func TestLoopcut_TwoParagraphCycle(t *testing.T) {
	a := "Maybe the cache is stale, so the old model answers instead of the new one we just loaded.\n\n"
	b := "But the logs show the new model loading fine, so the cache cannot be the problem here.\n\n"
	v := mustLoop(t, "A-B-A-B", a+b+a+b)
	if v.KeepLen != len(a+b) {
		t.Fatalf("KeepLen %d, want %d", v.KeepLen, len(a+b))
	}
}

func TestLoopcut_NearIdenticalThinking(t *testing.T) {
	var b strings.Builder
	b.WriteString("We need the smallest n such that the sum is above 100.\n\n")
	swaps := []string{"carefully", "again", "carefully", "slowly", "again"}
	for i := 0; i < 5; i++ {
		fmt.Fprintf(&b, "Wait, let me reconsider this %s. If n is %d then the sum of the first n odd numbers is n squared, which is %d, so we need to check whether that is above one hundred or not before we go on.\n\n", swaps[i], 9+i, (9+i)*(9+i))
	}
	if v := feedAll(b.String(), 9); v.Loop {
		t.Fatalf("answer stream: changing numbers are content there, got %s", v.Why)
	}
	// One swapped word is still a repeat in an answer.
	p := "The fix is to raise the limit in the config file and restart the service so the new value is read at start.\n\n"
	q := strings.Replace(p, "restart", "reload", 1)
	mustLoop(t, "answer near-dup", p+q+p+q)
	v := feedOpt(Options{Thinking: true}, b.String(), 9)
	if !v.Loop {
		t.Fatal("thinking stream: near-identical restatements not caught")
	}
	if !strings.HasPrefix(v.Repeated, "Wait, let me reconsider") {
		t.Fatalf("Repeated %q", v.Repeated)
	}
	if !strings.HasSuffix(b.String()[:v.KeepLen], "or not before we go on.\n\n") {
		t.Fatalf("cut in the wrong place: %q", b.String()[v.KeepLen-40:v.KeepLen])
	}
}

func TestLoopcut_ShortRuns(t *testing.T) {
	head := "So the answer is "
	v := mustLoop(t, "the the", head+strings.Repeat("the ", 300))
	// The run starts at the space before the first "the".
	if v.KeepLen != len(head)+3 || v.Repeated != " the" {
		t.Fatalf("KeepLen %d Repeated %q", v.KeepLen, v.Repeated)
	}
	mustLoop(t, "newlines", "Done."+strings.Repeat("\n", 400))
	mustLoop(t, "phrase", "ok "+strings.Repeat("and then, ", 60))
	mustLoop(t, "unicode", "Ergebnis: "+strings.Repeat("ü", 300))
	mustNotLoop(t, "spaces in a layout", "a"+strings.Repeat(" ", 300)+"b")
}

func TestLoopcut_DegeneratesAfterGoodText(t *testing.T) {
	good := prose(2000)
	good = good[:strings.LastIndex(good, ". ")+2]
	bad := "Therefore the final answer is the second option. "
	v := mustLoop(t, "late loop", good+strings.Repeat(bad, 10))
	if v.KeepLen != len(good)+len(bad) {
		t.Fatalf("KeepLen %d, want %d", v.KeepLen, len(good)+len(bad))
	}
}

// The verdict must not depend on how the stream was cut into pieces.
func TestLoopcut_ChunkingDoesNotMatter(t *testing.T) {
	texts := []string{
		prose(3000) + strings.Repeat("I will check it now. ", 8),
		prose(1000) + "\n\n" + strings.Repeat("Same paragraph here, said once more with feeling and some more words.\n\n", 4),
		"x" + strings.Repeat("na ", 200),
		prose(5000),
		"Größe: " + strings.Repeat("äö ", 200),
	}
	r := rand.New(rand.NewSource(42))
	for i, text := range texts {
		want := feedAll(text, len(text))
		for trial := 0; trial < 30; trial++ {
			d := New(Options{})
			var got Verdict
			for p := 0; p < len(text); {
				n := 1 + r.Intn(2000)
				if r.Intn(3) == 0 {
					n = 1 + r.Intn(4)
				}
				got = d.Feed(text[p:min(len(text), p+n)])
				p += n
			}
			if got != want {
				t.Fatalf("text %d: chunked %+v, whole %+v", i, got, want)
			}
		}
	}
}

func TestLoopcut_StickyUntilReset(t *testing.T) {
	d := New(Options{})
	v := d.Feed(strings.Repeat("loop ", 200))
	if !v.Loop {
		t.Fatal("no loop")
	}
	if d.Feed("fresh text").KeepLen != v.KeepLen {
		t.Fatal("verdict moved after a loop")
	}
	d.Reset()
	if d.Feed("fresh text. ").Loop {
		t.Fatal("Reset kept the loop")
	}
}

func TestLoopcut_Nudge(t *testing.T) {
	v := feedAll(strings.Repeat("Hmm, let me think about this again.\n", 8), 4)
	th, an := Nudge(v, true), Nudge(v, false)
	for _, s := range []string{th, an} {
		if !strings.Contains(s, "Do not repeat it") || !strings.Contains(s, "let me think about this again") || strings.Contains(s, "\n") || len(s) > 400 {
			t.Fatalf("nudge %q", s)
		}
	}
	if !strings.Contains(th, "next step") || !strings.Contains(an, "conclusion") {
		t.Fatalf("nudges %q / %q", th, an)
	}
	if GiveUp(v) == "" {
		t.Fatal("no give-up note")
	}
}

func TestLoopcut_SameToolCall(t *testing.T) {
	var c CallTracker
	if c.Add("bash", `{"command":"ls"}`, "a b") || c.Add("bash", `{ "command": "ls" }`, "a b") {
		t.Fatal("fired too early")
	}
	if !c.Add("bash", `{"command":"ls"}`, "a b") {
		t.Fatal("third identical call not caught (spacing must not matter)")
	}
	c.Reset()
	c.Add("bash", `{"command":"ls"}`, "a b")
	c.Add("bash", `{"command":"ls"}`, "a b c") // the result changed: progress
	if c.Add("bash", `{"command":"ls"}`, "a b c") {
		t.Fatal("a changed result must restart the count")
	}
	k := CallKey("read", `{"path":"x","n":1}`, "r")
	if CallKey("read", `{"n":1,"path":"x"}`, "r") != k {
		t.Fatal("key order changed the key")
	}
	if !SameCall([]string{"o", k, k}, k, 3) || SameCall([]string{k, "o", k}, k, 3) || SameCall(nil, k, 1) {
		t.Fatal("SameCall")
	}
}

func BenchmarkLoopcut_Feed(b *testing.B) {
	text := prose(1 << 16)
	pieces := []string{}
	for i := 0; i < len(text); i += 6 {
		pieces = append(pieces, text[i:min(len(text), i+6)])
	}
	b.SetBytes(int64(len(text)))
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		d := New(Options{})
		for _, p := range pieces {
			if d.Feed(p).Loop {
				b.Fatal("false alarm in benchmark text")
			}
		}
	}
	b.ReportMetric(float64(b.Elapsed().Nanoseconds())/float64(b.N*len(text)), "ns/char")
}

func TestLoopcut_SameCallAgainLaterIsCountedWhateverItTook(t *testing.T) {
	var c CallTracker
	if n := c.Again("bash", `{"command":"wc -l a"}`, "7 a\n[exit 0 · 100ms]"); n != 0 {
		t.Fatal(n)
	}
	c.Again("bash", `{"command":"ls"}`, "a\n[exit 0 · 0s]")
	if n := c.Again("bash", `{"command": "wc -l a"}`, "7 a\n[exit 0 · 200ms]"); n != 1 {
		t.Fatalf("the same call with another duration must count as the same: %d", n)
	}
	if n := c.Again("bash", `{"command":"wc -l a"}`, "9 a\n[exit 0 · 100ms]"); n != 0 {
		t.Fatal("another result is another call")
	}
	c.Reset()
	if n := c.Again("bash", `{"command":"wc -l a"}`, "7 a\n[exit 0 · 1m2s]"); n != 0 {
		t.Fatal("Reset must forget")
	}
}
