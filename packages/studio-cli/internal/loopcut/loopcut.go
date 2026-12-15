// Package loopcut notices when a streaming model has fallen into a loop and
// says where to cut.
//
// The idea comes from Word Salad Chopper (Xie et al., arXiv 2511.00536, MIT):
// reasoning models burn their output budget repeating themselves; judge the
// text at paragraph boundaries, chop at the first repeat and append one short
// rescue prompt. They score paragraphs with a probe on hidden states; we only
// see streamed text from llama-server, so we judge the text itself with three
// cheap checks, all fed one byte at a time:
//
//   - runs: a short unit (up to MaxPeriod bytes) repeated back to back,
//     like "the the the" or a wall of newlines;
//   - sentences: the same sentence (or a cycle of up to MaxCycle sentences)
//     coming back SentenceRepeats times in a row;
//   - paragraphs: a paragraph that is (nearly) the same as one of the last
//     ParaHistory paragraphs, LongStreak times in a row (ShortStreak for short
//     ones), as in the paper's chopper. Near means word-bigram Jaccard
//     similarity, so a changed number or one swapped word still counts.
//     Code paragraphs must match exactly.
//
// Every check works on hashes and counters over a bounded window, so memory is
// fixed and the work per byte is constant. The checks are tuned to be shy:
// code, tables, lists, logs and refrains repeat structure, not text.
package loopcut

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

// Options tune the detector. Zero fields take the defaults.
type Options struct {
	MaxPeriod    int // longest unit the run check looks for, in bytes (64)
	MinRunChars  int // a run must cover this many bytes (256); spaces and tabs need 4x
	MinRunCopies int // and this many copies of its unit (16)

	SentenceRepeats int // copies of a sentence or sentence cycle in a row (6)
	MaxCycle        int // longest sentence cycle, in sentences (4)
	MinUnitChars    int // a repeated sentence cycle must have this many characters (20)
	MinUnitLetters  int // and this many letters, so rules and braces never count (8)

	ParaSimilarity float64 // word-bigram Jaccard at which two prose paragraphs are the same (0.9; 0.8 when Thinking)
	ParaHistory    int     // paragraphs a new one is compared with (16)
	MinParaWords   int     // shorter paragraphs are ignored (4)
	LongParaWords  int     // paragraphs this long are "long" (10, the paper's 10 tokens)
	LongStreak     int     // repeated long paragraphs in a row before a cut (2, as in the paper)
	ShortStreak    int     // repeated short paragraphs in a row before a cut (5, as in the paper)

	Window int // bytes of recent text kept for Verdict.Repeated (8192)

	// Thinking marks the reasoning stream: numbers are ignored when paragraphs
	// are compared, so "if n is 9 ... if n is 10 ..." restatements match.
	// In answers a changed number is real content (step 1, step 2), so it counts.
	Thinking bool
}

func (o Options) withDefaults() Options {
	def := func(v *int, d int) {
		if *v <= 0 {
			*v = d
		}
	}
	def(&o.MaxPeriod, 64)
	def(&o.MinRunChars, 256)
	def(&o.MinRunCopies, 16)
	def(&o.SentenceRepeats, 6)
	def(&o.MaxCycle, 4)
	def(&o.MinUnitChars, 20)
	def(&o.MinUnitLetters, 8)
	if o.ParaSimilarity <= 0 || o.ParaSimilarity > 1 {
		o.ParaSimilarity = 0.9
		if o.Thinking {
			o.ParaSimilarity = 0.8
		}
	}
	def(&o.ParaHistory, 16)
	def(&o.MinParaWords, 4)
	def(&o.LongParaWords, 10)
	def(&o.LongStreak, 2)
	def(&o.ShortStreak, 5)
	def(&o.Window, 8192)
	if o.Window < 2*o.MaxPeriod {
		o.Window = 2 * o.MaxPeriod
	}
	return o
}

// Verdict is what the detector thinks of the text so far.
type Verdict struct {
	Loop     bool
	Why      string // plain words, for the user and the nudge
	Repeated string // the first copy of the repeated unit (clipped to 400 bytes)
	KeepLen  int    // bytes of the text so far worth keeping: up to the end of the first copy
}

