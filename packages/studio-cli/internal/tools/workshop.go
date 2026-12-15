package tools

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// A Workshop clean room is a workspace on Workshop (another machine's
// throwaway container) instead of a container on this one. Nothing is shared:
// the working folder is copied in when the chat starts, bash runs there, and
// changed files come back only when the person says so (Changed, Pull).

// WorkshopOptions describe a clean room on Workshop.
type WorkshopOptions struct {
	URL     string // Workshop's address
	Key     string // this caller's Workshop key
	Dir     string // the working folder on this machine
	Image   string // empty: Workshop's default image
	Network bool
	Session string // a name for the workspace
	MaxMB   int    // the biggest folder that is copied in, packed; default 48
	HTTP    *http.Client
}

type wsRoom struct {
	url, key, run string
	http          *http.Client
}

// Env names for the helper process that carries one command to Workshop.
const (
	wsURLEnv, wsKeyEnv, wsRunEnv = "STUDIO_CLI_WS_URL", "STUDIO_CLI_WS_KEY", "STUDIO_CLI_WS_RUN"
	wsSrc                        = "/work/src"
	wsMark                       = "/work/.studio-cli-start"
)

func (w *wsRoom) client() *http.Client {
	if w.http != nil {
		return w.http
	}
	return &http.Client{Timeout: 65 * time.Minute}
}

func (w *wsRoom) call(ctx context.Context, method, path string, body []byte, kind string) ([]byte, int, error) {
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, w.url+path, rd)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Authorization", "Bearer "+w.key)
	if kind != "" {
		req.Header.Set("Content-Type", kind)
	}
	res, err := w.client().Do(req)
	if err != nil {
		return nil, 0, fmt.Errorf("Workshop isn't answering at %s (%v). Check the address and that its container is running", w.url, err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 80<<20))
	if err != nil {
		return nil, res.StatusCode, err
	}
	if res.StatusCode >= 300 {
		var e struct {
			Error any `json:"error"`
		}
		msg := strings.TrimSpace(string(raw))
		if json.Unmarshal(raw, &e) == nil && e.Error != nil {
			msg = fmt.Sprint(e.Error)
		}
		if res.StatusCode == http.StatusUnauthorized {
			msg = "Workshop refused the key (STUDIO_WORKSHOP_KEY must match this caller's WORKSHOP_KEY_<NAME>)"
		}
		return raw, res.StatusCode, fmt.Errorf("Workshop: %s", Clip(msg, 400))
	}
	return raw, res.StatusCode, nil
}

type wsExec struct {
	ExitCode  int    `json:"exit_code"`
	Output    string `json:"output"`
	TimedOut  bool   `json:"timed_out"`
	Truncated bool   `json:"truncated"`
}

func (w *wsRoom) exec(ctx context.Context, command string, seconds int) (wsExec, error) {
	body, _ := json.Marshal(map[string]any{"command": command, "timeout_seconds": seconds})
	raw, _, err := w.call(ctx, "POST", "/api/runs/"+url.PathEscape(w.run)+"/exec", body, "application/json")
	if err != nil {
		return wsExec{}, err
	}
	var out wsExec
	if err := json.Unmarshal(raw, &out); err != nil {
		return wsExec{}, errors.New("Workshop answered something that is not an exec result")
	}
	return out, nil
}

