package ui

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// mdStream turns the model's Markdown into terminal text while it streams.
//
// It never moves the cursor back: plain words are passed on the moment they
// arrive, and from the first Markdown mark on a line the rest of that line is
// held until the line ends, then printed styled. So the screen can't be
// garbled by a wrapped line or a wide character, and a reply is at most one
// line behind.
type mdStream struct {
	st    mdStyle
	width func() int

	line    strings.Builder // the part of the current line that is held
	sent    int             // bytes of the current line already printed
	holding bool            // the rest of the line is held
	atStart bool            // nothing but spaces seen on this line yet
	fence   bool            // inside a ``` block
	gutter  bool            // this code line's gutter is printed
	table   []string        // table rows waiting for the table to end
}

// mdStyle is the handful of looks the renderer needs; each wraps text in SGR codes.
type mdStyle struct {
	Head, Code, Dim func(string) string
}

func newMD(st mdStyle, width func() int) *mdStream {
	return &mdStream{st: st, width: width, atStart: true}
}

const (
	sgrBold, sgrBoldOff     = "\x1b[1m", "\x1b[22m"
	sgrItalic, sgrItalicOff = "\x1b[3m", "\x1b[23m"
	sgrUnder, sgrUnderOff   = "\x1b[4m", "\x1b[24m"
	sgrStrike, sgrStrikeOff = "\x1b[9m", "\x1b[29m"
)

// blockStart says whether a line that begins with c may be a block (heading,
// list, quote, table, rule, fence), so the whole line is held.
func blockStart(c byte) bool {
	return strings.IndexByte("#-*+>|`=~_", c) >= 0 || (c >= '0' && c <= '9')
}

// inlineMark says whether c may open inline styling.
func inlineMark(c byte) bool { return c == '*' || c == '`' || c == '[' || c == '~' || c == '_' }

// Feed takes the next piece of the reply and returns what to print now.
func (m *mdStream) Feed(s string) string {
	var out strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == '\r' {
			continue
		}
		if c == '\n' {
			out.WriteString(m.endLine())
			continue
		}
		if m.fence {
			// Code is shown as it comes, behind a gutter. Only a line that may close the block is held.
			if m.atStart && (c == ' ' || c == '`') {
				m.line.WriteByte(c)
				m.holding = m.holding || c == '`'
				continue
			}
			if m.holding {
				m.line.WriteByte(c)
				continue
			}
			if !m.gutter {
				out.WriteString(m.st.Dim("│ "))
				m.gutter = true
			}
			if m.atStart {
				out.WriteString(m.line.String())
				m.line.Reset()
				m.atStart = false
			}
			out.WriteByte(c)
			m.sent++
			continue
		}
		if m.holding {
			m.line.WriteByte(c)
			continue
		}
		if m.atStart {
			if c == ' ' || c == '\t' {
				m.line.WriteByte(c)
				continue
			}
			m.atStart = false
			if blockStart(c) {
				m.holding = true
				m.line.WriteByte(c)
				continue
			}
			out.WriteString(m.flushTable())
			out.WriteString(m.line.String())
			m.sent += m.line.Len()
			m.line.Reset()
		}
		if inlineMark(c) {
			m.holding = true
			m.line.WriteByte(c)
			continue
		}
		out.WriteByte(c)
		m.sent++
	}
	return out.String()
}

// endLine finishes the current line.
func (m *mdStream) endLine() string {
	held, sent := m.line.String(), m.sent
	m.line.Reset()
	wasGutter := m.gutter
	m.sent, m.holding, m.atStart, m.gutter = 0, false, true, false
	trimmed := strings.TrimSpace(held)
	if m.fence {
		if sent == 0 && strings.HasPrefix(trimmed, "```") && strings.Trim(trimmed, "`") == "" {
			m.fence = false
			return ""
		}
		if !wasGutter {
			return m.st.Dim("│ ") + held + "\n"
		}
		return held + "\n"
	}
	if sent > 0 {
		// The line began as plain words; the held rest only has inline marks.
		return m.inline(held) + "\n"
	}
	if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
		m.fence = true
		pre := m.flushTable()
		if lang := strings.Trim(trimmed, "`~ "); lang != "" {
			return pre + m.st.Dim("┌ "+lang) + "\n"
		}
		return pre
	}
	if strings.HasPrefix(trimmed, "|") {
		m.table = append(m.table, trimmed)
		return ""
	}
	return m.flushTable() + m.block(held) + "\n"
}