// shingle cap per paragraph: bounds memory and compare cost; long paragraphs
// are judged on their first maxShingles word pairs.
const maxShingles = 512

const gramBits = 12

type gramSeen struct {
	gram uint64
	pos  int // 1 + the position of the gram's last byte; 0 for empty
}

type sentence struct {
	hash         uint64
	start, end   int
	chars, lettr int
}

type para struct {
	set        []uint64 // prose: numbers masked when Thinking; code: as written
	start, end int
	words      int
	code       bool
}

// Detector watches one stream (thinking or answer). It is not safe for
// concurrent use; use one per stream.
type Detector struct {
	o Options

	buf  []byte // recent text; buf[0] is byte number base
	base int
	n    int // bytes fed so far
	v    Verdict

	// runs
	gram    uint64                   // the last 8 bytes
	seen    *[1 << gramBits]gramSeen // where each 8 bytes were last seen
	runP    int                      // period of the current run, 0 for none
	runFrom int                      // where the run's second copy is known to start
	runWS   bool                     // the unit is only spaces and tabs

	// sentences
	sHash               uint64
	sStart, sEnd        int
	sChars, sLetters    int
	sSpace, sPendingEnd bool
	sents               []sentence // ring of the last MaxCycle+1
	nSents              int
	cyc                 []int // cyc[k]: sentences in a row equal to the one k back
	cycFirst            []int // start of the first repeating sentence
	cycCopy             []int // start of the first copy
	cycChars, cycLetter []int

	// paragraphs
	pStart, pEnd       int
	pWords, pLetters   int
	pLines, pCodeLines int
	pCode              bool
	pSet, pSetRaw      []uint64 // word pairs with numbers masked (Thinking) and as written
	wHash, prevW       uint64
	wRaw, prevRaw      uint64
	inWord, hasPrev    bool
	lineBlank          bool
	lineCol            int  // bytes since the line started
	lineIndent         bool // first non-space at column 2+ or after a tab
	lineTicks          int  // backticks at the start of the line
	lineHead           int  // 0 nothing yet, 1 digits so far, 2 list or table marker, -1 plain
	lineLast           byte // last non-space byte of the line
	inFence            bool
	paras              []para // ring of ParaHistory
	nParas             int
	longStreak         int
	shortStreak        int
	dupKeep            int
	dupStart, dupEnd   int
}

// New makes a detector for one stream.
func New(opt Options) *Detector {
	d := &Detector{o: opt.withDefaults()}
	d.Reset()
	return d
}

// Reset forgets everything; call it before each new model call.
func (d *Detector) Reset() {
	o, seen := d.o, d.seen
	*d = Detector{o: o}
	d.buf = make([]byte, 0, 2*o.Window)
	if seen != nil {
		clear(seen[:])
		d.seen = seen
	} else {
		d.seen = new([1 << gramBits]gramSeen)
	}
	d.sents = make([]sentence, o.MaxCycle+1)
	d.cyc = make([]int, o.MaxCycle+1)
	d.cycFirst = make([]int, o.MaxCycle+1)
	d.cycCopy = make([]int, o.MaxCycle+1)
	d.cycChars = make([]int, o.MaxCycle+1)
	d.cycLetter = make([]int, o.MaxCycle+1)
	d.paras = make([]para, o.ParaHistory)
	d.resetSentence()
	d.resetPara()
	d.lineBlank = true
}

// Feed adds the next streamed piece and returns the verdict on all text so
// far. Once a loop is found the verdict stays until Reset.
func (d *Detector) Feed(chunk string) Verdict {
	for i := 0; i < len(chunk) && !d.v.Loop; i++ {
		d.byte(chunk[i])
	}
	return d.v
}