// StartWorkshopBox starts a workspace on Workshop and copies the working folder in.
func StartWorkshopBox(ctx context.Context, o WorkshopOptions) (*Box, error) {
	if o.URL == "" || o.Key == "" {
		return nil, errors.New("the Workshop clean room needs STUDIO_WORKSHOP_URL and STUDIO_WORKSHOP_KEY (this caller's key in Workshop)")
	}
	if o.MaxMB <= 0 {
		o.MaxMB = 48
	}
	pack, files, err := packDir(o.Dir, int64(o.MaxMB)<<20)
	if err != nil {
		return nil, err
	}
	w := &wsRoom{url: strings.TrimRight(o.URL, "/"), key: o.Key, http: o.HTTP}
	// Workshop takes lower-case letters, digits, - and _ in a session name.
	o.Session = strings.Trim(strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '-', r == '_':
			return r
		case r >= 'A' && r <= 'Z':
			return r + 32
		}
		return '-'
	}, o.Session), "-")
	if len(o.Session) > 60 {
		o.Session = o.Session[:60]
	}
	spec := map[string]any{"keep": true, "network": o.Network, "gpu": "none", "session": o.Session, "title": "Studio-cli clean room", "wait": 120}
	if o.Image != "" {
		spec["image"] = o.Image
	}
	body, _ := json.Marshal(spec)
	sctx, cancel := context.WithTimeout(ctx, 15*time.Minute) // the first run may pull the image
	defer cancel()
	raw, _, err := w.call(sctx, "POST", "/api/runs", body, "application/json")
	if err != nil {
		return nil, fmt.Errorf("the Workshop clean room didn't start: %v", err)
	}
	var run struct {
		ID    string `json:"id"`
		State string `json:"state"`
		Error string `json:"error"`
	}
	// Workshop answers {"run": {...}, "log_tail": ...}.
	read := func(raw []byte) {
		var env struct {
			Run json.RawMessage `json:"run"`
		}
		if json.Unmarshal(raw, &env) == nil && len(env.Run) > 0 {
			raw = env.Run
		}
		_ = json.Unmarshal(raw, &run)
	}
	read(raw)
	if run.ID == "" {
		return nil, errors.New("the Workshop clean room didn't start: Workshop gave no run id")
	}
	w.run = run.ID
	b := &Box{Name: run.ID, Image: o.Image, Dir: o.Dir, Network: o.Network, ws: w}
	if b.Image == "" {
		b.Image = "Workshop's default image"
	}
	for i := 0; run.State != "ready" && i < 150; i++ {
		if run.State == "failed" || run.State == "cancelled" || run.State == "error" {
			b.Close()
			return nil, fmt.Errorf("the Workshop clean room didn't start: %s %s", run.State, run.Error)
		}
		select {
		case <-sctx.Done():
			b.Close()
			return nil, errors.New("the Workshop clean room was not ready in time")
		case <-time.After(2 * time.Second):
		}
		if raw, _, err = w.call(sctx, "GET", "/api/runs/"+url.PathEscape(run.ID), nil, ""); err == nil {
			read(raw)
		}
	}
	if _, _, err := w.call(sctx, "PUT", "/api/runs/"+url.PathEscape(w.run)+"/files?path=.studio-cli-in.tgz", pack, "application/octet-stream"); err != nil {
		b.Close()
		return nil, fmt.Errorf("couldn't copy the folder into the Workshop clean room: %v", err)
	}
	// The folder gets the same path as on this machine, so every path the model sees is the same in both places.
	q := shellQuote(o.Dir)
	setup := "command -v bash >/dev/null || { echo no-bash; exit 97; }; mkdir -p " + wsSrc + " && tar xzf /work/.studio-cli-in.tgz -C " + wsSrc +
		" && rm -f /work/.studio-cli-in.tgz && mkdir -p \"$(dirname " + q + ")\" && { [ -e " + q + " ] || ln -s " + wsSrc + " " + q + "; } && touch " + wsMark + " && sleep 1 && echo room-ready"
	res, err := w.exec(sctx, setup, 600)
	if err != nil || !strings.Contains(res.Output, "room-ready") {
		b.Close()
		if err == nil && res.ExitCode == 97 {
			return nil, fmt.Errorf("the image has no bash, which the clean room needs. Pick another image")
		}
		if err == nil {
			err = errors.New(Clip(strings.TrimSpace(res.Output), 300))
		}
		return nil, fmt.Errorf("couldn't unpack the folder in the Workshop clean room: %v", err)
	}
	b.Copied = files
	return b, nil
}

