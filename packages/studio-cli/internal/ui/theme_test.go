package ui

import (
	"bytes"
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