func (d *Detector) byte(c byte) {
	pos := d.n
	d.buf = append(d.buf, c)
	d.n++
	if len(d.buf) >= 2*d.o.Window {
		// Keep the last Window bytes; amortised O(1).
		drop := len(d.buf) - d.o.Window
		d.buf = append(d.buf[:0], d.buf[drop:]...)
		d.base += drop
	}
	d.runs(pos, c)
	if !d.v.Loop {
		d.sentenceByte(pos, c)
	}
	if !d.v.Loop {
		d.paraByte(pos, c)
	}
}

func (d *Detector) at(pos int) byte { return d.buf[pos-d.base] }

// text returns [from, to) from the window, clipped to what is still there
// and to 400 bytes, on rune boundaries.
func (d *Detector) text(from, to int) string {
	if lo := d.n - d.o.Window; from < lo {
		from = lo
	}
	if from < d.base {
		from = d.base
	}
	if to > d.n {
		to = d.n
	}
	if to-from > 400 {
		to = from + 400
	}
	if from >= to {
		return ""
	}
	s := d.buf[from-d.base : to-d.base]
	for len(s) > 0 && !utf8.RuneStart(s[0]) {
		s = s[1:]
	}
	for len(s) > 0 && !utf8.Valid(s) {
		s = s[:len(s)-1]
	}
	return string(s)
}

// keep moves a cut point back to a rune start, so text[:KeepLen] stays valid UTF-8.
func (d *Detector) keep(pos int) int {
	for pos > d.base && pos < d.n && !utf8.RuneStart(d.at(pos)) {
		pos--
	}
	return pos
}

func (d *Detector) loop(why string, keep, from, to int) {
	d.v = Verdict{Loop: true, Why: why, Repeated: d.text(from, to), KeepLen: d.keep(keep)}
}

// ---- runs ----

// runs finds a short unit repeated back to back in O(1) per byte: the last
// 8 bytes, as one uint64, are looked up in a small table of where they were
// last seen. Inside a run of period p that distance is p at every byte, so a
// steady distance is a run. The table can only miss (a clash or an 8-byte
// pattern inside the unit), never invent a run: the run is checked byte by
// byte before it is reported.
func (d *Detector) runs(pos int, c byte) {
	d.gram = d.gram<<8 | uint64(c)
	if pos < 7 {
		return
	}
	slot := &d.seen[(d.gram*0x9E3779B97F4A7C15)>>(64-gramBits)]
	dist := 0
	if slot.pos > 0 && slot.gram == d.gram {
		dist = pos + 1 - slot.pos
	}
	slot.gram, slot.pos = d.gram, pos+1
	if dist < 1 || dist > d.o.MaxPeriod {
		d.runP = 0
		return
	}
	p := dist
	if p != d.runP {
		d.runP, d.runFrom = p, pos-7 // the gram at pos-7 repeats the one p back
		ws := true
		for q := pos - 7 - p; q < pos-7; q++ {
			if b := d.at(q); b != ' ' && b != '\t' {
				ws = false
				break
			}
		}
		d.runWS = ws
	}
	covered := pos + 1 - (d.runFrom - p)
	need := max(d.o.MinRunChars, d.o.MinRunCopies*p)
	if d.runWS {
		need *= 4
	}
	if covered < need {
		return
	}
	// Check it for real, and find where the run starts (bounded by the window).
	lo := max(d.base, d.n-d.o.Window)
	for q := d.runFrom; q <= pos; q++ {
		if d.at(q) != d.at(q-p) {
			d.runP = 0
			return
		}
	}
	s := d.runFrom
	for s-1-p >= lo && d.at(s-1) == d.at(s-1-p) {
		s--
	}
	d.loop(fmt.Sprintf("the same %d characters %d times in a row", p, (pos+1-s+p)/p), s, s-p, s)
}

// ---- sentences ----

const (
	fnvOff   = 14695981039346656037
	fnvPrime = 1099511628211
)

func lower(c byte) byte {
	if 'A' <= c && c <= 'Z' {
		return c + 32
	}
	return c
}

func isSpace(c byte) bool { return c == ' ' || c == '\t' || c == '\r' || c == '\f' || c == '\v' }

