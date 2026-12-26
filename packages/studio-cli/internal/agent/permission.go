package agent

import (
	"encoding/json"
	"net/url"
	"path/filepath"
	"regexp"
	"strings"
	"sync"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/tools"
)

// Modes.
const (
	ModeAsk   = "ask"   // ask before anything that changes something
	ModeEdits = "edits" // file edits in the working folder are fine; ask for commands
	ModeLite  = "lite"  // commands and edits that stay in the working folder or temp run; the rest is asked
	ModeFull  = "full"  // no questions, except commands that can wreck the machine
	ModePlan  = "plan"  // look only
)

// ValidMode reports whether s is a mode name.
func ValidMode(s string) bool {
	return s == ModeAsk || s == ModeEdits || s == ModeLite || s == ModeFull || s == ModePlan
}

// Verdicts.
const (
	Allow = "allow"
	Ask   = "ask"
	Deny  = "deny"
)

// Policy is the wall between the model and the machine. Code decides; the
// model never does.
type Policy struct {
	mu      sync.Mutex
	mode    string
	allow   []string
	deny    []string
	session map[string]bool
	// tainted is why the chat stopped trusting itself (the auditor flagged
	// something it read). While set, full and edits behave like ask and
	// rules remembered in the chat don't count.
	tainted string
}

// Taint makes the chat ask before every change until Trust is called.
func (p *Policy) Taint(why string) {
	p.mu.Lock()
	if p.tainted == "" {
		p.tainted = why
	}
	p.mu.Unlock()
}

// Tainted returns why the chat is being careful, or "".
func (p *Policy) Tainted() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.tainted
}

// Trust clears the taint (the user looked and said it is fine).
func (p *Policy) Trust() {
	p.mu.Lock()
	p.tainted = ""
	p.mu.Unlock()
}

// NewPolicy starts with the saved rules.
func NewPolicy(mode string, allow, deny []string) *Policy {
	if !ValidMode(mode) {
		mode = ModeAsk
	}
	return &Policy{mode: mode, allow: allow, deny: deny, session: map[string]bool{}}
}

// Mode returns the current mode.
func (p *Policy) Mode() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.mode
}

// SetMode changes the mode.
func (p *Policy) SetMode(m string) {
	p.mu.Lock()
	p.mode = m
	p.mu.Unlock()
}

// Remember allows a rule for the rest of this chat.
func (p *Policy) Remember(rule string) {
	p.mu.Lock()
	p.session[rule] = true
	p.mu.Unlock()
}

// Decision is what Decide found.
type Decision struct {
	Verdict string
	Reason  string
	// Rule is what "always" would remember, such as "bash:git commit *".
	Rule string
}

var harmless = regexp.MustCompile(`\s*(2>&1|[12]?>\s*/dev/null|&>\s*/dev/null)`)

// wreck matches commands that can destroy the machine; they are asked about in every mode.
var wreck = []*regexp.Regexp{
	regexp.MustCompile(`(^|[;&|\s])(sudo\s+)?rm\s+(-[a-zA-Z-]+\s+)*(/|/\*|~|~/|\$HOME|/home|/mnt|/mnt/user|/boot|/etc|/usr|/var)(\s|$)`),
	regexp.MustCompile(`\bmkfs(\.\w+)?\b`),
	regexp.MustCompile(`\bdd\b[^|;&]*\bof=/dev/`),
	regexp.MustCompile(`>\s*/dev/(sd|nvme|vd|md)`),
	regexp.MustCompile(`(^|[;&|\s])(sudo\s+)?(shutdown|reboot|poweroff|halt)(\s|$)`),
	regexp.MustCompile(`:\(\)\s*\{`),
	regexp.MustCompile(`\b(wipefs|blkdiscard|sgdisk|parted|fdisk)\b`),
	regexp.MustCompile(`\bdocker\s+(system|volume|image|container)\s+prune\b`),
	regexp.MustCompile(`\bchmod\s+(-[a-zA-Z]+\s+)*777\s+/(\s|$)`),
}

// Wrecking reports whether a command is on the always-ask list.
func Wrecking(command string) bool {
	for _, re := range wreck {
		if re.MatchString(command) {
			return true
		}
	}
	return false
}

