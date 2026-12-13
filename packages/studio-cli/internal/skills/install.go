package skills

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// PackFile is written into every installed pack: where it came from.
const PackFile = ".studio-cli-pack.json"

const (
	maxFile  = 10 << 20  // one file; the biggest in the two known packs is 0.4 MB
	maxTotal = 200 << 20 // the whole pack, .git left out
	maxFiles = 20000
)

// PackInfo is one installed pack.
type PackInfo struct {
	Name      string    `json:"name"`
	Dir       string    `json:"-"`
	Source    string    `json:"source"`
	Commit    string    `json:"commit,omitempty"`
	Installed time.Time `json:"installed"`
	Skills    int       `json:"-"`
}

// Install copies a skill pack into <home>/skills/<pack>. source is a git URL
// (cloned shallow with the system git) or a local folder. Nothing from the
// pack is run: no install scripts, no hooks. Files are kept as they are, but
// the pack is refused when a link leads outside it, a file is too big, or it
// has no usable SKILL.md. Installing a pack again replaces it (an update).
func Install(ctx context.Context, home, source string) (string, []Skill, error) {
	source = strings.TrimSpace(source)
	if home == "" || source == "" {
		return "", nil, errors.New("give a git URL or a folder to add skills from")
	}
	root := filepath.Join(home, "skills")
	local, err := isLocal(source)
	if err != nil {
		return "", nil, err
	}
	pack := packName(source)
	if local {
		abs, _ := filepath.Abs(source)
		source = abs
		pack = packName(abs)
	}
	if pack == "" {
		return "", nil, fmt.Errorf("can't make a pack name from %s", source)
	}
	final := filepath.Join(root, pack)
	if st, err := os.Lstat(final); err == nil {
		if _, err := os.Stat(filepath.Join(final, PackFile)); err != nil || !st.IsDir() {
			return "", nil, fmt.Errorf("%s already exists and wasn't added by studio-cli skills add. Move it away first", final)
		}
	}
	if err := os.MkdirAll(root, 0o755); err != nil {
		return "", nil, fmt.Errorf("can't make %s: %v", root, err)
	}
	// Build in a dot folder beside the target (Find skips dot folders), then rename: no half-installed pack.
	tmp, err := os.MkdirTemp(root, ".add-")
	if err != nil {
		return "", nil, fmt.Errorf("can't make a temp folder in %s: %v", root, err)
	}
	defer os.RemoveAll(tmp)
	dest := filepath.Join(tmp, pack)

	info := PackInfo{Name: pack, Installed: time.Now().UTC().Truncate(time.Second)}
	if local {
		if rel, err := filepath.Rel(root, source); err == nil && !strings.HasPrefix(rel, "..") {
			return "", nil, fmt.Errorf("%s is already inside %s", source, root)
		}
		if err := copyTree(source, dest); err != nil {
			return "", nil, err
		}
		info.Source = source
		info.Commit = gitHead(ctx, source)
	} else {
		if err := clone(ctx, source, dest); err != nil {
			return "", nil, err
		}
		info.Source = redact(source)
		info.Commit = gitHead(ctx, dest)
	}
	if err := check(dest); err != nil {
		return "", nil, err
	}
	if found, _ := FindReport([]string{dest}); len(found) == 0 {
		return "", nil, fmt.Errorf("no SKILL.md with a name and description in %s. A pack has <name>/SKILL.md or skills/<name>/SKILL.md folders", info.Source)
	}
	raw, _ := json.MarshalIndent(info, "", "  ")
	if err := os.WriteFile(filepath.Join(dest, PackFile), append(raw, '\n'), 0o644); err != nil {
		return "", nil, fmt.Errorf("can't write %s: %v", PackFile, err)
	}
	old := filepath.Join(tmp, ".old")
	hadOld := os.Rename(final, old) == nil
	if err := os.Rename(dest, final); err != nil {
		if hadOld {
			_ = os.Rename(old, final)
		}
		return "", nil, fmt.Errorf("can't move the pack into %s: %v", final, err)
	}
	found := Find([]string{final})
	for i := range found {
		found[i].Pack = pack
	}
	return pack, found, nil
}