func isLetter(c byte) bool {
	return ('a' <= c && c <= 'z') || ('A' <= c && c <= 'Z') || c >= 0x80
}

func (d *Detector) resetSentence() {
	d.sHash, d.sStart, d.sEnd, d.sChars, d.sLetters = fnvOff, -1, -1, 0, 0
	d.sSpace, d.sPendingEnd = false, false
}

func (d *Detector) sentenceByte(pos int, c byte) {
	if c == '\n' || (isSpace(c) && d.sPendingEnd) {
		d.closeSentence()
		return
	}
	if isSpace(c) {
		if d.sStart >= 0 {
			d.sSpace = true
		}
		return
	}
	if d.sStart < 0 {
		d.sStart = pos
	}
	if d.sSpace {
		d.sHash = (d.sHash ^ ' ') * fnvPrime
		d.sChars++
		d.sSpace = false
	}
	d.sHash = (d.sHash ^ uint64(lower(c))) * fnvPrime
	d.sChars++
	if isLetter(c) {
		d.sLetters++
	}
	d.sEnd = pos + 1
	d.sPendingEnd = c == '.' || c == '!' || c == '?'
}

func (d *Detector) closeSentence() {
	if d.sStart < 0 {
		d.resetSentence()
		return
	}
	s := sentence{hash: d.sHash, start: d.sStart, end: d.sEnd, chars: d.sChars, lettr: d.sLetters}
	d.resetSentence()
	ring := len(d.sents)
	back := func(k int) sentence { return d.sents[(d.nSents-k)%ring] } // k sentences before s
	for k := 1; k <= d.o.MaxCycle && k <= d.nSents; k++ {
		if back(k).hash != s.hash {
			d.cyc[k] = 0
			continue
		}
		if d.cyc[k] == 0 {
			d.cycFirst[k] = s.start
			d.cycCopy[k] = back(k).start
			d.cycChars[k], d.cycLetter[k] = 0, 0
			for j := 1; j <= k; j++ {
				d.cycChars[k] += back(j).chars
				d.cycLetter[k] += back(j).lettr
			}
		}
		d.cyc[k]++
		copies := 1 + d.cyc[k]/k
		if copies >= d.o.SentenceRepeats && d.cycChars[k] >= d.o.MinUnitChars && d.cycLetter[k] >= d.o.MinUnitLetters && !d.v.Loop {
			what := "the same sentence"
			if k > 1 {
				what = fmt.Sprintf("the same %d sentences", k)
			}
			d.loop(fmt.Sprintf("%s %d times in a row", what, copies), d.cycFirst[k], d.cycCopy[k], d.cycFirst[k])
		}
	}
	d.sents[d.nSents%ring] = s
	d.nSents++
}

// ---- paragraphs ----

func (d *Detector) resetPara() {
	d.pStart, d.pEnd, d.pWords, d.pLetters, d.pLines, d.pCodeLines = -1, -1, 0, 0, 0, 0
	d.pCode = false
	// The slices go to the paragraph ring on close, so start fresh ones.
	d.pSet, d.pSetRaw = nil, nil
	d.inWord, d.hasPrev = false, false
}

func (d *Detector) endWord() {
	if !d.inWord {
		return
	}
	d.inWord = false
	d.pWords++
	if d.hasPrev && len(d.pSet) < maxShingles {
		d.pSet = append(d.pSet, pair(d.prevW, d.wHash))
		if d.o.Thinking {
			d.pSetRaw = append(d.pSetRaw, pair(d.prevRaw, d.wRaw))
		}
	}
	d.prevW, d.prevRaw, d.hasPrev = d.wHash, d.wRaw, true
}

func pair(a, b uint64) uint64 { return (a * 0x9E3779B97F4A7C15) ^ (b >> 1) ^ b<<7 }

func (d *Detector) endLine() {
	if d.lineBlank {
		return
	}
	d.pLines++
	// Code, list items and table rows: lines whose shape repeats on purpose.
	if d.inFence || d.lineIndent || d.lineHead == 2 || strings.IndexByte("{}();,[]", d.lineLast) >= 0 {
		d.pCodeLines++
	}
}