// Flush ends the reply: whatever is held is printed.
func (m *mdStream) Flush() string {
	var out strings.Builder
	if m.line.Len() > 0 || m.sent > 0 {
		held := m.line.String()
		line := m.endLine()
		if m.fence && strings.TrimSpace(held) == "" {
			line = ""
		}
		// A reply that ends without a line break: no extra one is added.
		out.WriteString(strings.TrimSuffix(line, "\n"))
	}
	if t := m.flushTable(); t != "" {
		s := out.String()
		out.Reset()
		out.WriteString(t)
		out.WriteString(s)
	}
	m.fence, m.atStart = false, true
	return out.String()
}

var (
	mdHeading = regexp.MustCompile(`^(#{1,6})\s+(.*?)\s*#*$`)
	mdBullet  = regexp.MustCompile(`^(\s*)[-*+]\s+(\[[ xX]\]\s+)?(.*)$`)
	mdNumber  = regexp.MustCompile(`^(\s*)(\d{1,3})[.)]\s+(.*)$`)
	mdRule    = regexp.MustCompile(`^\s*([-*_=])(\s*[-*_=]){2,}\s*$`)
	mdQuote   = regexp.MustCompile(`^\s*>\s?(.*)$`)
	mdBold    = regexp.MustCompile(`\*\*([^\s*](?:[^*]*[^\s*])?)\*\*|__([^\s_](?:[^_]*[^\s_])?)__`)
	mdItalic  = regexp.MustCompile(`(^|[^\w*])\*([^\s*](?:[^*]*[^\s*])?)\*($|[^\w*])|(^|[^\w_])_([^\s_](?:[^_]*[^\s_])?)_($|[^\w_])`)
	mdStrike  = regexp.MustCompile(`~~([^~]+)~~`)
	mdLink    = regexp.MustCompile(`\[([^\]\n]+)\]\(([^)\s]+)\)`)
	mdAlign   = regexp.MustCompile(`^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$`)
	sgrAny    = regexp.MustCompile("\x1b\\[[0-9;]*m")
)

// block renders one whole line.
func (m *mdStream) block(line string) string {
	if strings.TrimSpace(line) == "" {
		return line
	}
	if mdRule.MatchString(line) && !mdBullet.MatchString(line) {
		w := m.width() - 1
		if w > 60 || w < 8 {
			w = 60
		}
		return m.st.Dim(strings.Repeat("─", w))
	}
	if g := mdHeading.FindStringSubmatch(strings.TrimSpace(line)); g != nil {
		return m.st.Head(m.plain(g[2]))
	}
	if g := mdQuote.FindStringSubmatch(line); g != nil {
		return m.st.Dim("▌ ") + m.inline(g[1])
	}
	if g := mdBullet.FindStringSubmatch(line); g != nil {
		mark := "•"
		switch strings.TrimSpace(g[2]) {
		case "[ ]":
			mark = "☐"
		case "[x]", "[X]":
			mark = "☑"
		}
		return g[1] + mark + " " + m.inline(g[3])
	}
	if g := mdNumber.FindStringSubmatch(line); g != nil {
		return g[1] + g[2] + ". " + m.inline(g[3])
	}
	return m.inline(line)
}

