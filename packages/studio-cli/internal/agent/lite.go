package agent

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Lite mode runs commands without asking as long as what they change stays in
// the working folder or the temp folder, and asks for the rest. The line it
// draws is not "does it delete" but "where, and can it be taken back":
// removing a build folder here is fine, removing something in your home, a
// push, a stopped service or data sent to another machine is not.
//
// It reads the command's text, so it is a tripwire for the usual cases, not
// a wall: a script the command runs can do anything. The wall is the clean
// room (--sandbox docker).

type risk struct {
	re  *regexp.Regexp
	why string
}

// start matches where a command can begin: the line's start, after ; & | ( or
// inside sh -c "…", xargs and find -exec.
const start = `(?:^|[;&|(]\s*|\bxargs\s+(?:-\S+\s+)*|-exec(?:dir)?\s+|\b(?:ba|z|da)?sh\s+-l?c\s+["']?|\benv\s+(?:\w+=\S*\s+)*|\b(?:nohup|time|nice|timeout\s+\S+)\s+)`

var risks = []risk{
	{regexp.MustCompile(start + `(sudo|doas|su|pkexec)\b`), "it runs as root or as another user"},
	{regexp.MustCompile(`\bgit\s+(?:-\S+\s+\S+\s+)*(push|clean|rebase|filter-branch|filter-repo|reset\s+(?:\S+\s+)*--hard|branch\s+(?:\S+\s+)*-D|stash\s+(drop|clear)|checkout\s+(?:--\s+)?\.(\s|$)|restore\s+(?:--\S+\s+)*\.(\s|$)|update-ref\s+-d|remote\s+(add|set-url|remove|rm)|tag\s+(?:\S+\s+)*-d|worktree\s+remove|gc\b[^;&|]*--prune)`), "it publishes work or throws away git history or uncommitted changes"},
	{regexp.MustCompile(`\bgh\s+(?:\S+\s+)*(create|merge|close|delete|edit|comment|review|release|secret|workflow\s+run)\b`), "it changes something on GitHub"},
	{regexp.MustCompile(start + `(systemctl|service|rc-service)\s+(?:--\S+\s+)*(start|stop|restart|reload|enable|disable|mask|unmask|kill|edit|daemon-reload|isolate|set-default|poweroff|reboot)\b`), "it starts, stops or changes a service"},
	{regexp.MustCompile(start + `(kill|pkill|killall|crontab|launchctl|at)\b`), "it stops programs or changes scheduled jobs"},
	{regexp.MustCompile(`\b(docker|podman|nerdctl)\s+(?:--\S+\s+)*(?:compose\s+(?:-\S+\s+\S+\s+)*)?(rm|rmi|stop|kill|down|restart|up|run|exec|create|start|pause|push|pull|build|load|prune|update|cp|volume|network|system|swarm|stack|service|secret)\b`), "it changes containers, which can reach the whole machine"},
	{regexp.MustCompile(`\b(kubectl|helm|virsh|qm|pct|lxc|terraform|ansible-playbook|ansible)\s+(?:\S+\s+)*(delete|apply|create|drain|cordon|scale|rollout|exec|patch|replace|install|upgrade|uninstall|rollback|destroy|undefine|shutdown|reboot|start|stop|reset|set|edit)\b|\bansible-playbook\b`), "it changes machines or a cluster"},
	{regexp.MustCompile(start + `(ssh|scp|sftp|nc|ncat|netcat|telnet|ftp|mosh|rclone|smbclient)\b`), "it reaches another machine"},
	{regexp.MustCompile(`\brsync\b[^;&|]*(\s[\w.@-]+:\S|\s-e\s|\s--rsh)`), "it copies to or from another machine"},
	{regexp.MustCompile(`\bcurl\b[^;&|]*\s(-X\s*["']?(POST|PUT|PATCH|DELETE)|--request[\s=]+["']?(POST|PUT|PATCH|DELETE)|-d\b|--data\S*|--json\b|-F\b|--form\S*|-T\b|--upload-file\b)`), "it sends data to a server"},
	{regexp.MustCompile(`\bwget\b[^;&|]*--(post-\w+|method|body-\w+)`), "it sends data to a server"},
	{regexp.MustCompile(`\|\s*(sudo\s+)?(?:ba|z|da|k)?sh\b|\b(?:ba|z)?sh\s+<\(\s*(curl|wget)\b|\b(curl|wget)\b[^;&|]*\|\s*(python3?|perl|node|ruby)\b`), "it runs text from somewhere else as a script"},
	{regexp.MustCompile(start + `(apt|apt-get|aptitude|dnf|yum|pacman|zypper|apk|snap|flatpak|brew|port|emerge|rpm|dpkg|nix-env)\s+(?:-\S+\s+)*(install|remove|purge|upgrade|full-upgrade|dist-upgrade|autoremove|update|add|del|erase|reinstall|-S\w*|-R\w*|-i|-e|-r|-P|-U)\b`), "it installs or removes system packages"},
	{regexp.MustCompile(`\b(npm|pnpm|yarn|bun)\s+(?:\S+\s+)*(-g|--global|global)\b|\b(pip3?|uv\s+pip)\s+install\b[^;&|]*--(break-system-packages|user)\b|\b(npm|cargo|twine|gem|docker)\s+(publish|upload|push|login|logout|adduser)\b`), "it installs for the whole machine or publishes a package"},
	{regexp.MustCompile(start + `(mount|umount|swapoff|swapon|modprobe|rmmod|insmod|sysctl\s+-w|iptables|nft|ufw|firewall-cmd|ip\s+(link|addr|route)\s+(add|del|set|flush)|useradd|userdel|usermod|passwd|chpasswd|visudo|zfs|zpool|btrfs|lvremove|vgremove|cryptsetup)\b`), "it changes the system's disks, network or users"},
}

