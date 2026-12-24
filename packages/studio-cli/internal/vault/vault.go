// Package vault keeps the keys the person lets their agents use: API tokens,
// passwords and the like. Values are sealed with AES-256-GCM in
// <home>/vault/keys.json; the sealing key is <home>/vault/.key (made once,
// mode 0600) or STUDIO_CLI_VAULT_KEY. Nothing here ever hands a value to the
// model: the agent puts it into one command's environment and takes it back
// out of what the command printed (docs/agent-keys.md).
//
// What it protects against: the file being copied, backed up, synced or
// grepped, and the model reading values in its chat. What it does not: a
// program running as the same user that reads both files. That is why the
// agent asks before every command that reaches for them, and why a clean
// room is the real wall.
package vault

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// Allow says when an agent may use a key.
const (
	AllowAsk    = "ask"    // the person says Yes once per chat (the default)
	AllowAlways = "always" // no question; the person trusts every chat with it
	AllowNever  = "never"  // kept, but no agent may use it
)

// Entry is one key, without its value.
type Entry struct {
	Name    string    `json:"name"`
	Note    string    `json:"note,omitempty"`
	Allow   string    `json:"allow"`
	Created time.Time `json:"created"`
	Updated time.Time `json:"updated"`
	Used    time.Time `json:"used,omitempty"`
	Uses    int       `json:"uses,omitempty"`
}

type stored struct {
	Entry
	Sealed string `json:"value"`
}

type file struct {
	Version int      `json:"version"`
	Keys    []stored `json:"keys"`
}

// Vault is the keys in one folder.
type Vault struct {
	mu  sync.Mutex
	dir string
	aes cipher.AEAD
}

var nameRe = regexp.MustCompile(`^[A-Z][A-Z0-9_]{1,63}$`)

// reserved are names a key can't take: putting them in a command's
// environment would change how the shell itself works.
var reserved = map[string]bool{"PATH": true, "HOME": true, "SHELL": true, "USER": true, "PWD": true, "IFS": true, "LD_PRELOAD": true, "LD_LIBRARY_PATH": true, "BASH_ENV": true, "ENV": true, "TERM": true}

// CleanName makes a key's name: the environment variable it becomes.
func CleanName(s string) (string, error) {
	n := strings.ToUpper(strings.TrimSpace(s))
	n = strings.NewReplacer("-", "_", " ", "_", ".", "_").Replace(n)
	if !nameRe.MatchString(n) || reserved[n] || strings.HasPrefix(n, "STUDIO_CLI") {
		return "", fmt.Errorf("a key's name is 2-64 capital letters, digits or _, starting with a letter, like HA_TOKEN (and not PATH, HOME or STUDIO_CLI_*)")
	}
	return n, nil
}

// CleanAllow checks an allow word; "" is ask.
func CleanAllow(s string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "", AllowAsk:
		return AllowAsk, nil
	case AllowAlways, "yes":
		return AllowAlways, nil
	case AllowNever, "no", "off":
		return AllowNever, nil
	}
	return "", fmt.Errorf("allow is ask, always or never")
}

// Dir is where a home's vault lives.
func Dir(home string) string { return filepath.Join(home, "vault") }

// Open opens (and if needed makes) the vault under home.
func Open(home string) (*Vault, error) {
	dir := Dir(home)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	_ = os.Chmod(dir, 0o700)
	key, err := sealingKey(dir)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	g, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &Vault{dir: dir, aes: g}, nil
}

// sealingKey is STUDIO_CLI_VAULT_KEY (any text; hashed to 32 bytes), else
// <dir>/.key, made on first use.
func sealingKey(dir string) ([]byte, error) {
	if s := strings.TrimSpace(os.Getenv("STUDIO_CLI_VAULT_KEY")); s != "" {
		sum := sha256.Sum256([]byte(s))
		return sum[:], nil
	}
	path := filepath.Join(dir, ".key")
	raw, err := os.ReadFile(path)
	if err == nil {
		k, derr := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
		if derr != nil || len(k) != 32 {
			return nil, fmt.Errorf("%s is not a vault key; move it away to start an empty vault", path)
		}
		return k, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	k := make([]byte, 32)
	if _, err := rand.Read(k); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		if errors.Is(err, os.ErrExist) {
			return sealingKey(dir) // another Studio-cli made it first
		}
		return nil, err
	}
	defer f.Close()
	if _, err := f.WriteString(base64.StdEncoding.EncodeToString(k) + "\n"); err != nil {
		return nil, err
	}
	return k, nil
}

