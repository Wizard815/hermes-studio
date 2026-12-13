package compactor

import (
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
	"unicode"
)

// RecallOptions tune Recall.
type RecallOptions struct {
	Page    int // from 1; 0 means 1
	PerPage int // 0 means 5
}

// entryText is everything searchable in an entry: its text and its calls.
func entryText(e Entry) string {
	if len(e.Calls) == 0 {
		return e.Text
	}
	var b strings.Builder
	b.WriteString(e.Text)
	for _, c := range e.Calls {
		b.WriteString("\ncall " + c.Name + " " + c.Args)
	}
	return b.String()
}

func label(e Entry) string {
	s := fmt.Sprintf("#%d %s", e.Index, e.Role)
	switch {
	case e.Tool != "":
		s += " (" + e.Tool + ")"
	case len(e.Calls) > 0:
		names := make([]string, len(e.Calls))
		for i, c := range e.Calls {
			names[i] = c.Name
		}
		s += " (calls " + strings.Join(names, ", ") + ")"
	}
	return s
}

// tokens splits text into lower-case words; a camelCase or snake_case word
// also yields its parts, so "invoice" finds TestInvoiceRounding.
func tokens(s string) []string {
	var out []string
	for _, w := range strings.FieldsFunc(s, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '_'
	}) {
		lw := strings.ToLower(w)
		out = append(out, lw)
		parts := splitWord(w)
		if len(parts) > 1 {
			for _, p := range parts {
				out = append(out, strings.ToLower(p))
			}
		}
	}
	return out
}

func splitWord(w string) []string {
	var parts []string
	rs := []rune(w)
	start := 0
	for i := 1; i <= len(rs); i++ {
		if i == len(rs) || rs[i] == '_' ||
			(unicode.IsUpper(rs[i]) && unicode.IsLower(rs[i-1])) ||
			(unicode.IsDigit(rs[i]) != unicode.IsDigit(rs[i-1])) {
			if p := strings.Trim(string(rs[start:i]), "_"); p != "" {
				parts = append(parts, p)
			}
			start = i
		}
	}
	return parts
}

type hit struct {
	i     int // position in entries
	score float64
	at    int // byte offset of the best match, for the snippet
	n     int // length of that match
}

