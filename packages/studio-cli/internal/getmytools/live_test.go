package getmytools

// A live test of the picker on the house toolbox (303 tools from nine house
// apps, copied from Wizard815/getmytools demo/house) against real models.
// Off unless GMT_LIVE is set; it calls the model server and costs money.
//
//	GMT_LIVE=https://openrouter.ai/api/v1 GMT_LIVE_KEY=... \
//	GMT_LIVE_PICKERS=words,full:google/gemma-4-26b-a4b-it,lite:nvidia/nemotron-3.5-rerank-8b \
//	GMT_LIVE_SET=holdout2 go test ./internal/getmytools -run TestPicker_Live -v -timeout 60m
//
// Argos: GMT_LIVE=http://argos:8080/v1 GMT_LIVE_KEY=$ARGOS_API_KEY.
// A picker is words, full:<chat model>, lite:<ranker> or lite:<ranker>+<check ranker>.

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type liveAsk struct {
	q    string
	want []string
}

func liveHouse(t *testing.T, set string) ([]Tool, map[string]string, []liveAsk) {
	var box map[string]map[string]struct {
		Description string   `json:"description"`
		Props       []string `json:"props"`
	}
	var about map[string]string
	b, _ := os.ReadFile("testdata/tools.json")
	if err := json.Unmarshal(b, &box); err != nil {
		t.Fatal(err)
	}
	b, _ = os.ReadFile("testdata/shelves.json")
	_ = json.Unmarshal(b, &about)
	var all []Tool
	for server, tools := range box {
		for name, tl := range tools {
			props := append([]string(nil), tl.Props...)
			sort.Strings(props)
			all = append(all, Tool{Name: server + "__" + name, Server: server, Orig: name, About: tl.Description, Args: props})
		}
	}
	sort.Slice(all, func(i, j int) bool { return all[i].Name < all[j].Name })
	f, err := os.Open("testdata/" + set + ".txt")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var asks []liveAsk
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "#") || !strings.Contains(line, "|") {
			continue
		}
		q, a, _ := strings.Cut(line, "|")
		asks = append(asks, liveAsk{strings.TrimSpace(q), strings.Fields(a)})
	}
	return all, about, asks
}

func livePost(ctx context.Context, path string, body any, out any) (float64, error) {
	return livePostTo(ctx, os.Getenv("GMT_LIVE"), path, body, out)
}

func livePostTo(ctx context.Context, base, path string, body any, out any) (float64, error) {
	b, _ := json.Marshal(body)
	var err error
	for try := 0; try < 4; try++ {
		if try > 0 {
			time.Sleep(time.Duration(try*try) * time.Second)
		}
		req, _ := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(base, "/")+path, bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Argos-Priority", "low")
		if k := os.Getenv("GMT_LIVE_KEY"); k != "" {
			req.Header.Set("Authorization", "Bearer "+k)
		}
		var res *http.Response
		res, err = http.DefaultClient.Do(req)
		if err != nil {
			continue
		}
		raw, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode == 429 || res.StatusCode >= 500 {
			err = fmt.Errorf("%d %s", res.StatusCode, string(raw[:min(len(raw), 200)]))
			continue
		}
		if res.StatusCode/100 != 2 {
			return 0, fmt.Errorf("%d %s", res.StatusCode, string(raw[:min(len(raw), 300)]))
		}
		var usage struct {
			Usage struct {
				Cost float64 `json:"cost"`
			} `json:"usage"`
		}
		_ = json.Unmarshal(raw, &usage)
		return usage.Usage.Cost, json.Unmarshal(raw, out)
	}
	return 0, err
}

