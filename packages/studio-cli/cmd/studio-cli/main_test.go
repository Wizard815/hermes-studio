package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestMain_LongPipedInputGoesToAFile(t *testing.T) {
	short := "one\ntwo"
	if got := pipedBlock(short, true); got != "[Piped in]\n"+short {
		t.Fatalf("short input changed: %q", got)
	}
	var b strings.Builder
	for i := 0; i < 300; i++ {
		b.WriteString("line ")
		b.WriteString(strings.Repeat("x", i%7))
		b.WriteString("\n")
	}
	long := strings.TrimSpace(b.String())
	if got := pipedBlock(long, false); got != "[Piped in]\n"+long {
		t.Fatal("in a clean room the text must stay in the prompt")
	}
	got := pipedBlock(long, true)
	m := regexp.MustCompile(`saved as (\S+)\.`).FindStringSubmatch(got)
	if m == nil || !strings.Contains(got, "300 lines") || !strings.Contains(got, "270 more lines") {
		t.Fatalf("no file note: %q", got[:200])
	}
	defer os.Remove(m[1])
	saved, err := os.ReadFile(m[1])
	if err != nil || strings.TrimSpace(string(saved)) != long {
		t.Fatalf("the file does not hold the input: %v", err)
	}
	if len(got) > 2500 {
		t.Fatalf("the prompt still carries the whole input: %d bytes", len(got))
	}
}

func TestMain_PhoneNameServers(t *testing.T) {
	prefix := t.TempDir()
	os.MkdirAll(filepath.Join(prefix, "etc"), 0o700)
	os.WriteFile(filepath.Join(prefix, "etc", "resolv.conf"), []byte("# termux\noptions edns0\nnameserver 192.168.20.3\nnameserver not-an-ip\nnameserver 8.8.4.4\n"), 0o600)
	for name, c := range map[string]struct {
		setting, prefix string
		want            string
	}{
		"the setting wins":     {"10.0.0.2, 10.0.0.3", prefix, "10.0.0.2 10.0.0.3"},
		"then Termux's file":   {"", prefix, "192.168.20.3 8.8.4.4"},
		"a bad setting is out": {"dns.example", prefix, "192.168.20.3 8.8.4.4"},
		"else public servers":  {"", t.TempDir(), "8.8.8.8 1.1.1.1"},
		"no Termux at all":     {"", "", "8.8.8.8 1.1.1.1"},
	} {
		if got := strings.Join(dnsServers(c.setting, c.prefix), " "); got != c.want {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
}

func TestMain_DoctorKnowsArgosGroupedNames(t *testing.T) {
	ids := []string{"remote/other/house-main", "responder/other/canned", "a/x/twin", "b/x/twin", "plain"}
	for model, want := range map[string]string{
		"plain":                   "plain",
		"house-main":              "remote/other/house-main",
		"remote/other/house-main": "remote/other/house-main",
		"twin":                    "", // two servers have it: not a match
		"main":                    "", // only a whole name counts
		"missing":                 "",
	} {
		if got := listedAs(ids, model); got != want {
			t.Errorf("listedAs(%q) = %q, want %q", model, got, want)
		}
	}
}