// Recall searches the archive. Words are ORed and ranked by BM25 (rare
// words weigh more); a query written /like this/ is a case-insensitive
// regular expression. An empty query lists the latest 20 entries.
func Recall(entries []Entry, query string, opt RecallOptions) string {
	if len(entries) == 0 {
		return "The archive is empty: nothing from this chat has been folded away yet."
	}
	query = strings.TrimSpace(query)
	if query == "" {
		from := max(len(entries)-20, 0)
		var b strings.Builder
		fmt.Fprintf(&b, "Latest %d of %d archived entries. Search with query, open with expand.\n", len(entries)-from, len(entries))
		for _, e := range entries[from:] {
			b.WriteString(label(e) + ": " + quote(entryText(e), 120) + "\n")
		}
		return strings.TrimRight(b.String(), "\n")
	}
	per := opt.PerPage
	if per <= 0 {
		per = 5
	}
	page := max(opt.Page, 1)

	var hits []hit
	if len(query) > 2 && strings.HasPrefix(query, "/") && strings.HasSuffix(query, "/") {
		re, err := regexp.Compile("(?i)" + query[1:len(query)-1])
		if err != nil {
			return fmt.Sprintf("That pattern isn't a valid regular expression (%v). Fix it, or search plain words without the slashes.", err)
		}
		for i, e := range entries {
			text := entryText(e)
			locs := re.FindAllStringIndex(text, 50)
			if len(locs) == 0 {
				continue
			}
			hits = append(hits, hit{i: i, score: float64(len(locs)), at: locs[0][0], n: locs[0][1] - locs[0][0]})
		}
	} else {
		hits = bm25(entries, tokens(query))
	}
	// Best first; on a tie the newer entry wins (it is likelier current).
	sort.SliceStable(hits, func(a, b int) bool {
		if hits[a].score != hits[b].score {
			return hits[a].score > hits[b].score
		}
		return hits[a].i > hits[b].i
	})
	if len(hits) == 0 {
		return fmt.Sprintf("No archived entry matches %q. Try other words, fewer words, or a /regex/.", query)
	}
	pages := (len(hits) + per - 1) / per
	if page > pages {
		return fmt.Sprintf("%d hits for %q fit on %d page(s); page %d is past the end.", len(hits), query, pages, page)
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%d hits for %q, page %d of %d (best first).\n", len(hits), query, page, pages)
	for _, h := range hits[(page-1)*per : min(page*per, len(hits))] {
		e := entries[h.i]
		b.WriteString(label(e) + ": " + snippet(entryText(e), h.at, h.n) + "\n")
	}
	if page < pages {
		fmt.Fprintf(&b, "More: page %d. ", page+1)
	}
	b.WriteString("Full text: expand with the # numbers.")
	return b.String()
}

func bm25(entries []Entry, q []string) []hit {
	if len(q) == 0 {
		return nil
	}
	uniq := map[string]bool{}
	var terms []string
	for _, t := range q {
		if !uniq[t] {
			uniq[t] = true
			terms = append(terms, t)
		}
	}
	type doc struct {
		tf  map[string]int
		len int
	}
	docs := make([]doc, len(entries))
	df := map[string]int{}
	total := 0
	for i, e := range entries {
		toks := tokens(entryText(e))
		tf := map[string]int{}
		for _, t := range toks {
			if uniq[t] {
				tf[t]++
			}
		}
		for t := range tf {
			df[t]++
		}
		docs[i] = doc{tf, len(toks)}
		total += len(toks)
	}
	avg := float64(total) / float64(len(entries))
	if avg == 0 {
		avg = 1
	}
	const k1, b = 1.2, 0.75
	N := float64(len(entries))
	var hits []hit
	for i, d := range docs {
		if len(d.tf) == 0 {
			continue
		}
		s := 0.0
		for _, t := range terms {
			f := float64(d.tf[t])
			if f == 0 {
				continue
			}
			idf := math.Log(1 + (N-float64(df[t])+0.5)/(float64(df[t])+0.5))
			s += idf * f * (k1 + 1) / (f + k1*(1-b+b*float64(d.len)/avg))
		}
		// Snippet around the rarest query word this entry has.
		at, n := -1, 0
		low := strings.ToLower(entryText(entries[i]))
		best := math.MaxInt
		for _, t := range terms {
			if d.tf[t] > 0 && df[t] < best {
				if j := strings.Index(low, t); j >= 0 {
					best, at, n = df[t], j, len(t)
				}
			}
		}
		hits = append(hits, hit{i: i, score: s, at: max(at, 0), n: n})
	}
	return hits
}

// snippet is about 240 characters of one-line text around a match.
func snippet(text string, at, n int) string {
	const before, after = 100, 140
	at = min(max(at, 0), len(text))
	start := max(at-before, 0)
	end := min(at+n+after, len(text))
	for start > 0 && start < len(text) && !isRuneStart(text[start]) {
		start--
	}
	for end < len(text) && !isRuneStart(text[end]) {
		end++
	}
	s := squash(text[start:end])
	if start > 0 {
		s = "…" + s
	}
	if end < len(text) {
		s += "…"
	}
	return `"` + strings.ReplaceAll(s, `"`, `'`) + `"`
}

func isRuneStart(c byte) bool { return c&0xC0 != 0x80 }

// Expand gives the full text of the chosen entries, capped at maxChars
// (0 means 20000), in the order asked.
func Expand(entries []Entry, indices []int, maxChars int) string {
	if maxChars <= 0 {
		maxChars = 20000
	}
	if len(indices) == 0 {
		return "Give expand the # numbers of the entries to open."
	}
	byIndex := make(map[int]int, len(entries))
	for i, e := range entries {
		byIndex[e.Index] = i
	}
	var b strings.Builder
	for k, idx := range indices {
		i, ok := byIndex[idx]
		if !ok {
			if len(entries) == 0 {
				fmt.Fprintf(&b, "#%d: not in the archive (it is empty).\n", idx)
			} else {
				fmt.Fprintf(&b, "#%d: not in the archive (it holds #%d to #%d).\n", idx, entries[0].Index, entries[len(entries)-1].Index)
			}
			continue
		}
		e := entries[i]
		var body strings.Builder
		fmt.Fprintf(&body, "=== %s ===\n", label(e))
		if e.Text != "" {
			body.WriteString(e.Text + "\n")
		}
		for _, c := range e.Calls {
			fmt.Fprintf(&body, "call %s %s\n", c.Name, c.Args)
		}
		s := body.String()
		if b.Len()+len(s) > maxChars {
			note := fmt.Sprintf("[cut at %d characters; %d more entries not shown. Ask for fewer at once.]", maxChars, len(indices)-k-1)
			if room := maxChars - b.Len() - len(note) - 1; room > 80 {
				b.WriteString(cutUTF8(s, room) + "\n")
			}
			out := b.String()
			return cutUTF8(out, maxChars-len(note)) + note
		}
		b.WriteString(s)
	}
	return strings.TrimRight(b.String(), "\n")
}