func (d *Detector) paraByte(pos int, c byte) {
	if c == '\n' {
		d.endWord()
		if d.lineBlank {
			d.closePara()
		} else {
			d.endLine()
		}
		d.lineBlank, d.lineCol, d.lineIndent, d.lineTicks, d.lineHead = true, 0, false, 0, 0
		return
	}
	if isSpace(c) {
		d.endWord()
		if d.lineBlank && (c == '\t' || d.lineCol >= 1) {
			d.lineIndent = true
		}
		d.lineCol++
		return
	}
	d.lineBlank = false
	switch {
	case d.lineHead == 0 && strings.IndexByte("-*+|>", c) >= 0:
		d.lineHead = 2
	case (d.lineHead == 0 || d.lineHead == 1) && '0' <= c && c <= '9':
		d.lineHead = 1
	case d.lineHead == 1 && (c == '.' || c == ')'):
		d.lineHead = 2
	case d.lineHead != 2:
		d.lineHead = -1
	}
	if c == '`' && d.lineTicks >= 0 {
		d.lineTicks++
		if d.lineTicks == 3 {
			// A fence line: the paragraph holds code either side of it.
			d.inFence = !d.inFence
			d.pCode = true
		}
	} else {
		d.lineTicks = -1
	}
	if d.inFence {
		d.pCode = true
	}
	d.lineCol++
	d.lineLast = c
	if d.pStart < 0 {
		d.pStart = pos
	}
	d.pEnd = pos + 1
	if !d.inWord {
		d.inWord, d.wHash, d.wRaw = true, fnvOff, fnvOff
	}
	w := lower(c)
	if d.o.Thinking {
		d.wRaw = (d.wRaw ^ uint64(w)) * fnvPrime
		if '0' <= c && c <= '9' {
			w = '0'
		}
	}
	d.wHash = (d.wHash ^ uint64(w)) * fnvPrime
	if isLetter(c) {
		d.pLetters++
	}
}

// jaccard of two sorted, deduplicated sets.
func jaccard(a, b []uint64) float64 {
	if len(a) == 0 || len(b) == 0 {
		return 0
	}
	i, j, both := 0, 0, 0
	for i < len(a) && j < len(b) {
		switch {
		case a[i] == b[j]:
			both++
			i++
			j++
		case a[i] < b[j]:
			i++
		default:
			j++
		}
	}
	return float64(both) / float64(len(a)+len(b)-both)
}

func (d *Detector) closePara() {
	defer d.resetPara()
	if d.pStart < 0 || d.pWords < d.o.MinParaWords || d.pLetters < d.o.MinUnitLetters {
		// Empty or tiny paragraphs ("}", "---") neither count nor break a streak.
		return
	}
	code := d.pCode || (d.pLines > 0 && 2*d.pCodeLines >= d.pLines)
	set := d.pSet
	if code && d.o.Thinking {
		set = d.pSetRaw // in code a changed number is a different line
	}
	slices.Sort(set)
	p := para{set: slices.Compact(set), start: d.pStart, end: d.pEnd, words: d.pWords, code: code}

	var match *para
	ring := len(d.paras)
	for k := 1; k <= ring && k <= d.nParas; k++ {
		q := &d.paras[(d.nParas-k)%ring]
		thr := d.o.ParaSimilarity
		if p.code || q.code {
			// Code repeats its shape on purpose; only an exact copy counts.
			if p.words != q.words {
				continue
			}
			thr = 1
		}
		small, big := len(p.set), len(q.set)
		if small > big {
			small, big = big, small
		}
		if float64(small) < thr*float64(big) {
			continue // Jaccard can't reach thr
		}
		if jaccard(p.set, q.set) >= thr {
			match = q
			break
		}
	}
	if match == nil {
		d.longStreak, d.shortStreak = 0, 0
	} else {
		if d.longStreak == 0 && d.shortStreak == 0 {
			d.dupKeep, d.dupStart, d.dupEnd = p.start, match.start, match.end
		}
		if p.words >= d.o.LongParaWords {
			d.longStreak++
			d.shortStreak = 0
		} else {
			d.shortStreak++
			d.longStreak = 0
		}
		if d.longStreak >= d.o.LongStreak || d.shortStreak >= d.o.ShortStreak {
			why := fmt.Sprintf("%d paragraphs in a row repeat earlier ones", max(d.longStreak, d.shortStreak))
			d.loop(why, d.dupKeep, d.dupStart, d.dupEnd)
		}
	}
	d.paras[d.nParas%ring] = p
	d.nParas++
}

