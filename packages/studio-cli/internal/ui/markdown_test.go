package ui

import (
	"strings"
	"testing"
)

func testMD() *mdStream {
	return newMD(mdStyle{
		Head: func(s string) string { return "<h>" + s + "</h>" },
		Code: func(s string) string { return "<c>" + s + "</c>" },
		Dim:  func(s string) string { return "<d>" + s + "</d>" },
	}, func() int { return 80 })
}

// feedIn sends text in pieces of n bytes, the way a stream arrives.
func feedIn(m *mdStream, text string, n int) string {
	var out strings.Builder
	for len(text) > 0 {
		k := n
		if k > len(text) {
			k = len(text)
		}
		out.WriteString(m.Feed(text[:k]))
		text = text[k:]
	}
	out.WriteString(m.Flush())
	return out.String()
}

func TestMarkdown_SameResultHoweverItIsCut(t *testing.T) {
	text := "# Plan for the *garage*\n\nPlain words first, then **bold** and `code_here` and a [link](http://x/y).\n\n- [ ] one\n- [x] two with `ls -la`\n1. first\n\n> quoted _words_\n\n```go\nfunc main() {\n\tfmt.Println(\"**not bold**\")\n}\n```\n\n| Name | Port |\n|---|---|\n| workshop | 8175 |\n| radio | 8170 |\n\nsnake_case_name stays, 2 * 3 * 4 stays.\n---\nlast line without a break"
	want := feedIn(testMD(), text, len(text))
	for _, n := range []int{1, 2, 3, 7, 16} {
		if got := feedIn(testMD(), text, n); got != want {
			t.Fatalf("pieces of %d differ:\n%q\nwant\n%q", n, got, want)
		}
	}
	for _, has := range []string{
		"<h>Plan for the garage</h>",
		"Plain words first, then " + sgrBold + "bold" + sgrBoldOff + " and <c>code_here</c> and a " + sgrUnder + "link" + sgrUnderOff + " <d>(http://x/y)</d>.",
		"☐ one", "☑ two with <c>ls -la</c>", "1. first",
		"<d>▌ </d>quoted " + sgrItalic + "words" + sgrItalicOff,
		"<d>┌ go</d>\n<d>│ </d>func main() {\n<d>│ </d>\tfmt.Println(\"**not bold**\")\n<d>│ </d>}\n",
		sgrBold + "Name" + sgrBoldOff + "    <d> │ </d>" + sgrBold + "Port" + sgrBoldOff,
		"workshop<d> │ </d>8175", "radio   <d> │ </d>8170",
		"snake_case_name stays, 2 * 3 * 4 stays.",
		"last line without a break",
	} {
		if !strings.Contains(want, has) {
			t.Errorf("missing %q in\n%s", has, want)
		}
	}
	if strings.Contains(want, "```") || strings.Contains(want, "|---") {
		t.Errorf("marks left on the screen:\n%s", want)
	}
	if strings.HasSuffix(want, "\n") {
		t.Errorf("a line break was added at the end: %q", want[len(want)-20:])
	}
}

func TestMarkdown_PlainWordsAreNotHeld(t *testing.T) {
	m := testMD()
	if got := m.Feed("The door is "); got != "The door is " {
		t.Fatalf("plain words were held: %q", got)
	}
	if got := m.Feed("**open"); got != "" {
		t.Fatalf("an open mark was printed early: %q", got)
	}
	if got := m.Feed("** now\n"); got != sgrBold+"open"+sgrBoldOff+" now\n" {
		t.Fatalf("%q", got)
	}
	// Code streams too, a character at a time.
	m.Feed("```\n")
	if got := m.Feed("ec"); got != "<d>│ </d>ec" {
		t.Fatalf("code was held: %q", got)
	}
}

func TestMarkdown_NothingIsLost(t *testing.T) {
	// Marks that open and never close, a table cut short, a fence never closed: every word still shows.
	for _, text := range []string{"a **b", "a `b", "[not a link](", "| a | b |", "```\ncode", "* ", "#", "~~x", "1.", "> ", "  - item", "a_b_c *d"} {
		got := sgrAny.ReplaceAllString(feedIn(testMD(), text, 1), "")
		for _, word := range strings.Fields(strings.NewReplacer("`", " ", "|", " ", "*", " ", "#", " ", ">", " ", "-", " ", "~", " ").Replace(text)) {
			if !strings.Contains(got, word) {
				t.Errorf("%q lost %q: %q", text, word, got)
			}
		}
	}
	// A table too wide for the screen is shown as written.
	m := newMD(mdStyle{Head: same, Code: same, Dim: same}, func() int { return 10 })
	if got := m.Feed("| a long cell | another long cell |\n|---|---|\n") + m.Flush(); !strings.Contains(got, "| a long cell | another long cell |") {
		t.Errorf("wide table: %q", got)
	}
}
