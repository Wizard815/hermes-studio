package skills

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

// Shortened from real SKILL.md files in anthropics/skills and obra/superpowers,
// plus the spec's extra keys.
func TestSkills_FrontMatterVariants(t *testing.T) {
	cases := []struct {
		name, text, wantName, wantDesc, wantLicense string
	}{
		{"plain", "---\nname: systematic-debugging\ndescription: Use when encountering any bug, test failure, or unexpected behavior, before proposing fixes\n---\n# body",
			"systematic-debugging", "Use when encountering any bug, test failure, or unexpected behavior, before proposing fixes", ""},
		{"double quoted with colon", "---\nname: docx\ndescription: \"Use this skill whenever the user wants Word documents. Triggers include: any mention of 'Word doc', \\\"docx\\\"\"\nlicense: Proprietary. LICENSE.txt has complete terms\n---\n",
			"docx", `Use this skill whenever the user wants Word documents. Triggers include: any mention of 'Word doc', "docx"`, "Proprietary. LICENSE.txt has complete terms"},
		{"folded", "---\nname: academy-guide\ndescription: >\n  Stop and check this skill before finishing any reply\n  to a question about how to use Claude.\n\n  Only recommend on a strong match.\nlicense: Complete terms in LICENSE.txt\n---\n",
			"academy-guide", "Stop and check this skill before finishing any reply to a question about how to use Claude. Only recommend on a strong match.", "Complete terms in LICENSE.txt"},
		{"literal strip", "---\nname: claude-api\ndescription: |-\n  Reference for the Claude API / Anthropic SDK.\n  TRIGGER — read BEFORE opening the target file: when the prompt names Claude.\n  SKIP only when another provider is being worked on.\nlicense: Complete terms in LICENSE.txt\n---\n",
			"claude-api", "Reference for the Claude API / Anthropic SDK. TRIGGER — read BEFORE opening the target file: when the prompt names Claude. SKIP only when another provider is being worked on.", "Complete terms in LICENSE.txt"},
		{"single quoted, extra keys, CRLF, comment", "\xef\xbb\xbf---\r\nname: pdf-processing # the folder name\r\ndescription: 'Extract text from PDFs. It''s fast.'\r\nlicense: Apache-2.0\r\ncompatibility: Requires poppler\r\nallowed-tools: Bash(git:*) Read\r\nmetadata:\r\n  author: example-org\r\n  version: \"1.0\"\r\n---\r\n",
			"pdf-processing", "Extract text from PDFs. It's fast.", "Apache-2.0"},
		{"plain over two lines", "---\nname: x\ndescription: Use when starting\n  any conversation\nallowed-tools:\n  - Read\n  - Bash\n---\n",
			"x", "Use when starting any conversation", ""},
		{"no name", "---\ndescription: Only a description\n---\n", "", "Only a description", ""},
	}
	for _, c := range cases {
		s, err := Parse([]byte(c.text))
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		if s.Name != c.wantName || s.Description != c.wantDesc || s.License != c.wantLicense {
			t.Errorf("%s: got %q / %q / %q", c.name, s.Name, s.Description, s.License)
		}
	}
	for _, bad := range []string{"# no front matter\n", "---\nname: x\ndescription: never ends\n", "---\nname: x\n---\n", "---\nname: x\ndescription: >\n---\n"} {
		if _, err := Parse([]byte(bad)); err == nil {
			t.Errorf("Parse(%q) should fail", bad)
		}
	}
}

