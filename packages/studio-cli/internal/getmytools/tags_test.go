package getmytools

import (
	"strings"
	"testing"
)

func TestPicker_TagsSortTheShelf(t *testing.T) {
	all := []Tool{
		{Name: "mcp__unraid__container_action", Server: "unraid", Orig: "container_action", About: "Start, stop or restart a Docker container."},
		{Name: "mcp__unraid__get_container_logs", Server: "unraid", Orig: "get_container_logs", About: "The last lines of a container's log."},
		{Name: "mcp__faith__home_control", Server: "faith", Orig: "home_control", About: "Turn lights and switches on or off."},
		{Name: "mcp__radio__radio_rooms", Server: "radio", Orig: "radio_rooms", About: "The rooms and who reads them."},
	}
	Tag(all, TagRules{
		Tags:   map[string][]string{"mcp__unraid__container_*": {"Restart", "containers"}},
		Skills: map[string][]string{"fix-container": {"mcp__unraid__container_action", "mcp__unraid__get_container_*"}},
	})
	if got := strings.Join(all[0].Tags, ","); got != "does,containers,restart" {
		t.Fatalf("kind first, topics and own tags sorted, no repeats: %s", got)
	}
	if got := strings.Join(all[1].Tags, ","); got != "reads,containers,logs" {
		t.Fatalf("container logs: %s", got)
	}
	if got := strings.Join(all[2].Tags, ","); got != "home" {
		t.Fatalf("lights: %s", got)
	}
	if got := strings.Join(all[3].Tags, ","); got != "messages" {
		t.Fatalf("rooms, no kind in its name: %s", got)
	}
	if len(all[0].Skills) != 1 || len(all[1].Skills) != 1 || len(all[2].Skills) != 0 {
		t.Fatalf("skills: %v %v %v", all[0].Skills, all[1].Skills, all[2].Skills)
	}
	// The ranker doesn't read the tags (they made the small ranker worse).
	if strings.Contains(RankDoc(all[0]), "[") {
		t.Fatalf("rank doc: %s", RankDoc(all[0]))
	}
	if n := Narrow(all, Filter{Tag: "CONTAINERS"}); len(n) != 2 {
		t.Fatalf("tag filter ignores case: %d", len(n))
	}
	if n := Narrow(all, Filter{App: "unraid", Tag: "does"}); len(n) != 1 || n[0].Orig != "container_action" {
		t.Fatalf("app and tag: %v", n)
	}
	if n := Narrow(all, Filter{Skill: "fix-container"}); len(n) != 2 {
		t.Fatalf("skill: %v", n)
	}
	if n := Narrow(all, Filter{App: "nope"}); len(n) != 0 {
		t.Fatalf("unknown app: %v", n)
	}
	g := Groups(all)
	if len(g) != 3 || g[0].App != "faith" || g[2].App != "unraid" || len(g[2].Tools) != 2 || g[2].TopTags(1)[0] != "containers" {
		t.Fatalf("groups: %+v", g)
	}
}