func TestPicker_Live(t *testing.T) {
	if os.Getenv("GMT_LIVE") == "" {
		t.Skip("set GMT_LIVE to a model server's /v1 address")
	}
	set := os.Getenv("GMT_LIVE_SET")
	if set == "" {
		set = "holdout2"
	}
	all, about, asks := liveHouse(t, set)
	if f := os.Getenv("GMT_LIVE_EXAMPLES"); f != "" { // {server__tool: [asks]}: example asks per tool
		var ex map[string][]string
		b, err := os.ReadFile(f)
		if err != nil || json.Unmarshal(b, &ex) != nil {
			t.Fatalf("examples: %v", err)
		}
		for i := range all {
			all[i].Examples = ex[all[i].Name]
		}
	}
	if os.Getenv("GMT_LIVE_TAGS") != "" { // code-made tags in what the ranker and the embedding read
		Tag(all, TagRules{})
	}
	pickers := strings.Split(os.Getenv("GMT_LIVE_PICKERS"), ",")
	var mu sync.Mutex
	for _, spec := range pickers {
		kind, model, _ := strings.Cut(spec, ":")
		var cost float64
		addCost := func(c float64) { mu.Lock(); cost += c; mu.Unlock() }
		p := &Picker{About: about, Max: 3}
		p.Rules.Meaning, _ = strconv.ParseFloat(os.Getenv("GMT_LIVE_MEANING"), 64) // -1 = ranker only
		if r := os.Getenv("GMT_LIVE_RULES"); r != "" {                             // stand,close,clear
			_, _ = fmt.Sscanf(r, "%g,%g,%g", &p.Rules.Stand, &p.Rules.Close, &p.Rules.Clear)
		}
		rank := func(m string) func(ctx context.Context, q string, docs []string) ([]float64, error) {
			return func(ctx context.Context, q string, docs []string) ([]float64, error) {
				// GMT_LIVE_CACHE keeps ranker scores on disk, so rules can be tuned without paying again.
				cache := ""
				if dir := os.Getenv("GMT_LIVE_CACHE"); dir != "" {
					h := sha256.Sum256([]byte(m + "\x00" + q + "\x00" + strings.Join(docs, "\x00")))
					cache = filepath.Join(dir, hex.EncodeToString(h[:8])+".json")
					if b, err := os.ReadFile(cache); err == nil {
						var s []float64
						if json.Unmarshal(b, &s) == nil && len(s) == len(docs) {
							return s, nil
						}
					}
				}
				var out struct {
					Results []struct {
						Index int     `json:"index"`
						Score float64 `json:"relevance_score"`
					} `json:"results"`
				}
				c, err := livePost(ctx, "/rerank", map[string]any{"model": m, "query": q, "documents": docs}, &out)
				addCost(c)
				if err != nil {
					return nil, err
				}
				s := make([]float64, len(docs))
				for _, r := range out.Results {
					s[r.Index] = r.Score
				}
				if cache != "" {
					_ = os.MkdirAll(filepath.Dir(cache), 0o700)
					b, _ := json.Marshal(s)
					_ = os.WriteFile(cache, b, 0o600)
				}
				return s, nil
			}
		}
		if eu := os.Getenv("GMT_LIVE_EMBED_URL"); eu != "" { // url|model: the embedding step before the ranker
			eurl, emodel, _ := strings.Cut(eu, "|")
			p.Shortlist, _ = strconv.Atoi(os.Getenv("GMT_LIVE_SHORTLIST"))
			p.RefTools, _ = strconv.Atoi(os.Getenv("GMT_LIVE_REF")) // -1 = no yardstick
			p.Embed = func(ctx context.Context, texts []string) ([][]float64, error) {
				var out struct {
					Data []struct {
						Index     int       `json:"index"`
						Embedding []float64 `json:"embedding"`
					} `json:"data"`
				}
				if _, err := livePostTo(ctx, eurl, "/embeddings", map[string]any{"model": emodel, "input": texts}, &out); err != nil {
					return nil, err
				}
				vs := make([][]float64, len(texts))
				for _, d := range out.Data {
					if d.Index >= 0 && d.Index < len(vs) {
						vs[d.Index] = d.Embedding
					}
				}
				return vs, nil
			}
		}
		switch kind {
		case "full":
			p.Ask = func(ctx context.Context, system, user string) (string, error) {
				var out struct {
					Choices []struct {
						Message struct {
							Content string `json:"content"`
						} `json:"message"`
					} `json:"choices"`
				}
				c, err := livePost(ctx, "/chat/completions", map[string]any{"model": model, "temperature": 0, "max_tokens": 1500, "reasoning_effort": "low",
					"messages": []map[string]string{{"role": "system", "content": system}, {"role": "user", "content": user}}}, &out)
				addCost(c)
				if err != nil || len(out.Choices) == 0 {
					return "", fmt.Errorf("no answer: %v", err)
				}
				return out.Choices[0].Message.Content, nil
			}
		case "lite":
			first, check, _ := strings.Cut(model, "+")
			p.Rank = rank(first)
			if check != "" {
				p.Check = rank(check)
			}
		}
		type row struct {
			ok, one, none bool
			got           []string
			by            string
		}
		rows := make([]row, len(asks))
		start := time.Now()
		var wg sync.WaitGroup
		sem := make(chan struct{}, 6)
		for i, a := range asks {
			wg.Add(1)
			go func(i int, a liveAsk) {
				defer wg.Done()
				sem <- struct{}{}
				defer func() { <-sem }()
				pick := p.Choose(context.Background(), a.q, all, nil, 3)
				r := row{by: pick.By + " " + pick.Note, got: pick.Tools, none: len(pick.Tools) == 0, one: len(pick.Tools) == 1}
				for _, g := range pick.Tools {
					r.ok = r.ok || contains(a.want, g)
				}
				if len(a.want) > 0 && a.want[0] == "-" { // nothing should be handed
					r.ok = r.none
				}
				rows[i] = r
			}(i, a)
		}
		wg.Wait()
		right, tools := 0, 0
		for i, r := range rows {
			if r.ok {
				right++
			} else if testing.Verbose() {
				t.Logf("  miss %-14s %q want %v got %v (%s)", spec, asks[i].q, asks[i].want[:min(2, len(asks[i].want))], r.got, r.by)
			}
			tools += len(r.got)
		}
		t.Logf("%-48s right %d/%d (%.0f%%), %.1f tools handed per ask, %.1fs per ask, $%.4f",
			spec, right, len(asks), 100*float64(right)/float64(len(asks)), float64(tools)/float64(len(asks)), time.Since(start).Seconds()/float64(len(asks))*6, cost)
	}
}
