package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
	"net/url"
	"regexp"
	"strings"
)

var (
	reDrop  = regexp.MustCompile(`(?is)<(script|style|noscript|svg|head|nav|footer)[^>]*>.*?</(script|style|noscript|svg|head|nav|footer)>`)
	reNote  = regexp.MustCompile(`(?s)<!--.*?(-->|$)`)
	reBreak = regexp.MustCompile(`(?i)</?(p|div|br|li|tr|h[1-6]|section|article|pre|table|ul|ol)[^>]*>`)
	reLink  = regexp.MustCompile(`(?is)<a\s[^>]*href="([^"#][^"]*)"[^>]*>(.*?)</a>`)
	reTag   = regexp.MustCompile(`(?s)<[^>]+>`)
	reBlank = regexp.MustCompile(`\n[ \t]*\n[ \t\n]*`)
	reSpace = regexp.MustCompile(`[ \t]+`)
)

// HTMLToText is a rough page-to-text: enough for a model to read a page.
func HTMLToText(page string) string {
	// Comments go first and whole: a reader of the page never sees them, and
	// they are where instructions for AI agents get planted.
	s := reNote.ReplaceAllString(page, " ")
	s = reDrop.ReplaceAllString(s, " ")
	s = reLink.ReplaceAllString(s, "$2 ($1)")
	s = reBreak.ReplaceAllString(s, "\n")
	s = reTag.ReplaceAllString(s, "")
	s = html.UnescapeString(s)
	s = reSpace.ReplaceAllString(s, " ")
	s = reBlank.ReplaceAllString(s, "\n\n")
	return strings.TrimSpace(s)
}

// WebFetch reads a page as text.
func WebFetch() *Tool {
	type in struct {
		URL string `json:"url"`
	}
	return &Tool{
		Kind: KindNet,
		Def: toolDef("web_fetch",
			"Fetch a web page or API address and return it as text (HTML is turned into plain text). For JSON APIs, headers or POST use bash with curl.",
			`{"type":"object","properties":{"url":{"type":"string"}},"required":["url"]}`),
		Summary: func(args json.RawMessage) string {
			var a in
			_ = json.Unmarshal(args, &a)
			return a.URL
		},
		Run: func(ctx context.Context, args json.RawMessage) Result {
			var a in
			if err := decode(args, &a); err != nil {
				return Errorf("%v", err)
			}
			if !strings.HasPrefix(a.URL, "http://") && !strings.HasPrefix(a.URL, "https://") {
				return Errorf("url must start with http:// or https://")
			}
			raw, ctype, err := fetch(ctx, a.URL, 8<<20)
			if err != nil {
				return Errorf("%v", err)
			}
			text := string(raw)
			if strings.Contains(ctype, "html") || strings.Contains(strings.ToLower(text[:min(len(text), 300)]), "<html") {
				text = HTMLToText(text)
			}
			return Result{Text: Clip(text, 40000)}
		},
	}
}

// WebSearch asks a SearXNG server.
func WebSearch(base string) *Tool {
	type in struct {
		Query string `json:"query"`
	}
	return &Tool{
		Kind: KindNet,
		Def: toolDef("web_search",
			"Search the web (the house's own SearXNG). Returns titles, addresses and short excerpts; open a result with web_fetch.",
			`{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}`),
		Summary: func(args json.RawMessage) string {
			var a in
			_ = json.Unmarshal(args, &a)
			return a.Query
		},
		Run: func(ctx context.Context, args json.RawMessage) Result {
			var a in
			if err := decode(args, &a); err != nil {
				return Errorf("%v", err)
			}
			u := strings.TrimRight(base, "/")
			if !strings.HasSuffix(u, "/search") {
				u += "/search"
			}
			raw, _, err := fetch(ctx, u+"?format=json&q="+url.QueryEscape(a.Query), 4<<20)
			if err != nil {
				return Errorf("%v. Check search_url and that SearXNG allows format=json", err)
			}
			var out struct {
				Results []struct {
					Title   string `json:"title"`
					URL     string `json:"url"`
					Content string `json:"content"`
				} `json:"results"`
			}
			if err := json.Unmarshal(raw, &out); err != nil {
				return Errorf("the search server didn't send JSON. In SearXNG's settings.yml add json to search.formats")
			}
			if len(out.Results) == 0 {
				return Result{Text: "No results."}
			}
			var b strings.Builder
			for i, r := range out.Results {
				if i == 8 {
					break
				}
				fmt.Fprintf(&b, "%d. %s\n   %s\n   %s\n", i+1, r.Title, r.URL, Clip(r.Content, 400))
			}
			return Result{Text: b.String()}
		},
	}
}
