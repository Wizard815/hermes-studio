package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func clean(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("STUDIO_CLI_HOME", home)
	for _, k := range []string{"STUDIO_CLI_BASE_URL", "STUDIO_CLI_API_KEY", "STUDIO_CLI_MODEL", "STUDIO_CLI_MODE", "ARGOS_URL", "ARGOS_API_KEY", "STUDIO_RADIO_URL", "STUDIO_RADIO_KEY", "STUDIO_WORKSHOP_URL", "STUDIO_WORKSHOP_KEY", "HERMES_WEB_UI_URL", "STUDIO_CLI_SEARCH_URL", "STUDIO_CLI_VISION_MODEL", "STUDIO_CLI_ARGOS_MCP"} {
		t.Setenv(k, "")
	}
	return home
}

func TestConfig_NothingSetSaysHowToStart(t *testing.T) {
	clean(t)
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := c.Active(); err == nil || !strings.Contains(err.Error(), "ithaca setup") {
		t.Fatalf("got %v", err)
	}
	if c.Mode != "ask" || c.Tools != "standard" {
		t.Fatalf("defaults: %+v", c)
	}
}

func TestConfig_StudioEnvNamesWireTheHouse(t *testing.T) {
	clean(t)
	t.Setenv("ARGOS_URL", "http://argos:8080/v1/")
	t.Setenv("ARGOS_API_KEY", "ak")
	t.Setenv("STUDIO_RADIO_URL", "http://radio:8170/")
	t.Setenv("STUDIO_RADIO_KEY", "desk")
	t.Setenv("STUDIO_WORKSHOP_URL", "http://workshop:8175")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	p, key, name, err := c.Active()
	if err != nil || p.BaseURL != "http://argos:8080/v1/" || key != "ak" || name != "env" || c.ArgosURL != "http://argos:8080" {
		t.Fatalf("provider %+v key %q name %q argos %q err %v", p, key, name, c.ArgosURL, err)
	}
	radio, shop := c.MCP["radio"], c.MCP["workshop"]
	if radio.URL != "http://radio:8170/mcp" || radio.Headers["Authorization"] != "Bearer ${STUDIO_RADIO_KEY}" || shop.URL != "http://workshop:8175/mcp" || len(shop.Headers) != 0 {
		t.Fatalf("radio %+v workshop %+v", radio, shop)
	}
	if Expand(radio.Headers["Authorization"]) != "Bearer desk" {
		t.Fatal("the key isn't filled in from the environment")
	}
	// Money apps never get a desk: nothing adds Coinpile, Firefly or Plaid.
	for name := range c.MCP {
		if name != "radio" && name != "workshop" {
			t.Fatalf("unexpected server %s", name)
		}
	}
}

func TestConfig_SaveKeepsSecretsAndEnvOut(t *testing.T) {
	home := clean(t)
	t.Setenv("STUDIO_CLI_BASE_URL", "http://x/v1")
	t.Setenv("STUDIO_CLI_API_KEY", "super-secret")
	t.Setenv("STUDIO_RADIO_URL", "http://radio")
	t.Setenv("STUDIO_RADIO_KEY", "desk-secret")
	c, _ := Load()
	c.Providers["argos"] = Provider{BaseURL: "http://argos/v1", KeyEnv: "ARGOS_API_KEY", Model: "big"}
	c.MCP["mine"] = MCPServer{URL: "http://mine/mcp", From: "config"}
	if err := c.Save(); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(home, "config.json"))
	s := string(raw)
	if strings.Contains(s, "secret") || strings.Contains(s, "http://x/v1") || strings.Contains(s, "radio") || !strings.Contains(s, "http://mine/mcp") || !strings.Contains(s, "ARGOS_API_KEY") {
		t.Fatalf("saved file:\n%s", s)
	}
	if st, _ := os.Stat(filepath.Join(home, "config.json")); st.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", st.Mode())
	}
	t.Setenv("STUDIO_CLI_BASE_URL", "")
	c2, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if p, _, name, _ := c2.Active(); name != "argos" || p.Model != "big" || c2.ModelName() != "big" {
		t.Fatalf("reloaded: %+v %s", p, name)
	}
}