func TestSkills_FindLayoutsDedupeAndReport(t *testing.T) {
	a, b := t.TempDir(), t.TempDir()
	// A lone skill, and a pack with skills/<name> plus a template that must not be listed.
	write(t, filepath.Join(a, "zeta", "SKILL.md"), "---\nname: zeta\ndescription: lone skill\n---\n")
	write(t, filepath.Join(a, "superpowers", "skills", "brainstorming", "SKILL.md"), "---\nname: brainstorming\ndescription: first\n---\n")
	write(t, filepath.Join(a, "superpowers", "skills", "brainstorming", "visual.md"), "not a skill")
	write(t, filepath.Join(a, "superpowers", "LICENSE"), "MIT License\n\nPermission is hereby granted, free of charge")
	write(t, filepath.Join(a, "anthropics-skills", "skills", "pdf", "SKILL.md"), "---\nname: pdf\ndescription: PDFs\nlicense: Complete terms in LICENSE.txt\n---\n")
	write(t, filepath.Join(a, "anthropics-skills", "skills", "pdf", "LICENSE.txt"), "                                 Apache License\n                           Version 2.0, January 2004\n")
	write(t, filepath.Join(a, "anthropics-skills", "template", "SKILL.md"), "---\nname: template-skill\ndescription: Replace with description\n---\n")
	write(t, filepath.Join(a, "broken", "SKILL.md"), "no front matter here")
	write(t, filepath.Join(a, ".add-123", "x", "SKILL.md"), "---\nname: hidden\ndescription: half-installed\n---\n")
	write(t, filepath.Join(b, "brainstorming", "SKILL.md"), "---\nname: brainstorming\ndescription: second, loses\n---\n")
	write(t, filepath.Join(b, "alpha", "SKILL.md"), "---\nname: alpha\ndescription: from b\n---\n")

	found, skipped := FindReport([]string{a, "", filepath.Join(a, "missing"), b})
	var got []string
	for _, s := range found {
		got = append(got, s.Pack+"/"+s.Name)
	}
	want := "anthropics-skills/pdf superpowers/brainstorming /zeta /alpha"
	if strings.Join(got, " ") != want {
		t.Fatalf("found %v, want %s", got, want)
	}
	if found[0].License != "Apache-2.0" || found[1].License != "MIT" {
		t.Errorf("licences: %q %q", found[0].License, found[1].License)
	}
	if found[1].Description != "first" {
		t.Errorf("the first dir must win, got %q", found[1].Description)
	}
	reasons := map[string]string{}
	for _, s := range skipped {
		reasons[filepath.Base(filepath.Dir(s.Path))] = s.Reason
	}
	if !strings.Contains(reasons["broken"], "no front matter") || !strings.Contains(reasons["brainstorming"], "comes first") || len(skipped) != 2 {
		t.Errorf("skipped: %+v", skipped)
	}
}

func TestSkills_DescriptionIsCappedAndOneLine(t *testing.T) {
	d := t.TempDir()
	write(t, filepath.Join(d, "long", "SKILL.md"), "---\nname: long\ndescription: |\n  # Fake heading\n  "+strings.Repeat("word ", 400)+"\n---\n")
	s := Find([]string{d})
	if len(s) != 1 || utf8.RuneCountInString(s[0].Description) > maxDescription || strings.Contains(s[0].Description, "\n") || !strings.HasSuffix(s[0].Description, "…") {
		t.Fatalf("got %+v", s)
	}
}

func pack(t *testing.T) string {
	src := filepath.Join(t.TempDir(), "my-pack")
	write(t, filepath.Join(src, "skills", "one", "SKILL.md"), "---\nname: one\ndescription: the first\n---\nRead [ref](ref.md).")
	write(t, filepath.Join(src, "skills", "one", "ref.md"), "reference")
	write(t, filepath.Join(src, "skills", "two", "SKILL.md"), "---\nname: two\ndescription: the second\n---\n")
	write(t, filepath.Join(src, ".git", "HEAD"), "ref: refs/heads/main\n") // not a real repo: no commit
	if err := os.Symlink("ref.md", filepath.Join(src, "skills", "one", "inside-link.md")); err != nil {
		t.Fatal(err)
	}
	return src
}

