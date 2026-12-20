package vault

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const secret = "eyJhbGciOiJIUzI1NiJ9.fake-long-lived-token"

func TestVault_ValuesAreSealedAtRest(t *testing.T) {
	t.Setenv("STUDIO_CLI_VAULT_KEY", "")
	home := t.TempDir()
	v, err := Open(home)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := v.Put("ha-token", secret, "Home Assistant", ""); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(Dir(home), "keys.json"))
	if strings.Contains(string(raw), secret) || !strings.Contains(string(raw), "HA_TOKEN") {
		t.Fatalf("keys.json holds the value in the clear or lost the name:\n%s", raw)
	}
	for _, f := range []string{"keys.json", ".key"} {
		st, err := os.Stat(filepath.Join(Dir(home), f))
		if err != nil || st.Mode().Perm() != 0o600 {
			t.Fatalf("%s: %v %v", f, err, st.Mode())
		}
	}
	got, e, err := v.Value("HA_TOKEN")
	if err != nil || got != secret || e.Allow != AllowAsk {
		t.Fatalf("Value = %q %+v %v", got, e, err)
	}
	if e, _ := v.Find("HA_TOKEN"); e.Uses != 1 {
		t.Fatalf("a use is counted: %+v", e)
	}
	list, _ := v.List()
	if len(list) != 1 || list[0].Note != "Home Assistant" {
		t.Fatalf("list: %+v", list)
	}
}

func TestVault_OtherSealingKeyCannotOpen(t *testing.T) {
	home := t.TempDir()
	t.Setenv("STUDIO_CLI_VAULT_KEY", "first")
	v, _ := Open(home)
	if _, err := v.Put("HA_TOKEN", secret, "", ""); err != nil {
		t.Fatal(err)
	}
	t.Setenv("STUDIO_CLI_VAULT_KEY", "second")
	w, _ := Open(home)
	if _, _, err := w.Value("HA_TOKEN"); err == nil || !strings.Contains(err.Error(), "won't open") {
		t.Fatalf("a wrong vault key must not open values: %v", err)
	}
}

func TestVault_NamesAndRules(t *testing.T) {
	for _, bad := range []string{"", "x", "PATH", "LD_PRELOAD", "STUDIO_CLI_VAULT_KEY", "1ABC", "A$B"} {
		if _, err := CleanName(bad); err == nil {
			t.Fatalf("%q must be refused", bad)
		}
	}
	if n, err := CleanName("ha-token"); err != nil || n != "HA_TOKEN" {
		t.Fatalf("CleanName = %q %v", n, err)
	}
	if _, err := CleanAllow("sometimes"); err == nil {
		t.Fatal("unknown allow word")
	}
	v, _ := Open(t.TempDir())
	v.Put("GH_TOKEN", "ghp_abcdefgh", "", "")
	if e, err := v.SetAllow("GH_TOKEN", "never"); err != nil || e.Allow != AllowNever {
		t.Fatalf("SetAllow: %+v %v", e, err)
	}
	if err := v.Remove("GH_TOKEN"); err != nil {
		t.Fatal(err)
	}
	if _, ok := v.Find("GH_TOKEN"); ok {
		t.Fatal("removed key still listed")
	}
}

func TestVault_ScrubMasksPlainAndBase64(t *testing.T) {
	b64 := "ZXlKaGJHY2lPaUpJVXpJMU5pSjkuZmFrZS1sb25nLWxpdmVkLXRva2Vu"
	out := Scrub("Authorization: Bearer "+secret+"\nBasic "+b64+"\nok", map[string]string{"HA_TOKEN": secret, "PIN": "1234"})
	if strings.Contains(out, secret) || strings.Contains(out, b64) || strings.Count(out, "[key HA_TOKEN]") != 2 || !strings.Contains(out, "ok") {
		t.Fatalf("scrub: %q", out)
	}
}
