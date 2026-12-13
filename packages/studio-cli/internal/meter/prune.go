package meter

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
)

// Freehand lets the model rewrite its whole transcript file through bash and
// rolls back when the API refuses it. A small model breaks that easily (lost
// tool pairing, dropped user words), so this is the safe subset: the model
// names old tool results, and only their text is swapped for a stub. The
// message stays, so every assistant tool call keeps its tool reply and
// llama-server's chat templates still accept the history.

// stubPrefix marks a result that was already dropped, so a second drop is a no-op.
const stubPrefix = "[dropped by the model to save room:"

// Prune replaces the content of the named tool results with a one-line stub
// and returns the new history and how many characters were freed. It never
// touches the system message, user or assistant messages, the last keep
// messages, or a result whose stub would be longer than itself. The input
// slice is not changed.
func Prune(msgs []llm.Message, ids []string, keep int) ([]llm.Message, int) {
	out := append([]llm.Message(nil), msgs...)
	want := map[string]bool{}
	for _, id := range ids {
		if id = strings.TrimSpace(id); id != "" {
			want[id] = true
		}
	}
	if len(want) == 0 {
		return out, 0
	}
	freed := 0
	for i := 0; i < oldEnd(out, keep); i++ {
		m := out[i]
		if m.Role != "tool" || !want[m.ToolCallID] {
			continue
		}
		text := m.Text()
		if strings.HasPrefix(text, stubPrefix) {
			continue
		}
		name, args := callFor(out[:i], m.ToolCallID)
		stub := fmt.Sprintf("%s %s %s; use recall to read it again]", stubPrefix, name, args)
		if len(stub) >= len(text) {
			continue
		}
		freed += len(text) - len(stub)
		m.Content, m.Parts = stub, nil
		out[i] = m
	}
	return out, freed
}

// Candidates lists the biggest old tool results the model could drop, biggest
// first, one per line: id, tool, size and the first 80 characters.
func Candidates(msgs []llm.Message, keep int, minChars int) string {
	type cand struct {
		id, name, head string
		size, at       int
	}
	var list []cand
	for i := 0; i < oldEnd(msgs, keep); i++ {
		m := msgs[i]
		if m.Role != "tool" || m.ToolCallID == "" {
			continue
		}
		text := m.Text()
		if len(text) < minChars || strings.HasPrefix(text, stubPrefix) {
			continue
		}
		name, _ := callFor(msgs[:i], m.ToolCallID)
		list = append(list, cand{id: m.ToolCallID, name: name, head: oneLine(text, 80), size: len(text), at: i})
	}
	if len(list) == 0 {
		return "No old tool results are big enough to drop."
	}
	sort.SliceStable(list, func(a, b int) bool { return list[a].size > list[b].size })
	// A short list: a small model chooses better from a few lines than from fifty.
	const most = 15
	var b strings.Builder
	b.WriteString("Old tool results, biggest first (id, tool, size, start):\n")
	for i, c := range list {
		if i == most {
			fmt.Fprintf(&b, "(%d smaller ones not shown)\n", len(list)-most)
			break
		}
		fmt.Fprintf(&b, "%s  %s  %s chars  %q\n", c.id, c.name, comma(c.size), c.head)
	}
	return strings.TrimRight(b.String(), "\n")
}

// oldEnd is the index where the protected tail starts.
func oldEnd(msgs []llm.Message, keep int) int {
	if keep < 0 {
		keep = 0
	}
	n := len(msgs) - keep
	if n < 0 {
		return 0
	}
	return n
}

// callFor finds the tool name and a short form of the arguments for a result.
func callFor(before []llm.Message, id string) (string, string) {
	for i := len(before) - 1; i >= 0; i-- {
		for _, c := range before[i].ToolCalls {
			if c.ID == id {
				return c.Function.Name, shortArgs(c.Function.Arguments)
			}
		}
	}
	return "tool", ""
}

// shortArgs picks the argument that says what the call was about (the command,
// the path...) so the stub reminds the model what it dropped.
func shortArgs(raw string) string {
	var m map[string]any
	if json.Unmarshal([]byte(raw), &m) == nil {
		for _, k := range []string{"command", "cmd", "path", "file", "file_path", "url", "query", "pattern", "name"} {
			if s, ok := m[k].(string); ok && s != "" {
				return oneLine(s, 60)
			}
		}
	}
	if strings.TrimSpace(raw) == "{}" {
		return ""
	}
	return oneLine(raw, 60)
}

// oneLine squeezes text onto one line and clips it to max runes.
func oneLine(s string, max int) string {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	r := []rune(s)
	return string(r[:max]) + "…"
}
