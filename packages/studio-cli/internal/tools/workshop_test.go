package tools

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func tgz(t *testing.T, entries ...[3]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, e := range entries {
		hdr := &tar.Header{Name: e[0], Mode: 0o777, Size: int64(len(e[1])), Typeflag: tar.TypeReg}
		if e[2] == "link" {
			hdr.Typeflag, hdr.Linkname, hdr.Size = tar.TypeSymlink, e[1], 0
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatal(err)
		}
		if hdr.Typeflag == tar.TypeReg {
			tw.Write([]byte(e[1]))
		}
	}
	tw.Close()
	gz.Close()
	return buf.Bytes()
}

// A room is someone else's machine: what it sends back may only land as plain files inside the folder.
func TestTools_WorkshopPullWritesOnlyInsideTheFolder(t *testing.T) {
	dir := t.TempDir()
	outside := t.TempDir()
	os.Symlink(outside, filepath.Join(dir, "way-out"))
	os.Symlink(filepath.Join(outside, "target.txt"), filepath.Join(dir, "linked.txt"))
	pack := tgz(t,
		[3]string{"good.txt", "fine", ""},
		[3]string{"sub/deep/new.txt", "deep", ""},
		[3]string{"../escape.txt", "bad", ""},
		[3]string{"/abs.txt", "bad", ""},
		[3]string{"way-out/planted.txt", "bad", ""},
		[3]string{"linked.txt", "bad", ""},
		[3]string{"evil-link", "/etc/passwd", "link"},
	)
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer key-1" {
			w.WriteHeader(401)
			return
		}
		switch {
		case r.Method == "PUT":
			b, _ := io.ReadAll(r.Body)
			asked = append(asked, string(b))
			w.WriteHeader(204)
		case strings.HasSuffix(r.URL.Path, "/exec"):
			json.NewEncoder(w).Encode(map[string]any{"exit_code": 0, "output": "packed\n"})
		case r.Method == "GET":
			w.Write(pack)
		}
	}))
	defer srv.Close()
	b := &Box{Dir: dir, ws: &wsRoom{url: srv.URL, key: "key-1", run: "r1"}}
	n, err := b.Pull(context.Background(), []string{"good.txt", "sub/deep/new.txt", "../escape.txt", "/abs.txt", "a\nb"})
	if err != nil || n != 2 {
		t.Fatalf("pulled %d, err %v", n, err)
	}
	if len(asked) != 1 || asked[0] != "good.txt\nsub/deep/new.txt\n" {
		t.Fatalf("the room was asked for %q", asked)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, "sub", "deep", "new.txt")); string(got) != "deep" {
		t.Fatal("a good file did not arrive")
	}
	if st, _ := os.Stat(filepath.Join(dir, "good.txt")); st == nil || st.Mode().Perm()&0o022 != 0 {
		t.Fatalf("good.txt came back writable by others: %v", st)
	}
	for _, p := range []string{filepath.Join(outside, "planted.txt"), filepath.Join(outside, "target.txt"), filepath.Join(filepath.Dir(dir), "escape.txt"), "/abs.txt", filepath.Join(dir, "evil-link")} {
		if _, err := os.Lstat(p); err == nil {
			t.Errorf("%s was written", p)
		}
	}
	// The file tools can't reach a room, and say what to use.
	env := NewEnv(dir, t.TempDir(), 5)
	env.Box = b
	if err := env.Allowed(filepath.Join(dir, "good.txt"), false); err == nil || !strings.Contains(err.Error(), "Use bash") {
		t.Fatalf("read in a room: %v", err)
	}
}

func TestTools_WorkshopPackLeavesLinksAndRefusesBigFolders(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "a", "b"), 0o755)
	os.WriteFile(filepath.Join(dir, "a", "b", "f.txt"), []byte("hello"), 0o644)
	os.WriteFile(filepath.Join(dir, "run.sh"), []byte("#!/bin/sh\n"), 0o755)
	os.Symlink("/etc/hostname", filepath.Join(dir, "link"))
	pack, files, err := packDir(dir, 1<<20)
	if err != nil || files != 2 {
		t.Fatalf("files %d err %v", files, err)
	}
	gz, _ := gzip.NewReader(bytes.NewReader(pack))
	tr := tar.NewReader(gz)
	names := map[string]int64{}
	for {
		h, err := tr.Next()
		if err != nil {
			break
		}
		names[h.Name] = h.Mode
		if h.Uid != 0 || h.Uname != "" {
			t.Errorf("%s carries this machine's user", h.Name)
		}
	}
	if _, ok := names["link"]; ok || names["a/b/f.txt"] == 0 || names["run.sh"]&0o100 == 0 {
		t.Fatalf("packed: %v", names)
	}
	big := make([]byte, 3<<20)
	rand.Read(big) // random bytes don't pack small
	os.WriteFile(filepath.Join(dir, "big.bin"), big, 0o644)
	if _, _, err := packDir(dir, 1<<20); err == nil || !strings.Contains(err.Error(), "too big") {
		t.Fatalf("big folder: %v", err)
	}
}

// The real thing: STUDIO_CLI_TEST_WORKSHOP_URL and _KEY (a caller with workspaces), image STUDIO_CLI_TEST_IMAGE.
func TestTools_WorkshopRoomOnARealWorkshop(t *testing.T) {
	url, key := os.Getenv("STUDIO_CLI_TEST_WORKSHOP_URL"), os.Getenv("STUDIO_CLI_TEST_WORKSHOP_KEY")
	if url == "" || key == "" {
		t.Skip("set STUDIO_CLI_TEST_WORKSHOP_URL and STUDIO_CLI_TEST_WORKSHOP_KEY to run against Workshop")
	}
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "in.txt"), []byte("from here\n"), 0o644)
	box, err := StartWorkshopBox(context.Background(), WorkshopOptions{URL: url, Key: key, Dir: dir, Image: os.Getenv("STUDIO_CLI_TEST_IMAGE"), Session: "Studio-cli Test:" + filepath.Base(dir)})
	if err != nil {
		t.Fatal(err)
	}
	defer box.Close()
	if box.Copied != 1 {
		t.Fatalf("copied %d files", box.Copied)
	}
	room := &wsRoom{url: strings.TrimRight(url, "/"), key: key, run: box.Name}
	res, err := room.exec(context.Background(), "cd "+shellQuote(dir)+" && cat in.txt && echo made-there > out.txt && pwd", 60)
	if err != nil || !strings.Contains(res.Output, "from here") || !strings.Contains(res.Output, dir) {
		t.Fatalf("exec: %+v %v", res, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "out.txt")); err == nil {
		t.Fatal("the room wrote into the folder here: nothing should be shared")
	}
	changed, err := box.Changed(context.Background())
	if err != nil || len(changed) != 1 || changed[0] != "out.txt" {
		t.Fatalf("changed %v err %v", changed, err)
	}
	if n, err := box.Pull(context.Background(), changed); err != nil || n != 1 {
		t.Fatalf("pull %d %v", n, err)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, "out.txt")); strings.TrimSpace(string(got)) != "made-there" {
		t.Fatalf("out.txt here: %q", got)
	}
}