// pry matches commands that read credentials or another program's secrets.
// Like wrecking commands they are asked about in every mode: a model that is
// missing a tool must not go through the machine's keys to find another way.
var pry = []*regexp.Regexp{
	regexp.MustCompile(`/proc/[^/\s'"]+/environ`),
	regexp.MustCompile(`(^|[\s/'"=<])\.(ssh|aws|gnupg)(/|\s|$|['"])`),
	regexp.MustCompile(`\.kube/config|\.docker/config\.json|\.config/(gh|gcloud)(/|\s|$)|\.git-credentials|(^|[\s/'"=<])\.(netrc|npmrc|pypirc)(\s|$|['"|;&)])`),
	regexp.MustCompile(`\.claude/(sessions|\.credentials)|\.claude\.json|\.codex/auth`),
	regexp.MustCompile(`\bid_(rsa|dsa|ecdsa|ed25519)\b`),
	regexp.MustCompile(`[\w*?\]]\.(pem|key|p12|pfx|kdbx)(\s|$|['"|;&)])`),
	regexp.MustCompile(`(^|[\s/'"=<])\.env(\.[\w-]+)*(\s|$|['"|;&)])`),
	regexp.MustCompile(`\.(ithaca|studio-cli)/keys\.env|(^|[\s/'"=<])keys\.env(\s|$|['"|;&)])`),
	regexp.MustCompile(`\.(ithaca|studio-cli)/vault|vault/(keys\.json|\.key)|STUDIO_CLI_VAULT_KEY|agent-keys/(keys\.json|\.secret)`),
	regexp.MustCompile(`/etc/shadow|/run/secrets/|/var/run/secrets/|\.(bash|zsh)_history`),
}

var prySafe = regexp.MustCompile(`\.env\.(example|sample|template|dist)(\s|$|['"|;&)])`)

// Prying reports whether a command or path reaches for credentials.
func Prying(command string) bool {
	c := prySafe.ReplaceAllString(command, " ")
	for _, re := range pry {
		if re.MatchString(c) {
			return true
		}
	}
	return false
}

const pryReason = "this reads credentials or another program's secrets"

// lookOnly are programs that only read, whatever their arguments.
var lookOnly = map[string]bool{}

func init() {
	for _, w := range strings.Fields(`ls cat head tail wc grep egrep fgrep rg pwd echo printf which whereis type file stat du df date
		whoami id uname printenv ps uptime free tree sort uniq cut tr jq column basename dirname realpath readlink diff cmp
		md5sum sha256sum nproc lscpu lsblk lsusb lspci true test cd nvidia-smi rocm-smi sensors ss dig nslookup ping tac nl fold less more strings xxd hexdump`) {
		lookOnly[w] = true
	}
}

// lookOnlySub are programs that only read with these first arguments.
var lookOnlySub = map[string][]string{
	"git":        {"status", "log", "diff", "show", "blame", "ls-files", "rev-parse", "describe", "grep", "shortlog", "remote -v", "branch --show-current", "branch -a", "branch -v", "branch -r", "config --get", "stash list", "tag -l"},
	"docker":     {"ps", "images", "logs", "inspect", "version", "info", "stats --no-stream", "compose ps", "compose logs", "network ls", "volume ls", "top"},
	"go":         {"version", "env", "list", "doc", "vet"},
	"npm":        {"ls", "list", "view", "outdated"},
	"systemctl":  {"status", "list-units", "is-active", "is-enabled", "cat"},
	"journalctl": {""},
	"kubectl":    {"get", "describe", "logs"},
	"ithaca":     {"mcp list", "mcp tools", "version", "doctor"},
	"studio-cli": {"mcp list", "mcp tools", "version", "doctor"}, // the old name, still installed beside it
	"sed":        {"-n"},
	"find":       {""},
	"ip":         {"a", "addr", "address", "route", "link show", "-br a", "-br addr", "-4 a", "neigh"},
	"hostname":   {"", "-I", "-f", "-s"},
	"gh":         {"pr view", "pr list", "pr diff", "pr checks", "issue view", "issue list", "repo view", "run list", "run view"},
}