// packDir packs a folder as tar.gz, links left out, and refuses one that is too big.
func packDir(dir string, max int64) ([]byte, int, error) {
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	files := 0
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil // a folder that can't be read is left out
		}
		rel, _ := filepath.Rel(dir, path)
		if rel == "." {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		if !info.Mode().IsRegular() && !info.IsDir() {
			return nil // links, sockets and devices stay here
		}
		hdr, err := tar.FileInfoHeader(info, "")
		if err != nil {
			return nil
		}
		hdr.Name = filepath.ToSlash(rel)
		hdr.Uid, hdr.Gid, hdr.Uname, hdr.Gname = 0, 0, "", ""
		if info.IsDir() {
			hdr.Name += "/"
			return tw.WriteHeader(hdr)
		}
		f, err := os.Open(path)
		if err != nil {
			return nil
		}
		defer f.Close()
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if _, err := io.Copy(tw, io.LimitReader(f, info.Size())); err != nil {
			return err
		}
		files++
		if int64(buf.Len()) > max {
			return fmt.Errorf("the folder is over %d MB packed, too big to copy into a Workshop clean room. Start in a smaller folder, or use --sandbox docker", max>>20)
		}
		return nil
	})
	if err != nil {
		return nil, 0, err
	}
	if err := tw.Close(); err != nil {
		return nil, 0, err
	}
	if err := gz.Close(); err != nil {
		return nil, 0, err
	}
	if int64(buf.Len()) > max {
		return nil, 0, fmt.Errorf("the folder is over %d MB packed, too big to copy into a Workshop clean room", max>>20)
	}
	return buf.Bytes(), files, nil
}

// Remote says whether the clean room is on another machine: no shared folder.
func (b *Box) Remote() bool { return b != nil && b.ws != nil }

// wsCommand is the local process that carries one script to the workspace:
// Studio-cli starting itself, so bash, time limits and background jobs work
// the same as with Docker.
func (b *Box) wsCommand(ctx context.Context, cwd, script string, timeout time.Duration) *exec.Cmd {
	self, err := os.Executable()
	if err != nil {
		self = os.Args[0]
	}
	secs := 3600
	if timeout > 0 {
		secs = int(timeout.Seconds()) + 5
	}
	args := []string{"workshop-exec", strconv.Itoa(secs), cwd, script}
	var cmd *exec.Cmd
	if ctx == nil {
		cmd = exec.Command(self, args...)
	} else {
		cmd = exec.CommandContext(ctx, self, args...)
	}
	cmd.Env = append(os.Environ(), wsURLEnv+"="+b.ws.url, wsKeyEnv+"="+b.ws.key, wsRunEnv+"="+b.ws.run, "STUDIO_CLI_SHOW_ARGS=1")
	return cmd
}

// WorkshopExec is that helper process: `studio-cli workshop-exec <seconds> <cwd> <script>`.
// It prints the command's output and returns its exit code.
func WorkshopExec(args []string, out io.Writer) int {
	if len(args) != 3 || os.Getenv(wsRunEnv) == "" {
		fmt.Fprintln(out, "workshop-exec is Studio-cli's own helper, not a command to type")
		return 2
	}
	secs, _ := strconv.Atoi(args[0])
	w := &wsRoom{url: os.Getenv(wsURLEnv), key: os.Getenv(wsKeyEnv), run: os.Getenv(wsRunEnv)}
	inner := "bash -c " + shellQuote(args[2])
	if secs > 0 && secs < 3600 {
		inner = "timeout -k 2 " + strconv.Itoa(secs) + " " + inner
	}
	command := "export STUDIO_CLI=1 TERM=dumb PAGER=cat GIT_PAGER=cat NO_COLOR=1; cd " + shellQuote(args[1]) + " 2>/dev/null || cd " + wsSrc + "; " + inner
	res, err := w.exec(context.Background(), command, secs)
	if err != nil {
		fmt.Fprintln(out, err.Error())
		return 125
	}
	fmt.Fprint(out, res.Output)
	if res.Truncated {
		fmt.Fprintln(out, "\n[Workshop kept only the first 256 KB of this output]")
	}
	if res.TimedOut {
		return 124
	}
	return res.ExitCode
}