func TestConfig_ProjectMCPFile(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, ".mcp.json"), []byte(`{"mcpServers":{"a":{"command":"npx","args":["x"]},"b":{"type":"http","url":"http://b/mcp"}}}`), 0o644)
	servers, path := ProjectMCP(dir)
	if len(servers) != 2 || servers["a"].Command != "npx" || servers["b"].URL != "http://b/mcp" || path == "" {
		t.Fatalf("got %+v", servers)
	}
	if s, _ := ProjectMCP(t.TempDir()); s != nil {
		t.Fatal("a folder without the file has no servers")
	}
}

func TestConfig_SetKeyKeepsTheRestAndNoEnvValues(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "config.json")
	if err := os.WriteFile(path, []byte(`{"model":"house","permissions":{"allow":["bash:go test *"]}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("STUDIO_CLI_HOME", home)
	t.Setenv("STUDIO_CLI_MODE", "full")
	t.Setenv("STUDIO_CLI_THEME", "castle")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.Theme != "castle" {
		t.Fatalf("theme from env: %q", c.Theme)
	}
	if err := c.SetKey("theme", "forest"); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(path)
	got := string(raw)
	for _, want := range []string{`"theme": "forest"`, `"model": "house"`, `go test *`} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %s in %s", want, got)
		}
	}
	if strings.Contains(got, "full") {
		t.Errorf("an env value was written to the file: %s", got)
	}
}

func TestConfig_WorkshopSettingsWinOverEnvAndBecomeTheMCPServer(t *testing.T) {
	home := t.TempDir()
	t.Setenv("STUDIO_CLI_HOME", home)
	t.Setenv("STUDIO_WORKSHOP_URL", "http://env-workshop:8175")
	t.Setenv("STUDIO_WORKSHOP_KEY", "env-key")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if u, k, _, from := c.WorkshopAddr(); u != "http://env-workshop:8175" || k != "env-key" || from != "STUDIO_WORKSHOP_URL" {
		t.Fatalf("env: %s %s %s", u, k, from)
	}
	if c.MCP["workshop"].URL != "http://env-workshop:8175/mcp" {
		t.Fatalf("mcp from env: %+v", c.MCP["workshop"])
	}
	env, err := c.KeyFor("workshop", "wks_page_key")
	if err != nil {
		t.Fatal(err)
	}
	if err := c.UseWorkshop("http://unraid:8175/", env); err != nil {
		t.Fatal(err)
	}
	if s := c.MCP["workshop"]; s.URL != "http://unraid:8175/mcp" || s.Headers["Authorization"] != "Bearer ${STUDIO_CLI_KEY_WORKSHOP}" || Expand(s.Headers["Authorization"]) != "Bearer wks_page_key" {
		t.Fatalf("mcp from settings: %+v", s)
	}
	// A new run reads it back; the key is not in config.json.
	c2, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if u, k, _, from := c2.WorkshopAddr(); u != "http://unraid:8175" || k != "wks_page_key" || from != "settings" {
		t.Fatalf("after load: %s %s %s", u, k, from)
	}
	raw, _ := os.ReadFile(filepath.Join(home, "config.json"))
	if strings.Contains(string(raw), "wks_page_key") {
		t.Fatal("the key is in config.json")
	}
	c2.Workshop.Off = true
	if u, _, _, from := c2.WorkshopAddr(); u != "" || from != "off" {
		t.Fatal("off must turn Workshop off, env included")
	}
}

func TestConfig_OldHomeMovesOnce(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("STUDIO_CLI_HOME", "")
	old := filepath.Join(home, ".studio-cli")
	if err := os.MkdirAll(old, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(old, "keys.env"), []byte("A=b\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(home, ".ithaca")
	for range 2 {
		if got := Home(); got != want {
			t.Fatalf("Home() = %s, want %s", got, want)
		}
	}
	for _, dir := range []string{want, old} { // the old path still reaches the same files
		if b, err := os.ReadFile(filepath.Join(dir, "keys.env")); err != nil || string(b) != "A=b\n" {
			t.Fatalf("%s: %q %v", dir, b, err)
		}
	}
}

func TestConfig_NewHomeWins(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("STUDIO_CLI_HOME", "")
	for _, d := range []string{".studio-cli", ".ithaca"} {
		if err := os.MkdirAll(filepath.Join(home, d), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if got := Home(); got != filepath.Join(home, ".ithaca") {
		t.Fatal(got)
	}
	if fi, err := os.Lstat(filepath.Join(home, ".studio-cli")); err != nil || !fi.IsDir() {
		t.Fatal("the old folder was touched")
	}
}