// Segments splits a command line into its simple commands. unsafe is true when
// the line does something this splitter can't judge: a redirect to a file, a
// command substitution, a background &, or an open quote.
func Segments(command string) (segs []string, unsafe bool) {
	s := harmless.ReplaceAllString(command, " ")
	var cur strings.Builder
	flush := func() {
		if t := strings.TrimSpace(cur.String()); t != "" {
			segs = append(segs, t)
		}
		cur.Reset()
	}
	quote := byte(0)
	for i := 0; i < len(s); i++ {
		c := s[i]
		if quote != 0 {
			cur.WriteByte(c)
			if c == '\\' && quote == '"' && i+1 < len(s) {
				i++
				cur.WriteByte(s[i])
				continue
			}
			if quote == '"' && (c == '`' || (c == '$' && i+1 < len(s) && s[i+1] == '(')) {
				unsafe = true
			}
			if c == quote {
				quote = 0
			}
			continue
		}
		switch c {
		case '\'', '"':
			quote = c
			cur.WriteByte(c)
		case '\\':
			cur.WriteByte(c)
			if i+1 < len(s) {
				i++
				cur.WriteByte(s[i])
			}
		case '`', '>':
			unsafe = true
			cur.WriteByte(c)
		case '$', '<':
			if i+1 < len(s) && s[i+1] == '(' {
				unsafe = true
			}
			if c == '<' && i+1 < len(s) && s[i+1] == '<' {
				unsafe = true // here-document
			}
			cur.WriteByte(c)
		case '(', ')', '{', '}':
			unsafe = true
			cur.WriteByte(c)
		case ';', '\n':
			flush()
		case '|':
			if i+1 < len(s) && s[i+1] == '|' {
				i++
			}
			flush()
		case '&':
			if i+1 < len(s) && s[i+1] == '&' {
				i++
				flush()
			} else {
				unsafe = true
				flush()
			}
		default:
			cur.WriteByte(c)
		}
	}
	if quote != 0 {
		unsafe = true
	}
	flush()
	return segs, unsafe
}

// looksOnly reports whether one simple command only reads.
func looksOnly(seg string) bool {
	f := strings.Fields(seg)
	if len(f) == 0 {
		return true
	}
	if strings.Contains(f[0], "=") {
		return false // VAR=x cmd: not judged
	}
	prog := filepath.Base(f[0])
	if lookOnly[prog] {
		return !(prog == "date" && (strings.Contains(seg, " -s") || strings.Contains(seg, "--set")))
	}
	subs, ok := lookOnlySub[prog]
	if !ok {
		return false
	}
	rest := strings.Join(f[1:], " ")
	switch prog {
	case "find":
		for _, a := range f[1:] {
			switch a {
			case "-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprintf", "-fls":
				return false
			}
		}
		return true
	case "sed":
		// Only "sed -n '…p' file": no -i, no w command.
		for _, a := range f[1:] {
			if strings.HasPrefix(a, "-i") || strings.HasPrefix(a, "--in-place") {
				return false
			}
		}
		return len(f) > 1 && f[1] == "-n" && !regexp.MustCompile(`[0-9$/,]\s*w\s`).MatchString(rest)
	case "journalctl":
		return !strings.Contains(rest, "--vacuum") && !strings.Contains(rest, "--rotate") && !strings.Contains(rest, "--flush")
	}
	for _, sub := range subs {
		if sub == "" {
			if rest == "" {
				return true
			}
			continue
		}
		if rest == sub || strings.HasPrefix(rest, sub+" ") {
			return true
		}
	}
	return false
}

// ReadOnlyCommand reports whether a whole command line only looks.
func ReadOnlyCommand(command string) bool {
	segs, unsafe := Segments(command)
	if unsafe {
		return false
	}
	for _, s := range segs {
		if !looksOnly(s) {
			return false
		}
	}
	return true
}

// bashRule is what "always" remembers for a command.
func bashRule(command string) string {
	segs, unsafe := Segments(command)
	if unsafe || len(segs) != 1 {
		return "bash:" + command
	}
	f := strings.Fields(segs[0])
	if len(f) == 0 {
		return "bash:" + command
	}
	// Programs with sub-commands are remembered with theirs: "git commit *", not "git *".
	switch filepath.Base(f[0]) {
	case "git", "docker", "npm", "npx", "go", "cargo", "pnpm", "yarn", "kubectl", "systemctl", "gh", "make", "python", "python3", "node", "uv", "pip", "ithaca", "studio-cli":
		if len(f) > 1 && !strings.HasPrefix(f[1], "-") {
			return "bash:" + f[0] + " " + f[1] + " *"
		}
	}
	return "bash:" + f[0] + " *"
}