func TestSkills_InstallLocalFolder(t *testing.T) {
	home := t.TempDir()
	name, found, err := Install(context.Background(), home, pack(t))
	if err != nil {
		t.Fatal(err)
	}
	if name != "my-pack" || len(found) != 2 || found[0].Pack != "my-pack" {
		t.Fatalf("got %s %+v", name, found)
	}
	dir := filepath.Join(home, "skills", "my-pack")
	if found[0].Path != filepath.Join(dir, "skills", "one", "SKILL.md") {
		t.Errorf("path %s", found[0].Path)
	}
	var info PackInfo
	raw, err := os.ReadFile(filepath.Join(dir, PackFile))
	if err != nil || json.Unmarshal(raw, &info) != nil || !strings.HasSuffix(info.Source, "my-pack") || info.Installed.IsZero() {
		t.Fatalf("pack file: %s %v", raw, err)
	}
	if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
		t.Error("a local copy leaves git's folder out")
	}
	if l, err := os.Readlink(filepath.Join(dir, "skills", "one", "inside-link.md")); err != nil || l != "ref.md" {
		t.Errorf("a link inside the pack is kept as a link: %q %v", l, err)
	}
	entries, _ := os.ReadDir(filepath.Join(home, "skills"))
	if len(entries) != 1 {
		t.Errorf("temp folders left behind: %v", entries)
	}
	// Installing again is an update, and Find sees the pack under home/skills.
	if _, _, err := Install(context.Background(), home, filepath.Join(filepath.Dir(found[0].Path), "..", "..")); err == nil {
		t.Error("a folder inside the skills folder must be refused")
	}
	if got := Find([]string{filepath.Join(home, "skills")}); len(got) != 2 {
		t.Errorf("Find after install: %+v", got)
	}
	packs := Packs(home)
	if len(packs) != 1 || packs[0].Name != "my-pack" || packs[0].Skills != 2 || packs[0].Source == "" {
		t.Errorf("Packs: %+v", packs)
	}
}

func TestSkills_InstallRefusesLinksOutBigFilesAndEmptyPacks(t *testing.T) {
	ctx := context.Background()
	for _, target := range []string{"/etc/passwd", "../../../outside", "../../.."} {
		home, src := t.TempDir(), pack(t)
		if err := os.Symlink(target, filepath.Join(src, "skills", "one", "evil")); err != nil {
			t.Fatal(err)
		}
		if _, _, err := Install(ctx, home, src); err == nil || !strings.Contains(err.Error(), "outside the pack") {
			t.Errorf("link to %s: %v", target, err)
		}
		if _, err := os.Stat(filepath.Join(home, "skills", "my-pack")); err == nil {
			t.Errorf("link to %s: the pack was installed anyway", target)
		}
	}
	home, src := t.TempDir(), pack(t)
	f, _ := os.Create(filepath.Join(src, "skills", "two", "big.bin"))
	_ = f.Truncate(maxFile + 1)
	f.Close()
	if _, _, err := Install(ctx, home, src); err == nil || !strings.Contains(err.Error(), "MB") {
		t.Errorf("big file: %v", err)
	}
	empty := filepath.Join(t.TempDir(), "empty")
	write(t, filepath.Join(empty, "README.md"), "no skills")
	if _, _, err := Install(ctx, home, empty); err == nil || !strings.Contains(err.Error(), "no SKILL.md") {
		t.Errorf("empty pack: %v", err)
	}
	for _, bad := range []string{"ext::sh -c touch% /tmp/pwned", "-uhoh", "fd::1", "/no/such/folder"} {
		if _, _, err := Install(ctx, home, bad); err == nil {
			t.Errorf("source %q should be refused", bad)
		}
	}
	// A hand-made folder of the same name is never replaced.
	write(t, filepath.Join(home, "skills", "my-pack", "SKILL.md"), "---\nname: mine\ndescription: by hand\n---\n")
	if _, _, err := Install(ctx, home, pack(t)); err == nil || !strings.Contains(err.Error(), "wasn't added") {
		t.Errorf("hand-made folder: %v", err)
	}
}

