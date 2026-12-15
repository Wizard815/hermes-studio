package ui

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// Theme is the handful of colours the screen uses, as SGR codes.
type Theme struct {
	Title  string // the name in the banner, tool names
	Accent string // the dot before a tool call, the question mark
	Prompt string // the › before what you type
	Warn   string // errors and "Careful"
	Dim    string // side notes, tool output
	About  string // one line for /theme
}

// Themes are the built-in looks. "default" uses the terminal's own 8 colours;
// the others use the 256-colour table, which nearly every terminal has.
var Themes = map[string]Theme{
	"default": {Title: "1", Accent: "33", Prompt: "36", Warn: "31", Dim: "2", About: "your terminal's own colours"},
	"light":   {Title: "1;38;5;236", Accent: "38;5;25", Prompt: "38;5;28", Warn: "38;5;124", Dim: "38;5;243", About: "for a white or pale terminal"},
	"dark":    {Title: "1;38;5;255", Accent: "38;5;75", Prompt: "38;5;114", Warn: "38;5;203", Dim: "38;5;245", About: "for a black terminal: bright and clear"},
	"forest":  {Title: "1;38;5;150", Accent: "38;5;71", Prompt: "38;5;114", Warn: "38;5;173", Dim: "38;5;101", About: "moss, leaf and bark"},
	"meadow":  {Title: "1;38;5;186", Accent: "38;5;179", Prompt: "38;5;108", Warn: "38;5;168", Dim: "38;5;245", About: "sage green with wheat and wildflower"},
	"autumn":  {Title: "1;38;5;222", Accent: "38;5;166", Prompt: "38;5;136", Warn: "38;5;160", Dim: "38;5;95", About: "fallen leaves: rust, amber and plum"},
	"ocean":   {Title: "1;38;5;159", Accent: "38;5;38", Prompt: "38;5;80", Warn: "38;5;209", Dim: "38;5;67", About: "deep water, teal and coral"},
	"frost":   {Title: "1;38;5;195", Accent: "38;5;153", Prompt: "38;5;110", Warn: "38;5;211", Dim: "38;5;103", About: "ice blue on a winter morning"},
	"desert":  {Title: "1;38;5;223", Accent: "38;5;180", Prompt: "38;5;137", Warn: "38;5;167", Dim: "38;5;144", About: "sand, clay and dry sage"},
	"castle":  {Title: "1;38;5;180", Accent: "38;5;178", Prompt: "38;5;139", Warn: "38;5;160", Dim: "38;5;245", About: "stone grey, gold and royal purple"},
	"dungeon": {Title: "1;38;5;250", Accent: "38;5;208", Prompt: "38;5;66", Warn: "38;5;124", Dim: "38;5;243", About: "torchlight on dark stone"},
	"tavern":  {Title: "1;38;5;215", Accent: "38;5;130", Prompt: "38;5;172", Warn: "38;5;124", Dim: "38;5;137", About: "oak, ale and candle light"},
}

// ThemeNames lists the built-in themes: default, light and dark first, then the rest by name.
func ThemeNames() []string {
	first := []string{"default", "light", "dark"}
	names := make([]string, 0, len(Themes))
	for n := range Themes {
		if n != "default" && n != "light" && n != "dark" {
			names = append(names, n)
		}
	}
	sort.Strings(names)
	return append(first, names...)
}

// PickTheme returns the named theme with the person's own colours on top.
// colours maps title, accent, prompt, warn or dim to "#rrggbb" or a number
// from the 256-colour table. An unknown name or colour is an error, and the
// default theme comes back with it so the screen still works.
func PickTheme(name string, colours map[string]string) (Theme, error) {
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "" {
		name = "default"
	}
	t, ok := Themes[name]
	if !ok {
		return Themes["default"], fmt.Errorf("no theme %q. Themes: %s", name, strings.Join(ThemeNames(), ", "))
	}
	for k, v := range colours {
		code, err := colourCode(v)
		if err != nil {
			return Themes["default"], fmt.Errorf("colors.%s: %v", k, err)
		}
		switch strings.ToLower(k) {
		case "title":
			t.Title = "1;" + code
		case "accent":
			t.Accent = code
		case "prompt":
			t.Prompt = code
		case "warn":
			t.Warn = code
		case "dim":
			t.Dim = code
		default:
			return Themes["default"], fmt.Errorf("colors.%s: the parts are title, accent, prompt, warn and dim", k)
		}
	}
	return t, nil
}

// colourCode turns "#rrggbb" or "0".."255" into an SGR code. Nothing else
// gets through, so a config file can't put escape codes on the screen.
func colourCode(v string) (string, error) {
	v = strings.TrimSpace(v)
	if strings.HasPrefix(v, "#") && len(v) == 7 {
		n, err := strconv.ParseUint(v[1:], 16, 32)
		if err != nil {
			return "", fmt.Errorf("%q is not a colour like #7fa650", v)
		}
		return fmt.Sprintf("38;2;%d;%d;%d", n>>16&255, n>>8&255, n&255), nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 || n > 255 {
		return "", fmt.Errorf("%q is not a colour: use #rrggbb or a number from 0 to 255", v)
	}
	return fmt.Sprintf("38;5;%d", n), nil
}