func (v *Vault) path() string { return filepath.Join(v.dir, "keys.json") }

func (v *Vault) load() (file, error) {
	var f file
	raw, err := os.ReadFile(v.path())
	if errors.Is(err, os.ErrNotExist) {
		return file{Version: 1}, nil
	}
	if err != nil {
		return f, err
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		return f, fmt.Errorf("%s is not readable: %v", v.path(), err)
	}
	return f, nil
}

func (v *Vault) save(f file) error {
	f.Version = 1
	sort.Slice(f.Keys, func(i, j int) bool { return f.Keys[i].Name < f.Keys[j].Name })
	raw, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(v.dir, ".keys-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(append(raw, '\n')); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), v.path())
}

func (v *Vault) seal(name, value string) (string, error) {
	nonce := make([]byte, v.aes.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	// The name is bound in: a sealed value moved to another entry won't open.
	out := v.aes.Seal(nil, nonce, []byte(value), []byte(name))
	return "v1." + base64.StdEncoding.EncodeToString(nonce) + "." + base64.StdEncoding.EncodeToString(out), nil
}

func (v *Vault) open(name, sealed string) (string, error) {
	parts := strings.Split(sealed, ".")
	if len(parts) != 3 || parts[0] != "v1" {
		return "", fmt.Errorf("the key %s is damaged; add it again", name)
	}
	nonce, err1 := base64.StdEncoding.DecodeString(parts[1])
	data, err2 := base64.StdEncoding.DecodeString(parts[2])
	if err1 != nil || err2 != nil || len(nonce) != v.aes.NonceSize() {
		return "", fmt.Errorf("the key %s is damaged; add it again", name)
	}
	out, err := v.aes.Open(nil, nonce, data, []byte(name))
	if err != nil {
		return "", fmt.Errorf("the key %s won't open: the vault key (.key or STUDIO_CLI_VAULT_KEY) is not the one it was saved with", name)
	}
	return string(out), nil
}

// List is every key, values left out, by name.
func (v *Vault) List() ([]Entry, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	f, err := v.load()
	if err != nil {
		return nil, err
	}
	out := make([]Entry, 0, len(f.Keys))
	for _, k := range f.Keys {
		out = append(out, k.Entry)
	}
	return out, nil
}

// Find is one key's entry, without its value.
func (v *Vault) Find(name string) (Entry, bool) {
	list, err := v.List()
	if err != nil {
		return Entry{}, false
	}
	for _, e := range list {
		if e.Name == name {
			return e, true
		}
	}
	return Entry{}, false
}

// Put saves a key, or replaces its value. An empty note or allow keeps the old one.
func (v *Vault) Put(name, value, note, allow string) (Entry, error) {
	name, err := CleanName(name)
	if err != nil {
		return Entry{}, err
	}
	value = strings.TrimRight(value, "\r\n")
	if strings.TrimSpace(value) == "" {
		return Entry{}, fmt.Errorf("the key is empty")
	}
	if len(value) > 16<<10 {
		return Entry{}, fmt.Errorf("a key is at most 16 KB")
	}
	if strings.ContainsAny(value, "\x00") {
		return Entry{}, fmt.Errorf("a key can't hold a NUL byte")
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	f, err := v.load()
	if err != nil {
		return Entry{}, err
	}
	sealed, err := v.seal(name, value)
	if err != nil {
		return Entry{}, err
	}
	now := time.Now().UTC().Truncate(time.Second)
	for i := range f.Keys {
		if f.Keys[i].Name == name {
			k := &f.Keys[i]
			k.Sealed, k.Updated = sealed, now
			if note != "" {
				k.Note = clipNote(note)
			}
			if allow != "" {
				if k.Allow, err = CleanAllow(allow); err != nil {
					return Entry{}, err
				}
			}
			return k.Entry, v.save(f)
		}
	}
	a, err := CleanAllow(allow)
	if err != nil {
		return Entry{}, err
	}
	e := Entry{Name: name, Note: clipNote(note), Allow: a, Created: now, Updated: now}
	f.Keys = append(f.Keys, stored{Entry: e, Sealed: sealed})
	return e, v.save(f)
}

func clipNote(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if len([]rune(s)) > 200 {
		s = string([]rune(s)[:200])
	}
	return s
}

// SetAllow changes when agents may use a key.
func (v *Vault) SetAllow(name, allow string) (Entry, error) {
	a, err := CleanAllow(allow)
	if err != nil {
		return Entry{}, err
	}
	return v.change(name, func(k *stored) { k.Allow = a })
}

// SetNote changes a key's note.
func (v *Vault) SetNote(name, note string) (Entry, error) {
	return v.change(name, func(k *stored) { k.Note = clipNote(note) })
}

func (v *Vault) change(name string, do func(*stored)) (Entry, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	f, err := v.load()
	if err != nil {
		return Entry{}, err
	}
	for i := range f.Keys {
		if f.Keys[i].Name == name {
			do(&f.Keys[i])
			f.Keys[i].Updated = time.Now().UTC().Truncate(time.Second)
			return f.Keys[i].Entry, v.save(f)
		}
	}
	return Entry{}, fmt.Errorf("there is no key %s", name)
}

// Remove forgets a key.
func (v *Vault) Remove(name string) error {
	v.mu.Lock()
	defer v.mu.Unlock()
	f, err := v.load()
	if err != nil {
		return err
	}
	for i := range f.Keys {
		if f.Keys[i].Name == name {
			f.Keys = append(f.Keys[:i], f.Keys[i+1:]...)
			return v.save(f)
		}
	}
	return fmt.Errorf("there is no key %s", name)
}

// Value opens a key for a command and counts the use. Only the agent's own
// code calls it, and what it returns never goes into a message.
func (v *Vault) Value(name string) (string, Entry, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	f, err := v.load()
	if err != nil {
		return "", Entry{}, err
	}
	for i := range f.Keys {
		k := &f.Keys[i]
		if k.Name != name {
			continue
		}
		val, err := v.open(k.Name, k.Sealed)
		if err != nil {
			return "", k.Entry, err
		}
		k.Used, k.Uses = time.Now().UTC().Truncate(time.Second), k.Uses+1
		_ = v.save(f)
		return val, k.Entry, nil
	}
	return "", Entry{}, fmt.Errorf("there is no key %s", name)
}

// Scrub replaces every value in text with [key NAME]: what a command printed
// goes back to the model only after this. Short values (under 6 characters)
// are left alone: they would mask ordinary words.
func Scrub(text string, values map[string]string) string {
	type pair struct{ name, value string }
	var list []pair
	for name, value := range values {
		for _, form := range forms(value) {
			if len(form) >= 6 {
				list = append(list, pair{name, form})
			}
		}
	}
	// Longest first, so a value inside another doesn't leave a piece behind.
	sort.Slice(list, func(i, j int) bool { return len(list[i].value) > len(list[j].value) })
	for _, p := range list {
		text = strings.ReplaceAll(text, p.value, "[key "+p.name+"]")
	}
	return text
}

// forms are the ways a value often shows up in output: as it is, and in base64
// (an Authorization: Basic header, a -v curl trace).
func forms(value string) []string {
	out := []string{value}
	if t := strings.TrimSpace(value); t != value && t != "" {
		out = append(out, t)
	}
	out = append(out, base64.StdEncoding.EncodeToString([]byte(value)), base64.RawStdEncoding.EncodeToString([]byte(value)))
	return out
}
