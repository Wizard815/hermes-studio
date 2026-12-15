package tools

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// fakeMarkitdown is a stand-in converter: it writes what it was given.
func fakeMarkitdown(t *testing.T, body string) {
	t.Helper()
	script := filepath.Join(t.TempDir(), "markitdown")
	if err := os.WriteFile(script, []byte("#!/bin/sh\n# args: -o OUT -- FILE\n"+body+"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	old := MarkitdownCmd
	MarkitdownCmd = func() []string { return []string{script} }
	t.Cleanup(func() { MarkitdownCmd = old })
}

func TestTools_AttachKinds(t *testing.T) {
	for path, want := range map[string]string{"a.PNG": KindPicture, "b.pdf": KindDocument, "c.docx": KindDocument, "d.wav": KindAudio, "e.m4a": KindAudio, "f.mp4": KindVideo, "g.txt": "", "h.go": "", "noext": ""} {
		if got := AttachKind(path); got != want {
			t.Errorf("%s: %q, want %q", path, got, want)
		}
	}
}

func TestTools_MarkdownCopy(t *testing.T) {
	dir, out := t.TempDir(), t.TempDir()
	doc := filepath.Join(dir, "-report.pdf") // a name that starts with a dash must not become an option
	if err := os.WriteFile(doc, []byte("%PDF fake"), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	fakeMarkitdown(t, `[ "$1" = "-o" ] && [ "$3" = "--" ] || exit 9; echo run >> "$2.runs"; printf '# Report from %s\n' "$4" > "$2"`)
	copy, err := MarkdownCopy(ctx, doc, out)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(copy)
	if filepath.Dir(copy) != out || !strings.HasSuffix(copy, ".md") || !strings.Contains(string(raw), "# Report from "+doc) {
		t.Fatalf("copy %s: %q", copy, raw)
	}
	// The same file again is not converted again.
	if again, err := MarkdownCopy(ctx, doc, out); err != nil || again != copy {
		t.Fatalf("again: %s %v", again, err)
	}
	if runs, _ := os.ReadFile(copy + ".runs"); strings.Count(string(runs), "run") != 1 {
		t.Errorf("converted %d times", strings.Count(string(runs), "run"))
	}

	// Nothing readable in it (a scanned PDF): say so, leave no empty copy.
	scan := filepath.Join(dir, "scan.pdf")
	os.WriteFile(scan, []byte("x"), 0o600)
	fakeMarkitdown(t, `: > "$2"`)
	if _, err := MarkdownCopy(ctx, scan, out); err == nil || !strings.Contains(err.Error(), "scanned") {
		t.Errorf("empty: %v", err)
	}
	fakeMarkitdown(t, `echo "Traceback" >&2; echo "ValueError: not a PDF" >&2; exit 1`)
	if _, err := MarkdownCopy(ctx, scan, out); err == nil || !strings.Contains(err.Error(), "ValueError: not a PDF") || strings.Contains(err.Error(), "Traceback") {
		t.Errorf("failed: %v", err)
	}
	if left, _ := filepath.Glob(filepath.Join(out, "scan.pdf.*")); len(left) != 0 {
		t.Errorf("left behind: %v", left)
	}

	old := MarkitdownCmd
	MarkitdownCmd = func() []string { return nil }
	if _, err := MarkdownCopy(ctx, scan, out); err != ErrNoMarkitdown {
		t.Errorf("not installed: %v", err)
	}
	MarkitdownCmd = old
	t.Setenv("STUDIO_MARKITDOWN", "0")
	if _, err := MarkdownCopy(ctx, doc, t.TempDir()); err == nil || !strings.Contains(err.Error(), "off") {
		t.Errorf("off: %v", err)
	}
}

func TestTools_SoundAndVideoLoadWithLimits(t *testing.T) {
	dir := t.TempDir()
	wav := filepath.Join(dir, "note.wav")
	os.WriteFile(wav, []byte("RIFFdata"), 0o600)
	data, format, err := LoadAudio(context.Background(), wav)
	if raw, _ := base64.StdEncoding.DecodeString(data); err != nil || format != "wav" || string(raw) != "RIFFdata" {
		t.Fatalf("wav: %q %q %v", data, format, err)
	}
	mp4 := filepath.Join(dir, "clip.mp4")
	os.WriteFile(mp4, []byte("vid"), 0o600)
	if url, err := LoadVideo(mp4); err != nil || url != "data:video/mp4;base64,"+base64.StdEncoding.EncodeToString([]byte("vid")) {
		t.Fatalf("mp4: %q %v", url, err)
	}
	big := filepath.Join(dir, "long.mp4")
	f, _ := os.Create(big)
	f.Truncate(MaxVideoBytes + 1)
	f.Close()
	if _, err := LoadVideo(big); err == nil || !strings.Contains(err.Error(), "20 MB at most") {
		t.Errorf("big video: %v", err)
	}
	bigWav := filepath.Join(dir, "long.wav")
	f, _ = os.Create(bigWav)
	f.Truncate(MaxAudioBytes + 1)
	f.Close()
	if _, _, err := LoadAudio(context.Background(), bigWav); err == nil || !strings.Contains(err.Error(), "25 MB at most") {
		t.Errorf("big sound: %v", err)
	}
}