// inline styles bold, italic, strike, code and links in one piece of a line.
func (m *mdStream) inline(s string) string {
	if !strings.ContainsAny(s, "*`[~_") {
		return s
	}
	var out strings.Builder
	parts := strings.Split(s, "`")
	for i, p := range parts {
		// Odd pieces sit between two backticks: code, shown as written. A last odd piece has no closing mark.
		if i%2 == 1 {
			if i == len(parts)-1 {
				out.WriteString("`" + m.words(p))
			} else {
				out.WriteString(m.st.Code(p))
			}
			continue
		}
		out.WriteString(m.words(p))
	}
	return out.String()
}

func (m *mdStream) words(p string) string {
	p = mdLink.ReplaceAllStringFunc(p, func(l string) string {
		g := mdLink.FindStringSubmatch(l)
		if g[1] == g[2] {
			return sgrUnder + g[2] + sgrUnderOff
		}
		return sgrUnder + g[1] + sgrUnderOff + " " + m.st.Dim("("+g[2]+")")
	})
	p = mdBold.ReplaceAllStringFunc(p, func(b string) string {
		g := mdBold.FindStringSubmatch(b)
		return sgrBold + g[1] + g[2] + sgrBoldOff
	})
	// Twice, because two italics can share the character between them.
	for n := 0; n < 2; n++ {
		p = mdItalic.ReplaceAllStringFunc(p, func(it string) string {
			g := mdItalic.FindStringSubmatch(it)
			return g[1] + g[4] + sgrItalic + g[2] + g[5] + sgrItalicOff + g[3] + g[6]
		})
	}
	return mdStrike.ReplaceAllString(p, sgrStrike+"$1"+sgrStrikeOff)
}

// plain is the line's words with the inline marks taken out.
func (m *mdStream) plain(s string) string {
	bare := mdStream{st: mdStyle{Head: same, Code: same, Dim: same}}
	return sgrAny.ReplaceAllString(bare.inline(s), "")
}

func same(s string) string { return s }

func cells(row string) []string {
	row = strings.TrimSpace(row)
	row = strings.TrimPrefix(row, "|")
	row = strings.TrimSuffix(row, "|")
	parts := strings.Split(strings.ReplaceAll(row, `\|`, "\x00"), "|")
	for i := range parts {
		parts[i] = strings.TrimSpace(strings.ReplaceAll(parts[i], "\x00", "|"))
	}
	return parts
}

// flushTable prints the table rows that were waiting, lined up.
func (m *mdStream) flushTable() string {
	if len(m.table) == 0 {
		return ""
	}
	rows := m.table
	m.table = nil
	var grid [][]string
	header := false
	for i, r := range rows {
		if mdAlign.MatchString(r) {
			header = header || i == 1
			continue
		}
		grid = append(grid, cells(r))
	}
	var widths []int
	for _, row := range grid {
		for i, c := range row {
			if i >= len(widths) {
				widths = append(widths, 0)
			}
			if n := utf8.RuneCountInString(m.plain(c)); n > widths[i] {
				widths[i] = n
			}
		}
	}
	total := 0
	for _, w := range widths {
		total += w + 3
	}
	var out strings.Builder
	if w := m.width(); len(grid) == 0 || (w > 0 && total > w) {
		// Too wide to line up: shown as written, which the terminal can wrap.
		for _, r := range rows {
			out.WriteString(m.inline(r) + "\n")
		}
		return out.String()
	}
	for i, row := range grid {
		for j, w := range widths {
			c := ""
			if j < len(row) {
				c = row[j]
			}
			pad := strings.Repeat(" ", w-utf8.RuneCountInString(m.plain(c)))
			if i == 0 && header {
				c = sgrBold + m.plain(c) + sgrBoldOff
			} else {
				c = m.inline(c)
			}
			if j > 0 {
				out.WriteString(m.st.Dim(" │ "))
			}
			out.WriteString(c + pad)
		}
		out.WriteString("\n")
		if i == 0 && header {
			for j, w := range widths {
				if j > 0 {
					out.WriteString(m.st.Dim("─┼─"))
				}
				out.WriteString(m.st.Dim(strings.Repeat("─", w)))
			}
			out.WriteString("\n")
		}
	}
	return out.String()
}
