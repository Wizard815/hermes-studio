package tools

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func run(t *testing.T, tool *Tool, args any) Result {
	t.Helper()
	raw, _ := json.Marshal(args)
	return tool.Run(context.Background(), raw)
}

func TestTools_BashKeepsFolderAndReportsExit(t *testing.T) {
	dir := t.TempDir()
	os.Mkdir(filepath.Join(dir, "sub"), 0o755)
	env := NewEnv(dir, t.TempDir(), 10)
	b := Bash(env)
	r := run(t, b, map[string]any{"command": "cd sub && echo hi"})
	if r.IsError || !strings.Contains(r.Text, "hi") || !strings.Contains(r.Text, "exit 0") || !strings.Contains(r.Text, "now in") {
		t.Fatalf("got %q", r.Text)
	}
	if !strings.HasSuffix(env.Cwd(), "sub") {
		t.Fatalf("cwd %s", env.Cwd())
	}
	r = run(t, b, map[string]any{"command": "pwd; false"})
	if !r.IsError || !strings.Contains(r.Text, "/sub") || !strings.Contains(r.Text, "exit 1") {
		t.Fatalf("got %q", r.Text)
	}
}

func TestTools_BashStopsSlowCommandsAndTheirChildren(t *testing.T) {
	env := NewEnv(t.TempDir(), t.TempDir(), 10)
	start := time.Now()
	r := run(t, Bash(env), map[string]any{"command": "sleep 30 & sleep 30", "timeout": 1})
	if time.Since(start) > 8*time.Second {
		t.Fatalf("took %s", time.Since(start))
	}
	if !r.IsError || !strings.Contains(r.Text, "took too long") {
		t.Fatalf("got %q", r.Text)
	}
}

func TestTools_BashCutsLongOutputAndSavesIt(t *testing.T) {
	env := NewEnv(t.TempDir(), t.TempDir(), 20)
	r := run(t, Bash(env), map[string]any{"command": "seq 1 20000"})
	if len(r.Text) > bashToModel+600 || !strings.Contains(r.Text, "characters cut") || !strings.Contains(r.Text, "output-1.txt") {
		t.Fatalf("len %d tail %q", len(r.Text), r.Text[len(r.Text)-300:])
	}
	full, err := os.ReadFile(filepath.Join(env.TmpDir, "output-1.txt"))
	if err != nil || !strings.Contains(string(full), "\n10000\n") {
		t.Fatalf("saved output missing: %v", err)
	}
}

func TestTools_BashCatchesToolNamesTypedAsCommands(t *testing.T) {
	env := NewEnv(t.TempDir(), t.TempDir(), 10)
	r := run(t, Bash(env), map[string]any{"command": "read_file main.go"})
	if !strings.Contains(r.Text, "not a shell command; call the read_file tool") {
		t.Fatalf("got %q", r.Text)
	}
	r = run(t, Bash(env), map[string]any{"command": "definitely-not-installed-xyz"})
	if !strings.Contains(r.Text, "not installed here") {
		t.Fatalf("got %q", r.Text)
	}
}

func TestTools_BackgroundJobOutputAndKill(t *testing.T) {
	env := NewEnv(t.TempDir(), t.TempDir(), 10)
	r := run(t, Bash(env), map[string]any{"command": "echo up; sleep 30", "background": true})
	if r.IsError || !strings.Contains(r.Text, "job1") {
		t.Fatalf("got %q", r.Text)
	}
	j := BashJob(env)
	r = run(t, j, map[string]any{"id": "job1"})
	if !strings.Contains(r.Text, "up") || !strings.Contains(r.Text, "running") {
		t.Fatalf("got %q", r.Text)
	}
	if r = run(t, j, map[string]any{"id": "job1"}); !strings.Contains(r.Text, "no new output") {
		t.Fatalf("got %q", r.Text)
	}
	run(t, j, map[string]any{"id": "job1", "action": "kill"})
	if r = run(t, j, map[string]any{"action": "list"}); !strings.Contains(r.Text, "ended") {
		t.Fatalf("got %q", r.Text)
	}
	if r = run(t, Bash(env), map[string]any{"command": "exit 3", "background": true}); !r.IsError || !strings.Contains(r.Text, "exit 3") {
		t.Fatalf("got %q", r.Text)
	}
}

