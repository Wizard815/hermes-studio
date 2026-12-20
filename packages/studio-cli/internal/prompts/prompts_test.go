package prompts

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPrompts_FilesInTheFolderAreOnUntilTurnedOff(t *testing.T) {
	home := t.TempDir()
	os.MkdirAll(Dir(home), 0o700)
	os.WriteFile(filepath.Join(Dir(home), "house.md"), []byte("Use Workshop for throwaway work.\n"), 0o600)
	os.WriteFile(filepath.Join(Dir(home), "style.md"), []byte("Answer in short lines.\n"), 0o600)
	os.WriteFile(filepath.Join(Dir(home), "notes.txt"), []byte("not a prompt"), 0o600)
	os.WriteFile(filepath.Join(Dir(home), ".hidden.md"), []byte("hidden"), 0o600)

	text := Text(home, nil)
	for _, want := range []string{"## house", "Use Workshop", "## style", "short lines"} {
		if !strings.Contains(text, want) {
			t.Fatalf("missing %q in:\n%s", want, text)
		}
	}
	if strings.Contains(text, "not a prompt") || strings.Contains(text, "hidden") {
		t.Fatalf("only visible .md files are prompts:\n%s", text)
	}
	text = Text(home, []string{"style"})
	if strings.Contains(text, "short lines") || !strings.Contains(text, "Use Workshop") {
		t.Fatalf("style was turned off:\n%s", text)
	}
	list := List(home, []string{"style"})
	if len(list) != 2 || !list[0].On || list[1].On {
		t.Fatalf("list = %+v", list)
	}
}

func TestPrompts_AddFromAddressKeepsTheSourceForUpdate(t *testing.T) {
	body := "# House\nversion one\n"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(body)) }))
	defer srv.Close()
	home := t.TempDir()
	addr := srv.URL + "/prompts/studio-cli-homelab.md" // http is allowed from this machine only
	p, err := Add(context.Background(), home, addr, "")
	if err != nil {
		t.Fatal(err)
	}
	if p.Name != "studio-cli-homelab" || p.Source != addr {
		t.Fatalf("got %+v", p)
	}
	if text := Text(home, nil); !strings.Contains(text, "version one") || strings.Contains(text, "studio-cli source") {
		t.Fatalf("the source line stays out of the prompt:\n%s", text)
	}
	body = "# House\nversion two\n"
	if _, err := Update(context.Background(), home, "studio-cli-homelab"); err != nil {
		t.Fatal(err)
	}
	if text := Text(home, nil); !strings.Contains(text, "version two") {
		t.Fatalf("update didn't fetch again:\n%s", text)
	}
	if err := Remove(home, "studio-cli-homelab"); err != nil || len(List(home, nil)) != 0 {
		t.Fatalf("remove: %v", err)
	}
}

func TestPrompts_RefusesPlainHTTPWebPagesAndBadNames(t *testing.T) {
	home := t.TempDir()
	if _, err := Add(context.Background(), home, "http://example.com/a.md", ""); err == nil {
		t.Fatal("plain http to another machine must be refused")
	}
	page := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("<!DOCTYPE html><html><body>hi</body></html>"))
	}))
	defer page.Close()
	if _, err := Add(context.Background(), home, page.URL+"/blob/main/a.md", ""); err == nil || !strings.Contains(err.Error(), "raw address") {
		t.Fatalf("a web page is not a prompt: %v", err)
	}
	if _, err := CleanName("../../etc/passwd"); err != nil {
		t.Fatalf("names are cleaned, not refused: %v", err)
	}
	if n, _ := CleanName("../../etc/passwd"); strings.ContainsAny(n, "/") {
		t.Fatalf("name kept a slash: %q", n)
	}
	if _, err := CleanName("///"); err == nil {
		t.Fatal("an empty name must be refused")
	}
}

func TestPrompts_TooLongIsCut(t *testing.T) {
	home := t.TempDir()
	os.MkdirAll(Dir(home), 0o700)
	os.WriteFile(filepath.Join(Dir(home), "a.md"), []byte(strings.Repeat("a", MaxBytes-100)), 0o600)
	os.WriteFile(filepath.Join(Dir(home), "b.md"), []byte(strings.Repeat("b", 500)), 0o600)
	text := Text(home, nil)
	if len(text) > MaxBytes+400 || !strings.Contains(text, "left out") {
		t.Fatalf("together they must stay under the cap (%d bytes)", len(text))
	}
}