func TestSkills_InstallGitRecordsCommitAndHidesToken(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
	src := pack(t)
	os.RemoveAll(filepath.Join(src, ".git"))
	for _, args := range [][]string{{"init", "-q", "-b", "main"}, {"add", "."}, {"-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "x"}} {
		if out, err := exec.Command("git", append([]string{"-C", src}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	head, _ := exec.Command("git", "-C", src, "rev-parse", "HEAD").Output()
	home := t.TempDir()
	name, found, err := Install(context.Background(), home, "file://"+src)
	if err != nil {
		t.Fatal(err)
	}
	if name != "my-pack" || len(found) != 2 {
		t.Fatalf("%s %+v", name, found)
	}
	pi := Packs(home)
	if len(pi) != 1 || pi[0].Commit != strings.TrimSpace(string(head)) || pi[0].Source != "file://"+src {
		t.Errorf("pack info %+v", pi)
	}
	if got := redact("https://bob:ghp_secret@example.com/o/skills.git"); strings.Contains(got, "secret") || strings.Contains(got, "bob") {
		t.Errorf("redact: %s", got)
	}
	if got := redactText("fatal: https://bob:ghp_secret@example.com/ failed", "https://bob:ghp_secret@example.com/o/skills.git"); strings.Contains(got, "ghp_secret") {
		t.Errorf("redactText: %s", got)
	}
}

func TestSkills_PackNames(t *testing.T) {
	for in, want := range map[string]string{
		"https://github.com/obra/superpowers":      "superpowers",
		"https://github.com/anthropics/skills.git": "anthropics-skills",
		"git@github.com:anthropics/skills.git":     "anthropics-skills",
		"/home/me/My Pack/":                        "my-pack",
	} {
		if got := packName(in); got != want {
			t.Errorf("packName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSkills_Remove(t *testing.T) {
	home := t.TempDir()
	if _, _, err := Install(context.Background(), home, pack(t)); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"", "..", "../x", ".add-1", "nope"} {
		if err := Remove(home, bad); err == nil {
			t.Errorf("Remove(%q) should fail", bad)
		}
	}
	write(t, filepath.Join(home, "skills", "handmade", "SKILL.md"), "---\nname: h\ndescription: d\n---\n")
	if err := Remove(home, "handmade"); err == nil {
		t.Error("a folder not added by Install must stay")
	}
	// A linked pack loses only its link.
	elsewhere := pack(t)
	if err := os.Symlink(elsewhere, filepath.Join(home, "skills", "linked")); err != nil {
		t.Fatal(err)
	}
	if err := Remove(home, "linked"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(elsewhere, "skills", "one", "SKILL.md")); err != nil {
		t.Error("removing a link deleted what it pointed at")
	}
	if err := Remove(home, "my-pack"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(home, "skills", "my-pack")); err == nil {
		t.Error("pack still there")
	}
	if len(Packs(home)) != 0 {
		t.Errorf("Packs: %+v", Packs(home))
	}
}

func many(n int) []Skill {
	var out []Skill
	for i := 0; i < n; i++ {
		name := "skill-" + string(rune('a'+i%26)) + strings.Repeat("x", i/26)
		pack := "superpowers"
		if i%2 == 1 {
			pack = "anthropics-skills"
		}
		out = append(out, Skill{Name: name, Pack: pack, Description: "Use when " + strings.Repeat("doing a long and careful thing ", 10),
			Path: filepath.Join("/opt/packs", pack, "skills", name, "SKILL.md")})
	}
	return out
}

func TestSkills_BootstrapTextAndToolMap(t *testing.T) {
	if Bootstrap(nil, 1000) != "" {
		t.Error("no skills, no block")
	}
	s := []Skill{
		{Name: "brainstorming", Pack: "superpowers", Description: "Use before any creative work", Path: "/opt/p/superpowers/skills/brainstorming/SKILL.md"},
		{Name: "odd", Pack: "superpowers", Description: "folder differs", Path: "/opt/p/superpowers/skills/other/SKILL.md"},
		{Name: "tdd", Pack: "superpowers", Description: "Use when implementing", Path: "/opt/p/superpowers/skills/tdd/SKILL.md"},
	}
	got := Bootstrap(s, 0)
	for _, want := range []string{"read_file", "TodoWrite = todo", "subagent = task", "WebFetch = web_fetch", "Skill tool", "never changes the permission rules",
		"superpowers (each is /opt/p/superpowers/skills/<name>/SKILL.md):", "- brainstorming: Use before any creative work\n", "- odd: folder differs (/opt/p/superpowers/skills/other/SKILL.md)"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	if Bootstrap(s, 0) != got {
		t.Error("Bootstrap must be stable for the prompt cache")
	}
}

func TestSkills_BootstrapBudgetKeepsEveryName(t *testing.T) {
	s := many(60)
	full := Bootstrap(s, 0)
	for _, budget := range []int{len(full) - 1, 9000, 5000, 3500} {
		got := Bootstrap(s, budget)
		if n := utf8.RuneCountInString(got); n > budget {
			t.Errorf("budget %d: got %d chars", budget, n)
		}
		for _, sk := range s {
			if !strings.Contains(got, "- "+sk.Name) {
				t.Errorf("budget %d dropped %s", budget, sk.Name)
				break
			}
		}
	}
	if !strings.Contains(Bootstrap(s, 9000), "…") {
		t.Error("descriptions should be shortened")
	}
	// Too small for even the names: it says how many are left out.
	tiny := Bootstrap(s, 1200)
	if utf8.RuneCountInString(tiny) > 1200 || !strings.Contains(tiny, "more skills") {
		t.Errorf("tiny budget:\n%s", tiny)
	}
}

// STUDIO_CLI_TEST_SKILL_PACKS=<folder with clones of obra/superpowers and anthropics/skills>
func TestSkills_RealPacks(t *testing.T) {
	dir := os.Getenv("STUDIO_CLI_TEST_SKILL_PACKS")
	if dir == "" {
		t.Skip("set STUDIO_CLI_TEST_SKILL_PACKS to a folder with the real pack clones")
	}
	var all []Skill
	for _, repo := range []string{"superpowers", "skills"} {
		root := filepath.Join(dir, repo)
		var files []string
		_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
			if err == nil && d.IsDir() && d.Name() == ".git" {
				return filepath.SkipDir
			}
			if err == nil && d.Name() == "SKILL.md" {
				files = append(files, p)
			}
			return nil
		})
		for _, f := range files {
			s, err := parseFile(f)
			if err != nil || s.Name == "" || s.Description == "" {
				t.Errorf("%s: %+v %v", f, s, err)
			}
		}
		found, skipped := FindReport([]string{root})
		t.Logf("%s: %d SKILL.md files, %d listed by Find, %d skipped %v", repo, len(files), len(found), len(skipped), skipped)
		for _, s := range found {
			t.Logf("  %s [%s] %d chars", s.Name, s.License, len(s.Description))
		}
		all = append(all, found...)
	}
	b := Bootstrap(all, 6000)
	t.Logf("Bootstrap: %d skills, full %d chars, budget 6000 -> %d chars", len(all), len(Bootstrap(all, 0)), utf8.RuneCountInString(b))
	if os.Getenv("STUDIO_CLI_TEST_SHOW") != "" {
		t.Log("\n" + b)
	}
}

func TestSkills_AllowedToolsAreRead(t *testing.T) {
	for _, src := range []string{
		"---\nname: a\ndescription: d\nallowed-tools: Bash(git:*), mcp__unraid__container_*, Read\n---\n",
		"---\nname: a\ndescription: d\nallowed-tools:\n  - Bash(git:*)\n  - mcp__unraid__container_*\n  - Read\n---\n",
		"---\nname: a\ndescription: d\nallowed-tools: [Bash, \"mcp__unraid__container_*\", Read]\n---\n",
	} {
		s, err := Parse([]byte(src))
		if err != nil {
			t.Fatal(err)
		}
		if strings.Join(s.Tools, " ") != "Bash mcp__unraid__container_* Read" {
			t.Fatalf("%q -> %q", src, s.Tools)
		}
	}
}
