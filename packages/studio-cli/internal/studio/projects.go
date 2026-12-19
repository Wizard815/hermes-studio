package studio

import (
	"context"
	"fmt"
	"net/url"
	"strings"
	"time"
)

// Projects lists the projects on this Studio, and the projects that paired
// Studios share with it. A project that is on a paired Studio is written
// name@studio: that is also how Tell names it.
func (c *Client) Projects(ctx context.Context) (string, error) {
	out, err := c.do(ctx, "GET", "/api/studio/projects", nil, 30*time.Second)
	if err != nil {
		return "", projectsErr(err)
	}
	var b strings.Builder
	list, _ := out["projects"].([]any)
	b.WriteString("On this Studio:\n")
	if len(list) == 0 {
		b.WriteString("  no projects\n")
	}
	for _, x := range list {
		m, _ := x.(map[string]any)
		coord := "coordinator"
		if str(m["coordinatorSessionId"]) == "" {
			coord = "no coordinator chat"
		}
		fmt.Fprintf(&b, "  %s  %s  [%s%s]\n", str(m["id"]), str(m["name"]), coord, counts(m["counts"]))
	}
	peers, err := c.peers(ctx)
	if err != nil {
		fmt.Fprintf(&b, "Paired Studios: could not be listed (%v)\n", err)
		return b.String(), nil
	}
	for _, p := range peers {
		if !p.approved {
			continue
		}
		fmt.Fprintf(&b, "On the paired Studio %q (%s):\n", p.label, p.id)
		shared, err := c.do(ctx, "GET", "/api/studio/peers/"+url.PathEscape(p.id)+"/projects", nil, 30*time.Second)
		if err != nil {
			fmt.Fprintf(&b, "  not reachable: %v\n", err)
			continue
		}
		items, _ := shared["projects"].([]any)
		if len(items) == 0 {
			b.WriteString("  it shares no projects with this Studio\n")
		}
		for _, x := range items {
			m, _ := x.(map[string]any)
			fmt.Fprintf(&b, "  %s@%s  %s  [%s]\n", str(m["id"]), p.label, str(m["name"]), strings.TrimPrefix(counts(m["counts"]), ", "))
		}
	}
	return b.String(), nil
}

// Tell leaves a message for a project's coordinator. project is an id or a
// name on this Studio, or id@studio for a project a paired Studio shares.
// The message is queued: the coordinator reads it when it next wakes, and
// answers in its own project, not here.
func (c *Client) Tell(ctx context.Context, project, text string) (string, error) {
	project, text = strings.TrimSpace(project), strings.TrimSpace(text)
	if project == "" || text == "" {
		return "", fmt.Errorf("tell needs a project (see action projects) and text")
	}
	if len(text) > 4000 {
		return "", fmt.Errorf("the message is %d characters; a coordinator takes at most 4000. Shorten it, or put the detail in a file and name the file", len(text))
	}
	if id, where, ok := strings.Cut(project, "@"); ok {
		peers, err := c.peers(ctx)
		if err != nil {
			return "", projectsErr(err)
		}
		for _, p := range peers {
			if strings.EqualFold(p.label, where) || p.id == where {
				if !p.approved {
					return "", fmt.Errorf("the Studio %q is paired but not approved yet. Approve it in Studio first", p.label)
				}
				_, err := c.do(ctx, "POST", "/api/studio/peers/"+url.PathEscape(p.id)+"/projects/"+url.PathEscape(id)+"/message", map[string]any{"text": text}, time.Minute)
				if err != nil {
					return "", err
				}
				return fmt.Sprintf("Sent to the coordinator of %s on the Studio %q. It answers in its own project, not here.", id, p.label), nil
			}
		}
		return "", fmt.Errorf("no paired Studio is called %q. Action projects lists them", where)
	}
	if _, err := c.do(ctx, "POST", "/api/studio/projects/"+url.PathEscape(project)+"/message", map[string]any{"app": "Studio-cli (" + c.Name + ")", "text": text}, time.Minute); err != nil {
		return "", projectsErr(err)
	}
	return fmt.Sprintf("Left for the coordinator of %s. It reads it when it next wakes and answers in its own project, not here: read that chat later to see what it did.", project), nil
}

type peer struct {
	id, label string
	approved  bool
}

func (c *Client) peers(ctx context.Context) ([]peer, error) {
	out, err := c.do(ctx, "GET", "/api/studio/peers", nil, 30*time.Second)
	if err != nil {
		return nil, err
	}
	var list []peer
	items, _ := out["peers"].([]any)
	for _, x := range items {
		m, _ := x.(map[string]any)
		list = append(list, peer{id: str(m["id"]), label: str(m["label"]), approved: m["approved"] == true})
	}
	return list, nil
}

func counts(v any) string {
	m, _ := v.(map[string]any)
	var parts []string
	for _, k := range [][2]string{{"needsYou", "need you"}, {"working", "working"}, {"done", "done"}} {
		if n, _ := m[k[0]].(float64); n > 0 {
			parts = append(parts, fmt.Sprintf("%d %s", int(n), k[1]))
		}
	}
	if len(parts) == 0 {
		return ""
	}
	return ", " + strings.Join(parts, ", ")
}

// projectsErr explains the refusals Projects gives: it is for super admins.
func projectsErr(err error) error {
	if strings.Contains(err.Error(), "said 403") {
		return fmt.Errorf("Studio's projects are for super admins, and this token isn't one (403). Use a super admin's token")
	}
	return err
}

// Overall sends one message to Studio's overall coordinator (All projects)
// and returns its answer: `status`, `@<project> text`, or plain words it
// routes to the project that fits.
func (c *Client) Overall(ctx context.Context, text string) (string, error) {
	out, err := c.do(ctx, "POST", "/api/studio/projects/overall/message", map[string]any{"text": text}, 2*time.Minute)
	if err != nil {
		if strings.Contains(err.Error(), "404") || strings.Contains(err.Error(), "Not Found") {
			return "", fmt.Errorf("this Studio is too old for /assistant. Update Studio, then try again")
		}
		return "", err
	}
	return str(out["reply"]), nil
}