// Put writes one file into the room's copy of the folder.
func (b *Box) Put(ctx context.Context, rel string, data []byte) error {
	_, _, err := b.ws.call(ctx, "PUT", "/api/runs/"+url.PathEscape(b.ws.run)+"/files?path="+url.QueryEscape("src/"+filepath.ToSlash(rel)), data, "application/octet-stream")
	return err
}

// Changed lists the files in the room that are new or changed since the copy, at most 2000, without .git.
func (b *Box) Changed(ctx context.Context) ([]string, error) {
	res, err := b.ws.exec(ctx, "cd "+wsSrc+" && find . -type f -newer "+wsMark+" -not -path './.git/*' -not -path './.studio-cli-files/*' 2>/dev/null | head -n 2000", 120)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, l := range strings.Split(res.Output, "\n") {
		if l = strings.TrimPrefix(strings.TrimSpace(l), "./"); l != "" && safeRel(l) {
			out = append(out, l)
		}
	}
	return out, nil
}

func safeRel(p string) bool {
	if p == "" || strings.HasPrefix(p, "/") || strings.ContainsAny(p, "\x00\n") {
		return false
	}
	for _, part := range strings.Split(filepath.ToSlash(p), "/") {
		if part == ".." || part == "" {
			return false
		}
	}
	return true
}

// Pull copies the named files from the room into the working folder on this
// machine, and returns how many it wrote. Only plain files, only inside the
// folder, never through a link that leads out of it.
func (b *Box) Pull(ctx context.Context, files []string) (int, error) {
	var list strings.Builder
	for _, f := range files {
		if safeRel(f) {
			list.WriteString(f + "\n")
		}
	}
	if list.Len() == 0 {
		return 0, nil
	}
	if _, _, err := b.ws.call(ctx, "PUT", "/api/runs/"+url.PathEscape(b.ws.run)+"/files?path=.studio-cli-pull.txt", []byte(list.String()), "text/plain"); err != nil {
		return 0, err
	}
	res, err := b.ws.exec(ctx, "cd "+wsSrc+" && tar czf /work/.studio-cli-out.tgz -T /work/.studio-cli-pull.txt && echo packed", 600)
	if err != nil {
		return 0, err
	}
	if !strings.Contains(res.Output, "packed") {
		return 0, fmt.Errorf("couldn't pack the files in the room: %s", Clip(strings.TrimSpace(res.Output), 300))
	}
	raw, _, err := b.ws.call(ctx, "GET", "/api/runs/"+url.PathEscape(b.ws.run)+"/files?path=.studio-cli-out.tgz", nil, "")
	if err != nil {
		return 0, err
	}
	gz, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return 0, errors.New("what came back from the room is not a packed folder")
	}
	root, err := filepath.EvalSymlinks(b.Dir)
	if err != nil {
		return 0, err
	}
	tr := tar.NewReader(gz)
	n := 0
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return n, err
		}
		name := strings.TrimPrefix(filepath.ToSlash(hdr.Name), "./")
		if hdr.Typeflag != tar.TypeReg || !safeRel(name) {
			continue
		}
		dst := filepath.Join(b.Dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return n, err
		}
		// The folder the file lands in must really be inside the working folder.
		real, err := filepath.EvalSymlinks(filepath.Dir(dst))
		if err != nil {
			return n, err
		}
		if r, err := filepath.Rel(root, real); err != nil || r == ".." || strings.HasPrefix(r, ".."+string(filepath.Separator)) {
			continue
		}
		if st, err := os.Lstat(dst); err == nil && !st.Mode().IsRegular() {
			continue // never write through a link or over a folder
		}
		mode := os.FileMode(hdr.Mode).Perm() &^ 0o022
		if mode == 0 {
			mode = 0o644
		}
		f, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, mode)
		if err != nil {
			return n, err
		}
		_, err = io.Copy(f, io.LimitReader(tr, 64<<20))
		f.Close()
		if err != nil {
			return n, err
		}
		_ = os.Chmod(dst, mode)
		n++
	}
	return n, nil
}

func (b *Box) wsClose() {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	_, _, _ = b.ws.call(ctx, "POST", "/api/runs/"+url.PathEscape(b.ws.run)+"/cancel", []byte("{}"), "application/json")
}
