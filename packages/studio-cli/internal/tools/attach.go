package tools

import (
	"context"
	"crypto/sha1"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// MarkitdownVersion is the version Hermes Studio pins; uvx fetches this one.
const MarkitdownVersion = "0.1.9"

// Kinds of file a message can carry.
const (
	KindPicture  = "picture"
	KindAudio    = "audio"
	KindVideo    = "video"
	KindDocument = "document"
)

// docExts are what markitdown turns into Markdown: the same list Hermes Studio uses.
var docExts = map[string]bool{".pdf": true, ".docx": true, ".pptx": true, ".xlsx": true, ".xls": true, ".html": true, ".htm": true, ".epub": true, ".msg": true, ".ipynb": true, ".rtf": true, ".odt": true}

// audioExts map to the format name sent to the model; "" means convert to mp3 first.
var audioExts = map[string]string{".wav": "wav", ".mp3": "mp3", ".m4a": "", ".ogg": "", ".oga": "", ".opus": "", ".flac": "", ".aac": "", ".wma": ""}

var videoExts = map[string]string{".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mkv": "video/x-matroska", ".mpeg": "video/mpeg", ".mpg": "video/mpeg"}

// AttachKind says what a file would be sent as, or "" for a file that is
// only named in the message (the model opens it with its tools).
func AttachKind(path string) string {
	ext := strings.ToLower(filepath.Ext(path))
	switch {
	case isImage(path):
		return KindPicture
	case docExts[ext]:
		return KindDocument
	case videoExts[ext] != "":
		return KindVideo
	}
	if _, ok := audioExts[ext]; ok {
		return KindAudio
	}
	return ""
}

// MaxAudioBytes and MaxVideoBytes cap what is sent inside a message.
const (
	MaxAudioBytes = 25 << 20
	MaxVideoBytes = 20 << 20
)

// LoadAudio reads a sound file for an input_audio part: base64 and "wav" or
// "mp3". Other formats are converted to mp3 with ffmpeg.
func LoadAudio(ctx context.Context, path string) (data, format string, err error) {
	format = audioExts[strings.ToLower(filepath.Ext(path))]
	src := path
	if format == "" {
		ff, lerr := exec.LookPath("ffmpeg")
		if lerr != nil {
			return "", "", fmt.Errorf("%s: models take wav or mp3, and ffmpeg is not installed to convert it. Install ffmpeg, or convert the file yourself", filepath.Base(path))
		}
		tmp, terr := os.CreateTemp("", "studio-cli-audio-*.mp3")
		if terr != nil {
			return "", "", terr
		}
		tmp.Close()
		defer os.Remove(tmp.Name())
		cctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		if out, cerr := exec.CommandContext(cctx, ff, "-y", "-loglevel", "error", "-i", path, "-vn", "-ac", "1", "-b:a", "64k", tmp.Name()).CombinedOutput(); cerr != nil {
			return "", "", fmt.Errorf("ffmpeg could not convert %s: %s", filepath.Base(path), Clip(strings.TrimSpace(string(out)), 300))
		}
		src, format = tmp.Name(), "mp3"
	}
	raw, err := readCapped(src, MaxAudioBytes, "sound file")
	if err != nil {
		return "", "", err
	}
	return base64.StdEncoding.EncodeToString(raw), format, nil
}

// LoadVideo reads a video file as a data: URL for a video_url part.
func LoadVideo(path string) (string, error) {
	raw, err := readCapped(path, MaxVideoBytes, "video")
	if err != nil {
		return "", err
	}
	return "data:" + videoExts[strings.ToLower(filepath.Ext(path))] + ";base64," + base64.StdEncoding.EncodeToString(raw), nil
}

func readCapped(path string, max int64, what string) ([]byte, error) {
	st, err := os.Stat(path)
	if err != nil {
		return nil, fmt.Errorf("can't read %s: %v", path, err)
	}
	if st.Size() > max {
		return nil, fmt.Errorf("%s is %d MB; a %s inside a message can be %d MB at most. Cut it shorter with ffmpeg, or name the file in your message and let the model work on it with bash", filepath.Base(path), st.Size()>>20, what, max>>20)
	}
	return os.ReadFile(path)
}

// MarkitdownOff reports whether STUDIO_MARKITDOWN turned the converter off.
func MarkitdownOff() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("STUDIO_MARKITDOWN"))) {
	case "0", "false", "no", "off":
		return true
	}
	return false
}

// MarkitdownCmd is how markitdown is started: itself when installed, else
// uvx with Studio's pinned version. Tests swap it.
var MarkitdownCmd = func() []string {
	if p, err := exec.LookPath("markitdown"); err == nil {
		return []string{p}
	}
	if p, err := exec.LookPath("uvx"); err == nil {
		return []string{p, "--from", "markitdown[all]==" + MarkitdownVersion, "markitdown"}
	}
	return nil
}

// ErrNoMarkitdown means there is nothing to convert documents with.
var ErrNoMarkitdown = fmt.Errorf("markitdown is not installed (pipx install 'markitdown[all]==%s', or install uv)", MarkitdownVersion)

// MarkdownCopy converts a document (PDF, Office, HTML, EPUB …) to Markdown
// with markitdown, the way Hermes Studio does for attachments, and returns
// the copy's path inside dir. The same file gives the same copy, so a second
// attach is free.
func MarkdownCopy(ctx context.Context, path, dir string) (string, error) {
	if MarkitdownOff() {
		return "", fmt.Errorf("document conversion is off (STUDIO_MARKITDOWN=0)")
	}
	st, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("can't read %s: %v", path, err)
	}
	if st.Size() > 50<<20 {
		return "", fmt.Errorf("%s is over 50 MB, too big to convert", filepath.Base(path))
	}
	cmd := MarkitdownCmd()
	if cmd == nil {
		return "", ErrNoMarkitdown
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	sum := sha1.Sum([]byte(fmt.Sprintf("%s|%d|%d", path, st.Size(), st.ModTime().UnixNano())))
	out := filepath.Join(dir, filepath.Base(path)+"."+hex.EncodeToString(sum[:4])+".md")
	if c, err := os.Stat(out); err == nil && c.Size() > 0 {
		return out, nil
	}
	cctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	// "--" keeps a file name that starts with a dash from being read as an option.
	args := append(append([]string{}, cmd[1:]...), "-o", out, "--", path)
	if msg, err := exec.CommandContext(cctx, cmd[0], args...).CombinedOutput(); err != nil {
		os.Remove(out)
		last := strings.TrimSpace(string(msg))
		if i := strings.LastIndexByte(last, '\n'); i >= 0 {
			last = last[i+1:]
		}
		return "", fmt.Errorf("markitdown could not convert %s: %s", filepath.Base(path), Clip(last, 300))
	}
	if c, err := os.Stat(out); err != nil || c.Size() == 0 {
		os.Remove(out)
		return "", fmt.Errorf("%s has no text markitdown could read (a scanned PDF has none: attach the pages as pictures instead)", filepath.Base(path))
	}
	return out, nil
}
