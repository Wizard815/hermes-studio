package config

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
)

// Keys typed into /settings live in <home>/keys.env (mode 0600), never in
// config.json. They are not put into the process environment, so the model's
// bash does not inherit them: Getenv hands them only to the code that sends
// them to their own server. A variable of the same name in the environment wins.

var (
	keysMu sync.Mutex
	keys   = map[string]string{}
)

const keysFile = "keys.env"

var envName = regexp.MustCompile(`^[A-Z][A-Z0-9_]{2,}$`)

// IsEnvName says whether text looks like the name of an environment variable, not a key.
func IsEnvName(s string) bool { return envName.MatchString(s) }

func loadKeys(home string) {
	keysMu.Lock()
	defer keysMu.Unlock()
	keys = map[string]string{}
	raw, err := os.ReadFile(filepath.Join(home, keysFile))
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(raw), "\n") {
		name, value, ok := strings.Cut(strings.TrimSpace(line), "=")
		if ok && envName.MatchString(name) && value != "" {
			keys[name] = value
		}
	}
}

// Getenv reads a secret by name: the environment first, then the saved keys.
func Getenv(name string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	keysMu.Lock()
	defer keysMu.Unlock()
	return keys[name]
}

// KeyFor turns what the person typed for a key into the name the settings
// keep. A variable's name is kept as it is. Anything else is the key itself:
// it is saved in keys.env under STUDIO_CLI_KEY_<FOR> and that name is returned.
func (c *Config) KeyFor(what, typed string) (string, error) {
	typed = strings.TrimSpace(typed)
	if typed == "" {
		return "", nil
	}
	if IsEnvName(typed) {
		return typed, nil
	}
	if strings.ContainsAny(typed, " \t\r\n") {
		return "", fmt.Errorf("a key has no spaces. Paste the key, or type the name of the variable that holds it")
	}
	name := "STUDIO_CLI_KEY_" + strings.Trim(regexp.MustCompile(`[^A-Z0-9]+`).ReplaceAllString(strings.ToUpper(what), "_"), "_")
	keysMu.Lock()
	defer keysMu.Unlock()
	keys[name] = typed
	names := make([]string, 0, len(keys))
	for n := range keys {
		names = append(names, n)
	}
	sort.Strings(names)
	var b strings.Builder
	b.WriteString("# Keys typed into Studio-cli's /settings. Keep this file to yourself.\n")
	for _, n := range names {
		b.WriteString(n + "=" + keys[n] + "\n")
	}
	if err := os.MkdirAll(c.Home, 0o700); err != nil {
		return "", err
	}
	path := filepath.Join(c.Home, keysFile)
	if err := os.WriteFile(path, []byte(b.String()), 0o600); err != nil {
		return "", err
	}
	return name, os.Chmod(path, 0o600)
}

// DelKey takes one top-level setting out of the config file.
func (c *Config) DelKey(key string) error {
	raw, err := os.ReadFile(c.Path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	doc := map[string]json.RawMessage{}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return fmt.Errorf("%s: %v", c.Path, err)
	}
	if _, ok := doc[key]; !ok {
		return nil
	}
	delete(doc, key)
	out, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(c.Path, append(out, '\n'), 0o600)
}

// SaveProviders writes the model servers and which one is in use. The server
// that came from the environment is never written.
func (c *Config) SaveProviders() error {
	out := map[string]Provider{}
	for n, p := range c.Providers {
		if n != "env" {
			out[n] = p
		}
	}
	if err := c.SetKey("providers", out); err != nil {
		return err
	}
	if c.Provider == "env" {
		return nil
	}
	return c.SetKey("provider", c.Provider)
}

// SaveMCP writes the MCP servers that live in the settings file.
func (c *Config) SaveMCP() error {
	out := map[string]MCPServer{}
	for n, s := range c.MCP {
		if s.From == "config" {
			out[n] = s
		}
	}
	return c.SetKey("mcp", out)
}
