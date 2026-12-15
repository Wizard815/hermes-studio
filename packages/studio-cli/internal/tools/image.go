package tools

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	_ "image/gif" // decoders
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// MaxImageSide is the longest side a picture is sent at.
const MaxImageSide = 1568

func isImage(path string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp":
		return true
	}
	return false
}

// IsImagePath reports whether a path looks like a picture.
func IsImagePath(path string) bool { return isImage(path) }

// LoadImage reads a picture file and returns a data: URL, shrunk when large.
func LoadImage(path string) (string, error) {
	st, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("can't read %s: %v", path, err)
	}
	if st.Size() > 40<<20 {
		return "", fmt.Errorf("%s is too big to send (%d MB)", path, st.Size()>>20)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("can't read %s: %v", path, err)
	}
	return EncodeImage(raw)
}

// EncodeImage turns picture bytes into a data: URL, shrunk when large.
func EncodeImage(raw []byte) (string, error) {
	mime := http.DetectContentType(raw)
	if !strings.HasPrefix(mime, "image/") {
		return "", fmt.Errorf("that file is not a picture (%s)", mime)
	}
	img, format, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		// A format Go can't decode (webp, bmp): send it as it is if it is small.
		if len(raw) > 5<<20 {
			return "", fmt.Errorf("this %s picture is too big to send unshrunk; convert it to PNG or JPEG first", mime)
		}
		return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(raw), nil
	}
	b := img.Bounds()
	if max(b.Dx(), b.Dy()) <= MaxImageSide && len(raw) <= 3<<20 && format != "gif" {
		return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(raw), nil
	}
	small := shrink(img, MaxImageSide)
	var out bytes.Buffer
	if format == "png" && len(raw) <= 3<<20 {
		err = png.Encode(&out, small)
		mime = "image/png"
	} else {
		err = jpeg.Encode(&out, small, &jpeg.Options{Quality: 85})
		mime = "image/jpeg"
	}
	if err != nil {
		return "", err
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(out.Bytes()), nil
}

// shrink scales a picture down so its longest side is at most side (box average).
func shrink(src image.Image, side int) image.Image {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	if max(w, h) <= side {
		return src
	}
	nw, nh := w*side/max(w, h), h*side/max(w, h)
	nw, nh = max(nw, 1), max(nh, 1)
	dst := image.NewRGBA(image.Rect(0, 0, nw, nh))
	for y := 0; y < nh; y++ {
		y0, y1 := b.Min.Y+y*h/nh, b.Min.Y+(y+1)*h/nh
		y1 = max(y1, y0+1)
		for x := 0; x < nw; x++ {
			x0, x1 := b.Min.X+x*w/nw, b.Min.X+(x+1)*w/nw
			x1 = max(x1, x0+1)
			var r, g, bl, a, n uint64
			// Sample at most 4x4 points per box: plenty for a model, and quick.
			sy, sx := max((y1-y0)/4, 1), max((x1-x0)/4, 1)
			for yy := y0; yy < y1; yy += sy {
				for xx := x0; xx < x1; xx += sx {
					cr, cg, cb, ca := src.At(xx, yy).RGBA()
					r, g, bl, a, n = r+uint64(cr), g+uint64(cg), bl+uint64(cb), a+uint64(ca), n+1
				}
			}
			i := dst.PixOffset(x, y)
			dst.Pix[i], dst.Pix[i+1], dst.Pix[i+2], dst.Pix[i+3] = uint8(r/n>>8), uint8(g/n>>8), uint8(bl/n>>8), uint8(a/n>>8)
		}
	}
	return dst
}

// ViewImage lets the model look at a picture file or web picture.
func ViewImage(env *Env, describe func(ctx context.Context, dataURL, question string) (string, error)) *Tool {
	type in struct {
		Path     string `json:"path"`
		Question string `json:"question"`
	}
	return &Tool{
		Kind: KindRead,
		Def: toolDef("view_image",
			"Look at a picture: a file path or an http(s) address (PNG, JPEG, GIF, WebP). Use it for screenshots, photos, diagrams and charts you made with bash. Optional question: what to look for.",
			`{"type":"object","properties":{"path":{"type":"string","description":"File path or URL."},"question":{"type":"string"}},"required":["path"]}`),
		Summary: PathArg,
		Run: func(ctx context.Context, args json.RawMessage) Result {
			var a in
			if err := decode(args, &a); err != nil {
				return Errorf("%v", err)
			}
			var url string
			var err error
			if strings.HasPrefix(a.Path, "http://") || strings.HasPrefix(a.Path, "https://") {
				var raw []byte
				raw, _, err = fetch(ctx, a.Path, 40<<20)
				if err == nil {
					url, err = EncodeImage(raw)
				}
			} else if err = env.Allowed(env.Abs(a.Path), false); err == nil {
				url, err = LoadImage(env.Abs(a.Path))
			}
			if err != nil {
				return Errorf("%v", err)
			}
			if describe != nil {
				text, err := describe(ctx, url, a.Question)
				if err != nil {
					return Errorf("the vision model couldn't look at it: %v", err)
				}
				return Result{Text: "What the vision model sees in " + a.Path + ":\n" + text}
			}
			return Result{Text: "The picture " + a.Path + " is attached below.", Images: []string{url}}
		},
	}
}

func fetch(ctx context.Context, url string, limit int64) ([]byte, string, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return nil, "", fmt.Errorf("%s is not an address this tool can open", url)
	}
	req.Header.Set("User-Agent", "studio-cli")
	req.Header.Set("Accept", "text/markdown, text/html;q=0.9, */*;q=0.5")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, "", fmt.Errorf("%s isn't answering (%v)", url, err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, limit))
	if res.StatusCode >= 400 {
		return nil, "", fmt.Errorf("%s answered %d", url, res.StatusCode)
	}
	return raw, res.Header.Get("Content-Type"), nil
}