// pathCmd finds file commands and the words after them.
var pathCmd = regexp.MustCompile(start + `(rm|rmdir|unlink|shred|truncate|mv|cp|ln|install|chmod|chown|chgrp|tee|touch|mkdir|sed|perl)\b([^;&|]*)`)

var (
	redirect   = regexp.MustCompile(`(?:^|[^<>&\d]|\d)>{1,2}\|?\s*["']?([^\s"'<>;&|()]+)`)
	findDelete = regexp.MustCompile(`\bfind\s+((?:[^-\s;&|]\S*\s+)*)[^;&|]*\s-(delete|exec|execdir|ok)\b`)
	ddOut      = regexp.MustCompile(`\bdd\b[^;&|]*\bof=(\S+)`)
)

// tmpDirs are places where a change is nobody's loss.
var tmpDirs = []string{"/tmp", "/var/tmp", "/dev/shm"}

// Risky says why a command should be asked about in lite mode, or "".
func Risky(command, cwd string) string {
	for _, r := range risks {
		if r.re.MatchString(command) {
			return r.why
		}
	}
	for _, m := range pathCmd.FindAllStringSubmatch(command, -1) {
		name, rest := m[1], m[2]
		args, opts := words(rest)
		switch name {
		case "sed", "perl":
			// Only editing in place writes, and then the files are what matters.
			if !hasOpt(opts, "-i", "--in-place") {
				continue
			}
			if len(args) > 0 {
				args = args[1:] // the script
			}
		case "chmod", "chown", "chgrp":
			if len(args) > 0 && !hasOpt(opts, "--reference") {
				args = args[1:] // the mode or owner
			}
		case "cp", "ln", "install":
			if len(args) > 1 {
				args = args[len(args)-1:] // only the target is written
			}
		}
		for _, a := range args {
			if why := outside(a, cwd); why != "" {
				return name + " " + why
			}
			if name == "rm" || name == "shred" || name == "mv" {
				if c := filepath.Clean(a); c == "." || c == "*" || c == ".*" || c == ".git" || strings.HasPrefix(c, ".git/") {
					return name + " would take the whole working folder or its git history"
				}
			}
		}
	}
	for _, m := range redirect.FindAllStringSubmatch(command, -1) {
		if t := m[1]; !strings.HasPrefix(t, "&") {
			if why := outside(t, cwd); why != "" {
				return "it writes a file that " + strings.TrimPrefix(why, "touches a path that ")
			}
		}
	}
	for _, m := range findDelete.FindAllStringSubmatch(command, -1) {
		roots, _ := words(m[1])
		if len(roots) == 0 {
			roots = []string{"."}
		}
		for _, a := range roots {
			if why := outside(a, cwd); why != "" {
				return "find -" + m[2] + " " + why
			}
		}
	}
	for _, m := range ddOut.FindAllStringSubmatch(command, -1) {
		if why := outside(strings.Trim(m[1], `"'`), cwd); why != "" {
			return "dd " + why
		}
	}
	return ""
}

// outside says why a path is not safely inside the working folder or a temp
// folder, or "".
func outside(p, cwd string) string {
	p = strings.Trim(p, `"'`)
	if p == "" || p == "-" {
		return ""
	}
	switch p {
	case "/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty":
		return ""
	}
	if strings.ContainsAny(p, "$`") {
		return "touches a path this program can't see ahead of time (" + p + ")"
	}
	if strings.HasPrefix(p, "~") {
		return "touches a path in your home folder (" + p + ")"
	}
	if !filepath.IsAbs(p) {
		p = filepath.Join(cwd, p)
	}
	p = filepath.Clean(p)
	if inside(cwd, p) {
		return ""
	}
	// The system's own temp folder too: on a phone (Termux) it is not /tmp.
	for _, t := range append([]string{filepath.Clean(os.TempDir())}, tmpDirs...) {
		if p != t && inside(t, p) {
			return ""
		}
	}
	return "touches a path outside the working folder (" + p + ")"
}

// words splits a command's tail into plain words and options, dropping
// redirects (they are judged on their own).
func words(s string) (args, opts []string) {
	fields := dropWordsShell(s)
	for i := 0; i < len(fields); i++ {
		f := fields[i]
		switch {
		case f == "--":
			args = append(args, fields[i+1:]...)
			return args, opts
		case strings.ContainsAny(f[:1], "<>") || (len(f) > 1 && f[0] >= '0' && f[0] <= '9' && (f[1] == '>' || f[1] == '<')):
			if strings.TrimLeft(f, "0123456789<>&|") == "" {
				i++ // the target is the next word
			}
		case strings.HasPrefix(f, "-") && len(f) > 1:
			opts = append(opts, f)
		default:
			args = append(args, f)
		}
	}
	return args, opts
}

func hasOpt(opts []string, names ...string) bool {
	for _, o := range opts {
		for _, n := range names {
			if o == n || strings.HasPrefix(o, n) {
				return true
			}
		}
	}
	return false
}

// dropWordsShell splits on spaces, keeping quoted parts whole and their quotes off.
func dropWordsShell(s string) []string {
	var out []string
	var b strings.Builder
	quote, has := rune(0), false
	for _, c := range s {
		switch {
		case quote != 0:
			if c == quote {
				quote = 0
			} else {
				b.WriteRune(c)
			}
		case c == '\'' || c == '"':
			quote, has = c, true
		case c == ' ' || c == '\t' || c == '\n':
			if has {
				out = append(out, b.String())
				b.Reset()
				has = false
			}
		default:
			b.WriteRune(c)
			has = true
		}
	}
	if has {
		out = append(out, b.String())
	}
	return out
}