// Remove deletes a pack that Install put in <home>/skills.
func Remove(home, pack string) error {
	if pack == "" || pack != filepath.Base(pack) || strings.HasPrefix(pack, ".") || strings.ContainsAny(pack, `/\`) {
		return fmt.Errorf("%q is not a pack name. studio-cli skills list shows them", pack)
	}
	dir := filepath.Join(home, "skills", pack)
	st, err := os.Lstat(dir)
	if err != nil {
		return fmt.Errorf("no pack named %s in %s. studio-cli skills list shows them", pack, filepath.Join(home, "skills"))
	}
	if st.Mode()&os.ModeSymlink != 0 {
		// A linked-in pack: take away the link, never what it points at.
		return os.Remove(dir)
	}
	if _, err := os.Stat(filepath.Join(dir, PackFile)); err != nil {
		return fmt.Errorf("%s wasn't added by studio-cli skills add, so it stays. Delete it yourself if you mean to", dir)
	}
	return os.RemoveAll(dir)
}

// Packs lists the packs in <home>/skills: those Install added, and folders
// put there by hand that hold skills. A lone skill folder is not a pack.
func Packs(home string) []PackInfo {
	root := filepath.Join(home, "skills")
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	var out []PackInfo
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".") {
			continue
		}
		dir := filepath.Join(root, e.Name())
		if st, err := os.Stat(dir); err != nil || !st.IsDir() {
			continue
		}
		p := PackInfo{Name: e.Name()}
		if raw, err := os.ReadFile(filepath.Join(dir, PackFile)); err == nil {
			_ = json.Unmarshal(raw, &p)
		} else if _, err := os.Stat(filepath.Join(dir, "SKILL.md")); err == nil {
			continue
		}
		p.Name, p.Dir = e.Name(), dir
		p.Skills = len(Find([]string{dir}))
		if p.Source == "" && p.Skills == 0 {
			continue
		}
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

var scpLike = regexp.MustCompile(`^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:[^/]`)

// isLocal tells a folder from a git URL. Only plain git transports are
// allowed: git's ext:: and other helpers can run commands.
func isLocal(source string) (bool, error) {
	if strings.HasPrefix(source, "-") {
		return false, fmt.Errorf("%s is not a folder or a git URL", source)
	}
	if i := strings.Index(source, "://"); i > 0 {
		switch strings.ToLower(source[:i]) {
		case "https", "http", "ssh", "git", "file":
			return false, nil
		}
		return false, fmt.Errorf("%s: only https, ssh, git and file URLs can be added", source)
	}
	if scpLike.MatchString(source) {
		return false, nil
	}
	st, err := os.Stat(source)
	if err != nil || !st.IsDir() {
		return false, fmt.Errorf("%s is not a folder or a git URL. Give a folder, or a URL like https://github.com/obra/superpowers", source)
	}
	return true, nil
}

// packName makes a folder name from the source: the repository name, with
// the owner in front when the name alone says nothing ("skills").
func packName(source string) string {
	s := strings.TrimRight(source, "/")
	s = strings.TrimSuffix(s, ".git")
	parts := strings.FieldsFunc(s, func(r rune) bool { return r == '/' || r == ':' || r == '\\' })
	if len(parts) == 0 {
		return ""
	}
	name := safeName(parts[len(parts)-1])
	switch name {
	case "skills", "agent-skills", "claude-skills", "skill", "src", "repo":
		if len(parts) > 1 {
			if owner := safeName(parts[len(parts)-2]); owner != "" {
				name = owner + "-" + name
			}
		}
	}
	return name
}

func safeName(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '.', r == '_', r == '-':
			b.WriteRune(r)
		default:
			b.WriteRune('-')
		}
	}
	return strings.Trim(b.String(), "-._")
}

// clone runs git clone --depth 1. Hooks are switched off (a clone runs the
// user's template hooks otherwise), prompts are off so a private URL fails
// instead of hanging, and LFS downloads wait.
func clone(ctx context.Context, url, dest string) error {
	if _, err := exec.LookPath("git"); err != nil {
		return errors.New("git is not installed. Install git, or clone the pack yourself and add the folder")
	}
	cmd := exec.CommandContext(ctx, "git", "-c", "core.hooksPath=/dev/null", "-c", "protocol.ext.allow=never",
		"clone", "--depth", "1", "--single-branch", "--no-tags", "--quiet", "--", url, dest)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_LFS_SKIP_SMUDGE=1", "GIT_ALLOW_PROTOCOL=https:http:ssh:git:file")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(redactText(stderr.String(), url))
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("git clone %s failed: %s", redact(url), msg)
	}
	return nil
}

func gitHead(ctx context.Context, dir string) string {
	if _, err := os.Stat(filepath.Join(dir, ".git")); err != nil {
		return ""
	}
	out, err := exec.CommandContext(ctx, "git", "-C", dir, "rev-parse", "HEAD").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// redact drops a user name and token from a URL before it is saved or shown.
func redact(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.User == nil {
		return raw
	}
	u.User = nil
	return u.String()
}

func redactText(text, raw string) string {
	if u, err := url.Parse(raw); err == nil && u.User != nil {
		if p, ok := u.User.Password(); ok && p != "" {
			text = strings.ReplaceAll(text, p, "***")
		}
		text = strings.ReplaceAll(text, u.User.String()+"@", "")
	}
	return text
}

// check walks a pack and refuses links that lead out of it, odd files and
// files too big for a how-to pack. git's own folder is left to git.
func check(dir string) error {
	var total int64
	files := 0
	return filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return fmt.Errorf("can't read %s: %v", path, err)
		}
		rel, _ := filepath.Rel(dir, path)
		if d.IsDir() {
			if d.Name() == ".git" && path != dir {
				return filepath.SkipDir
			}
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return fmt.Errorf("can't read %s: %v", path, err)
		}
		switch {
		case info.Mode()&os.ModeSymlink != 0:
			target, err := os.Readlink(path)
			if err != nil {
				return fmt.Errorf("can't read the link %s: %v", rel, err)
			}
			if !inside(dir, path, target) {
				return fmt.Errorf("refused: %s is a link to %s, outside the pack", rel, target)
			}
		case info.Mode().IsRegular():
			if info.Size() > maxFile {
				return fmt.Errorf("refused: %s is %d MB; a pack file may be at most %d MB", rel, info.Size()>>20, maxFile>>20)
			}
			total += info.Size()
			files++
			if total > maxTotal || files > maxFiles {
				return fmt.Errorf("refused: the pack is over %d MB or %d files", maxTotal>>20, maxFiles)
			}
		default:
			return fmt.Errorf("refused: %s is not a plain file or folder", rel)
		}
		return nil
	})
}

// inside reports whether a link at path with this target stays in root.
func inside(root, path, target string) bool {
	if filepath.IsAbs(target) {
		return false
	}
	rel, err := filepath.Rel(root, filepath.Join(filepath.Dir(path), target))
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// copyTree copies a local pack (git's folder left out). Links are copied as
// links, never followed, so check sees them.
func copyTree(src, dest string) error {
	return filepath.WalkDir(src, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return fmt.Errorf("can't read %s: %v", path, err)
		}
		rel, _ := filepath.Rel(src, path)
		to := filepath.Join(dest, rel)
		if d.IsDir() {
			if d.Name() == ".git" && path != src {
				return filepath.SkipDir
			}
			return os.MkdirAll(to, 0o755)
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		switch {
		case info.Mode()&os.ModeSymlink != 0:
			target, err := os.Readlink(path)
			if err != nil {
				return err
			}
			if !inside(src, path, target) {
				return fmt.Errorf("refused: %s is a link to %s, outside the pack", rel, target)
			}
			return os.Symlink(target, to)
		case info.Mode().IsRegular():
			if info.Size() > maxFile {
				return fmt.Errorf("refused: %s is %d MB; a pack file may be at most %d MB", rel, info.Size()>>20, maxFile>>20)
			}
			return copyFile(path, to, info.Mode().Perm())
		}
		return fmt.Errorf("refused: %s is not a plain file or folder", rel)
	})
}

func copyFile(from, to string, perm os.FileMode) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(to, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm|0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}