// matchRule checks one rule against a subject ("bash:git status", "edit_file", "mcp:radio/post").
func matchRule(rule, subject string) bool {
	rule = strings.TrimSpace(rule)
	if rule == subject {
		return true
	}
	if strings.HasSuffix(rule, " *") {
		head := strings.TrimSuffix(rule, " *")
		return subject == head || strings.HasPrefix(subject, head+" ")
	}
	if strings.HasSuffix(rule, "*") {
		return strings.HasPrefix(subject, strings.TrimSuffix(rule, "*"))
	}
	return false
}

func (p *Policy) matches(list []string, subject string) bool {
	for _, r := range list {
		if matchRule(r, subject) {
			return true
		}
	}
	return false
}

func (p *Policy) allowed(subject string) bool {
	if p.matches(p.allow, subject) {
		return true
	}
	if p.tainted != "" {
		return false
	}
	for r := range p.session {
		if matchRule(r, subject) {
			return true
		}
	}
	return false
}

// exact reports whether a rule names this subject word for word.
func (p *Policy) exact(subject string) bool {
	for _, r := range p.allow {
		if strings.TrimSpace(r) == subject {
			return true
		}
	}
	return p.tainted == "" && p.session[subject]
}

// Decide says whether a tool call may run. cwd is the chat's working folder.
func (p *Policy) Decide(t *tools.Tool, args json.RawMessage, cwd string) Decision {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.tainted != "" && (p.mode == ModeFull || p.mode == ModeEdits || p.mode == ModeLite) {
		real := p.mode
		p.mode = ModeAsk
		defer func() { p.mode = real }()
	}
	name := t.Def.Name
	kind := t.Kind
	if name == "read_file" || name == "view_image" {
		if path := tools.PathArg(args); Prying(path) {
			return Decision{Verdict: Ask, Reason: pryReason}
		}
	}
	if name == "chats" {
		var a struct {
			Action string `json:"action"`
		}
		_ = json.Unmarshal(args, &a)
		if a.Action == "list" || a.Action == "read" {
			return Decision{Verdict: Allow} // looking at your own chats changes nothing
		}
	}
	if name == "studio" {
		var a struct {
			Action string `json:"action"`
		}
		_ = json.Unmarshal(args, &a)
		if a.Action == "chats" || a.Action == "read" || a.Action == "projects" {
			return Decision{Verdict: Allow} // looking at your own chats changes nothing
		}
	}
	if name == "runs" {
		var a struct {
			Action string `json:"action"`
		}
		_ = json.Unmarshal(args, &a)
		// look is refused by the tool for an op the app marks as changing; the rest only read.
		if a.Action == "ops" || a.Action == "look" || a.Action == "get" || a.Action == "list" {
			return Decision{Verdict: Allow}
		}
	}
	if name == "view_image" {
		// A web picture is a fetch: it is asked about like one.
		if path := tools.PathArg(args); strings.HasPrefix(path, "http://") || strings.HasPrefix(path, "https://") {
			kind = tools.KindNet
			args, _ = json.Marshal(map[string]string{"url": path})
		}
	}
	switch kind {
	case tools.KindExec:
		var a struct {
			Command string `json:"command"`
		}
		_ = json.Unmarshal(args, &a)
		cmd := strings.TrimSpace(a.Command)
		segs, unsafe := Segments(cmd)
		for _, s := range append([]string{cmd}, segs...) {
			if p.matches(p.deny, "bash:"+s) {
				return Decision{Verdict: Deny, Reason: "a deny rule in the settings blocks this command"}
			}
		}
		rule := bashRule(cmd)
		if Wrecking(cmd) {
			return Decision{Verdict: Ask, Reason: "this command can wreck the machine", Rule: ""}
		}
		if Prying(cmd) && !p.exact("bash:"+cmd) {
			// Only the exact command can be allowed for good, never a wildcard.
			return Decision{Verdict: Ask, Reason: pryReason, Rule: ""}
		}
		readOnly := ReadOnlyCommand(cmd)
		if p.mode == ModePlan {
			if readOnly {
				return Decision{Verdict: Allow}
			}
			return Decision{Verdict: Deny, Reason: "plan mode only looks. Describe the command in your plan instead of running it"}
		}
		// A wildcard rule covers one simple command, never a line with more on it:
		// "go test *" must not let through "go test ./... && rm -rf x".
		if p.mode == ModeFull || readOnly || p.exact("bash:"+cmd) {
			return Decision{Verdict: Allow}
		}
		why := ""
		if p.mode == ModeLite {
			// Lite: what stays in the working folder or temp runs; the rest is asked, with the reason.
			if why = Risky(cmd, cwd); why == "" {
				return Decision{Verdict: Allow}
			}
		}
		if !unsafe && len(segs) > 0 {
			ok := true
			for _, s := range segs {
				if !looksOnly(s) && !p.allowed("bash:"+s) {
					ok = false
					break
				}
			}
			if ok {
				return Decision{Verdict: Allow}
			}
		}
		return Decision{Verdict: Ask, Reason: why, Rule: rule}
	case tools.KindEdit:
		path := tools.PathArg(args)
		if p.matches(p.deny, name) || p.matches(p.deny, name+":"+path) {
			return Decision{Verdict: Deny, Reason: "a deny rule in the settings blocks this"}
		}
		if p.mode == ModePlan {
			return Decision{Verdict: Deny, Reason: "plan mode only looks. Describe the change in your plan instead of making it"}
		}
		if p.mode == ModeFull || p.allowed(name) {
			return Decision{Verdict: Allow}
		}
		if p.mode == ModeEdits && inside(cwd, path) {
			return Decision{Verdict: Allow}
		}
		if p.mode == ModeLite && outside(path, cwd) == "" {
			return Decision{Verdict: Allow}
		}
		return Decision{Verdict: Ask, Rule: name}
	case tools.KindNet:
		subject := name
		var a struct {
			URL string `json:"url"`
		}
		_ = json.Unmarshal(args, &a)
		if u, err := url.Parse(a.URL); err == nil && u.Host != "" {
			subject = name + ":" + u.Host
		}
		if p.matches(p.deny, subject) || p.matches(p.deny, name) {
			return Decision{Verdict: Deny, Reason: "a deny rule in the settings blocks this"}
		}
		if p.mode == ModeFull || p.mode == ModeLite || p.mode == ModePlan || name == "web_search" || p.allowed(subject) || p.allowed(name) {
			return Decision{Verdict: Allow}
		}
		return Decision{Verdict: Ask, Rule: subject}
	case tools.KindMCP:
		subject := MCPSubject(name, args)
		if p.matches(p.deny, subject) {
			return Decision{Verdict: Deny, Reason: "a deny rule in the settings blocks this"}
		}
		if p.mode == ModePlan {
			return Decision{Verdict: Deny, Reason: "plan mode only looks, and this program can't tell whether an MCP tool changes something"}
		}
		if p.mode == ModeFull || p.allowed(subject) {
			return Decision{Verdict: Allow}
		}
		return Decision{Verdict: Ask, Rule: subject}
	}
	if p.matches(p.deny, name) {
		return Decision{Verdict: Deny, Reason: "a deny rule in the settings blocks this"}
	}
	return Decision{Verdict: Allow}
}

