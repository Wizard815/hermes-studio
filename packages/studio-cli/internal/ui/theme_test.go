package ui

import (
	"bytes"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/agent"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/tools"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestUI_ThemesAreWhole(t *testing.T) {
	for _, n := range ThemeNames() {
		th := Themes[n]
		for part, code := range map[string]string{"title": th.Title, "accent": th.Accent, "prompt": th.Prompt, "warn": th.Warn, "dim": th.Dim} {
			if code == "" || strings.Trim(code, "0123456789;") != "" {
				t.Errorf("theme %s: %s is %q", n, part, code)
			}
		}
		if th.About == "" {
			t.Errorf("theme %s has no About line", n)
		}
	}
	if len(ThemeNames()) != 12 || len(Themes) != 12 {
		t.Errorf("want 12 themes, got %v", ThemeNames())
	}
	if ThemeNames()[0] != "default" {
		t.Errorf("default should be listed first: %v", ThemeNames())
	}
}

func TestUI_PickThemeAndOwnColours(t *testing.T) {
	th, err := PickTheme("Forest", map[string]string{"accent": "#7fa650", "dim": "101"})
	if err != nil {
		t.Fatal(err)
	}
	if th.Accent != "38;2;127;166;80" || th.Dim != "38;5;101" || th.Prompt != Themes["forest"].Prompt {
		t.Errorf("got %+v", th)
	}
	if th, err := PickTheme("swamp", nil); err == nil || th != Themes["default"] {
		t.Errorf("unknown theme: %+v, %v", th, err)
	}
	// A config file must not be able to put its own escape codes on the screen.
	for _, bad := range []string{"0m\x1b]0;hi\a", "31;5", "#12345g", "256", "-1", ""} {
		if _, err := PickTheme("castle", map[string]string{"accent": bad}); err == nil {
			t.Errorf("colour %q was accepted", bad)
		}
	}
	if _, err := PickTheme("castle", map[string]string{"sky": "4"}); err == nil {
		t.Error("unknown part was accepted")
	}
}

func TestUI_NoColourMeansNoCodes(t *testing.T) {
	r := &REPL{Out: &bytes.Buffer{}, th: Themes["castle"]}
	if got := r.gold("x") + r.dim("y") + r.cyan("z") + r.red("w") + r.bold("v"); got != "xyzwv" {
		t.Errorf("got %q", got)
	}
	r.color = true
	if got := r.gold("x"); got != "\x1b[38;5;178mx\x1b[0m" {
		t.Errorf("got %q", got)
	}
}

func TestUI_LiteThinkingShowsTheStartOnly(t *testing.T) {
	out := &bytes.Buffer{}
	r := &REPL{Out: out, think: "lite"}
	h := r.Hooks()
	h.Reasoning("\n\nThe user wants the tests fixed.\n")
	h.Reasoning("First I read the file.\nThen I run them.\nThen more.\nAnd more.")
	h.Reasoning(strings.Repeat("x", 2000))
	h.Text("Done.")
	got := out.String()
	if !strings.HasPrefix(got, "✻ The user wants the tests fixed.\nFirst I read the file.\nThen I run them. …\n") || !strings.HasSuffix(got, "Done.") || strings.Contains(got, "xxx") {
		t.Errorf("lite: %q", got)
	}

	out.Reset()
	r = &REPL{Out: out, think: "lite"}
	r.Hooks().Reasoning(strings.Repeat("y", 1000))
	if n := strings.Count(out.String(), "y"); n != liteChars {
		t.Errorf("one long line: %d characters shown", n)
	}

	out.Reset()
	r = &REPL{Out: out, think: "off"}
	r.Hooks().Reasoning("secret plan")
	r.Hooks().Text("Hi.")
	if out.String() != "Hi." {
		t.Errorf("off: %q", out.String())
	}

	out.Reset()
	r = &REPL{Out: out, think: "full"}
	r.Hooks().Reasoning("all of it\nevery line\nto the end\nreally")
	if !strings.Contains(out.String(), "really") {
		t.Errorf("full: %q", out.String())
	}
}

func TestUI_DroppedPicturesAreAttached(t *testing.T) {
	if got, want := dropWords(`look 'at this/my shot.png' and "b c.jpg" plus d\ e.png @f.png`), []string{"look", "at this/my shot.png", "and", "b c.jpg", "plus", "d e.png", "@f.png"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("words: %q", got)
	}
	dir := t.TempDir()
	spaced := filepath.Join(dir, "my shot.png")
	plain := filepath.Join(dir, "plain.png")
	notes := filepath.Join(dir, "notes.txt")
	for _, p := range []string{spaced, plain, notes} {
		if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	r := replIn(t, dir)
	line := "what is this '" + spaced + "' and file://" + plain + " and " + notes + " and plain.png and @plain.png"
	_, got := r.attachments(line)
	// A bare word is not a path (it needs a slash or an @), and a text file is no picture.
	if want := []string{spaced, plain}; !reflect.DeepEqual(got, want) {
		t.Errorf("attached %q, want %q", got, want)
	}
}

func replIn(t *testing.T, dir string) *REPL {
	t.Helper()
	return &REPL{Out: &bytes.Buffer{}, A: &agent.Agent{Env: tools.NewEnv(dir, dir, 10)}}
}