func TestTools_FilesReadWriteEdit(t *testing.T) {
	dir := t.TempDir()
	env := NewEnv(dir, t.TempDir(), 10)
	if r := run(t, WriteFile(env), map[string]any{"path": "a/b.txt", "content": "one\ntwo\nthree\ntwo\n"}); r.IsError || !strings.Contains(r.Text, "Created") {
		t.Fatalf("write: %q", r.Text)
	}
	if r := run(t, ReadFile(env), map[string]any{"path": "a/b.txt", "offset": 2, "limit": 2}); !strings.Contains(r.Text, "    2\ttwo\n    3\tthree\n") || !strings.Contains(r.Text, "offset 4") {
		t.Fatalf("read: %q", r.Text)
	}
	e := EditFile(env)
	if r := run(t, e, map[string]any{"path": "a/b.txt", "old_string": "two", "new_string": "2"}); !r.IsError || !strings.Contains(r.Text, "2 times") {
		t.Fatalf("ambiguous edit: %q", r.Text)
	}
	if r := run(t, e, map[string]any{"path": "a/b.txt", "old_string": "one  two", "new_string": "x"}); !r.IsError || !strings.Contains(r.Text, "not found") {
		t.Fatalf("missing edit: %q", r.Text)
	}
	if r := run(t, e, map[string]any{"path": "a/b.txt", "old_string": "three\ntwo", "new_string": "3\n2"}); r.IsError {
		t.Fatalf("edit: %q", r.Text)
	}
	got, _ := os.ReadFile(filepath.Join(dir, "a/b.txt"))
	if string(got) != "one\ntwo\n3\n2\n" {
		t.Fatalf("file is %q", got)
	}
	if r := run(t, ReadFile(env), map[string]any{"path": "a"}); !r.IsError || !strings.Contains(r.Text, "folder") {
		t.Fatalf("dir read: %q", r.Text)
	}
}

func TestTools_ViewImageShrinksBigPictures(t *testing.T) {
	dir := t.TempDir()
	img := image.NewRGBA(image.Rect(0, 0, 3000, 1000))
	for x := 0; x < 3000; x++ {
		for y := 0; y < 1000; y++ {
			img.Set(x, y, color.RGBA{uint8(x), uint8(y), 90, 255})
		}
	}
	var buf bytes.Buffer
	png.Encode(&buf, img)
	os.WriteFile(filepath.Join(dir, "big.png"), buf.Bytes(), 0o644)
	env := NewEnv(dir, t.TempDir(), 10)
	r := run(t, ViewImage(env, nil), map[string]any{"path": "big.png"})
	if r.IsError || len(r.Images) != 1 {
		t.Fatalf("got %q", r.Text)
	}
	_, b64, _ := strings.Cut(r.Images[0], ",")
	raw, _ := base64.StdEncoding.DecodeString(b64)
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || cfg.Width != MaxImageSide || cfg.Height != MaxImageSide/3 {
		t.Fatalf("size %dx%d err %v", cfg.Width, cfg.Height, err)
	}
	// With a vision model, the main model gets words, not the picture.
	r = run(t, ViewImage(env, func(ctx context.Context, url, q string) (string, error) { return "a gradient; asked: " + q, nil }), map[string]any{"path": "big.png", "question": "colour?"})
	if len(r.Images) != 0 || !strings.Contains(r.Text, "a gradient; asked: colour?") {
		t.Fatalf("got %q", r.Text)
	}
	os.WriteFile(filepath.Join(dir, "not.png"), []byte("hello"), 0o644)
	if r = run(t, ViewImage(env, nil), map[string]any{"path": "not.png"}); !r.IsError {
		t.Fatalf("text passed as a picture")
	}
	if r = run(t, ReadFile(env), map[string]any{"path": "big.png"}); !r.IsError || !strings.Contains(r.Text, "view_image") {
		t.Fatalf("got %q", r.Text)
	}
}

func TestTools_HTMLToTextKeepsWordsAndLinks(t *testing.T) {
	got := HTMLToText(`<html><head><title>x</title><script>bad()</script></head><body><h1>Title</h1><p>One &amp; two <a href="https://e.x/a">link</a></p><style>.a{}</style></body></html>`)
	if !strings.Contains(got, "Title") || !strings.Contains(got, "One & two link (https://e.x/a)") || strings.Contains(got, "bad()") || strings.Contains(got, ".a{}") {
		t.Fatalf("got %q", got)
	}
}

func TestTools_BashOnlySetIsSmall(t *testing.T) {
	env := NewEnv(t.TempDir(), t.TempDir(), 10)
	var names []string
	for _, tool := range Standard(env, Options{BashOnly: true}) {
		names = append(names, tool.Def.Name)
	}
	if strings.Join(names, ",") != "bash,bash_job,view_image" {
		t.Fatalf("got %v", names)
	}
	if n := len(Standard(env, Options{SearchURL: "http://s"})); n != 9 {
		t.Fatalf("standard set has %d tools", n)
	}
}