// MCPSubject is the rule subject of an MCP call: "mcp:server/tool".
func MCPSubject(name string, args json.RawMessage) string {
	if name == "chats" {
		var a struct {
			Action string `json:"action"`
		}
		_ = json.Unmarshal(args, &a)
		return "chats:" + a.Action
	}
	if name == "studio" {
		var a struct {
			Action string `json:"action"`
		}
		_ = json.Unmarshal(args, &a)
		return "studio:" + a.Action
	}
	if name == "runs" {
		var a struct {
			Action string `json:"action"`
			App    string `json:"app"`
			Op     string `json:"op"`
		}
		_ = json.Unmarshal(args, &a)
		return strings.TrimRight("runs:"+a.Action+":"+strings.ToLower(a.App)+"/"+a.Op, ":/")
	}
	if name == "mcp_call" {
		var a struct {
			Server string `json:"server"`
			Tool   string `json:"tool"`
		}
		_ = json.Unmarshal(args, &a)
		return "mcp:" + a.Server + "/" + a.Tool
	}
	rest := strings.TrimPrefix(name, "mcp__")
	if server, tool, ok := strings.Cut(rest, "__"); ok {
		return "mcp:" + server + "/" + tool
	}
	return "mcp:" + rest
}

func inside(dir, path string) bool {
	if path == "" {
		return false
	}
	if !filepath.IsAbs(path) {
		path = filepath.Join(dir, path)
	}
	rel, err := filepath.Rel(dir, filepath.Clean(path))
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