// ---- after a cut ----

// Nudge is the short user message to send once after a cut. Brackets match
// the agent's other notes to the model.
func Nudge(v Verdict, thinking bool) string {
	rep := strings.Join(strings.Fields(v.Repeated), " ")
	if r := []rune(rep); len(r) > 120 {
		rep = string(r[:120]) + "…"
	}
	quote := ""
	if rep != "" {
		quote = fmt.Sprintf(": %q", rep)
	}
	if thinking {
		return fmt.Sprintf("[You were going round in circles in your thinking (%s)%s. Do not repeat it. Use what you have worked out and take the next step now, with a clear and confident mind.]", v.Why, quote)
	}
	return fmt.Sprintf("[Your answer started repeating itself (%s)%s. It was cut there. Do not repeat it. Carry on from where it was cut and give your conclusion now.]", v.Why, quote)
}

// GiveUp is the note for the user when the model loops again after a nudge.
func GiveUp(v Verdict) string {
	return fmt.Sprintf("The model kept repeating itself (%s), so this answer was stopped. Try again, ask in other words, or use a bigger model.", v.Why)
}

// ---- tool calls ----

// CallKey is one tool call and its result as a comparable string. Arguments
// that are JSON are compacted with sorted keys, so spacing and key order
// don't hide a repeat.
func CallKey(name, args, result string) string {
	var v any
	if json.Unmarshal([]byte(args), &v) == nil {
		if b, err := json.Marshal(v); err == nil {
			args = string(b)
		}
	}
	// How long a command took is not part of its result: "[exit 0 · 100ms]"
	// and "[exit 0 · 200ms]" are the same outcome.
	result = took.ReplaceAllString(result, "]")
	h := uint64(fnvOff)
	for i := 0; i < len(result); i++ {
		h = (h ^ uint64(result[i])) * fnvPrime
	}
	return fmt.Sprintf("%s\x00%s\x00%016x:%d", name, args, h, len(result))
}

// SameCall reports whether next would be the limit-th identical key in a row
// at the end of history.
func SameCall(history []string, next string, limit int) bool {
	if limit < 2 || len(history) < limit-1 {
		return false
	}
	for _, h := range history[len(history)-(limit-1):] {
		if h != next {
			return false
		}
	}
	return true
}

var took = regexp.MustCompile(` · [0-9][0-9a-zµ.]*\]`)

// CallTracker counts the identical tool call (name, arguments and result)
// made back to back. Limit 0 means 3.
type CallTracker struct {
	Limit int
	last  string
	n     int
	seen  map[string]int
}

// Again records a finished call and returns how many times the identical
// call (same name, arguments and result) was made before since the last
// Reset, back to back or not. Small models circle back to a command that
// already gave them the answer.
func (c *CallTracker) Again(name, args, result string) int {
	if c.seen == nil {
		c.seen = map[string]int{}
	}
	k := CallKey(name, args, result)
	n := c.seen[k]
	c.seen[k] = n + 1
	return n
}

// Add records a finished call and reports whether it is now the Limit-th
// identical one in a row.
func (c *CallTracker) Add(name, args, result string) bool {
	k := CallKey(name, args, result)
	if k == c.last {
		c.n++
	} else {
		c.last, c.n = k, 1
	}
	limit := c.Limit
	if limit <= 0 {
		limit = 3
	}
	return c.n >= limit
}

// Reset forgets the last call; call it at each new user message.
func (c *CallTracker) Reset() { c.last, c.n, c.seen = "", 0, nil }
