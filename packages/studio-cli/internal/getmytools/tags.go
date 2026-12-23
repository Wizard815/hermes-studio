package getmytools

import (
	"path"
	"regexp"
	"sort"
	"strings"
)

// Tags sort the shelf. Every tool belongs to its parent (the MCP server it
// came from: Tool.Server), gets a kind (reads or does) and topic tags made by
// code from its name and description, plus any tags the person set in config
// and the skills that name it (a SKILL.md's allowed-tools). Tags narrow what
// get_tool picks from, group what is handed and put back, and give the ranker
// a hint about look-alike tools. They add no powers: a tag only narrows.

// Topics are the code-made topic tags: a tag and the words that earn it.
var Topics = []struct {
	Tag string
	Re  *regexp.Regexp
}{
	{"containers", regexp.MustCompile(`\b(containers?|docker|compose|images?)\b`)},
	{"vms", regexp.MustCompile(`\b(vms?|virtual machines?|libvirt)\b`)},
	{"disks", regexp.MustCompile(`\b(disks?|drives?|array|parity|smart|nvme|ssd|spin)\b`)},
	{"gpus", regexp.MustCompile(`\b(gpus?|vram|mi50|cuda|rocm)\b`)},
	{"hardware", regexp.MustCompile(`\b(fans?|temperatures?|temps?|sensors?|hardware|cpu|ups|power draw)\b`)},
	{"logs", regexp.MustCompile(`\b(logs?|syslog|journal ?ctl)\b`)},
	{"alerts", regexp.MustCompile(`\b(alerts?|alarms?|health ?checks?|problems?|notifications?)\b`)},
	{"home", regexp.MustCompile(`\b(lights?|lamps?|thermostats?|locks?|switch(es)?|home assistant|devices?|scenes?)\b`)},
	{"cameras", regexp.MustCompile(`\b(cameras?|cams?|doorbell)\b`)},
	{"calendar", regexp.MustCompile(`\b(calendars?|events?|appointments?|caldav)\b`)},
	{"tasks", regexp.MustCompile(`\b(tasks?|to-?dos?|chores?|reminders?|milestones?)\b`)},
	{"notes", regexp.MustCompile(`\b(notes?|journal|boards?)\b`)},
	{"messages", regexp.MustCompile(`\b(messages?|rooms?|chats?|post|posts)\b`)},
	{"email", regexp.MustCompile(`\b(e-?mails?|inbox|mail|senders?|unsubscribe)\b`)},
	{"photos", regexp.MustCompile(`\b(photos?|albums?|pictures?|immich)\b`)},
	{"media", regexp.MustCompile(`\b(plex|movies?|shows?|music|media|tv)\b`)},
	{"memory", regexp.MustCompile(`\b(memor(y|ies)|remember|forget|recall)\b`)},
	{"docs", regexp.MustCompile(`\b(wiki|help|pages?|docs?|guides?)\b`)},
	{"jobs", regexp.MustCompile(`\b(jobs?|runs?|workspaces?|scripts?|tests?|builds?)\b`)},
	{"network", regexp.MustCompile(`\b(network|wi-?fi|hotspot|dns|firewall|vpn|ports?)\b`)},
	{"food", regexp.MustCompile(`\b(meals?|recipes?|shopping|groceries|grocery|dinner)\b`)},
	{"inventory", regexp.MustCompile(`\b(inventory|items?|locations?)\b`)},
	{"agents", regexp.MustCompile(`\b(agents?|sessions?|hermes)\b`)},
	{"updates", regexp.MustCompile(`\b(updates?|upgrades?|versions?)\b`)},
	{"backups", regexp.MustCompile(`\b(backups?|snapshots?|restore)\b`)},
}

// Kind is "does" for a tool that changes something, "reads" for one that
// only looks, "" when its name says neither.
func Kind(t Tool) string {
	switch {
	case doingTool.MatchString(t.Orig):
		return "does"
	case readTool.MatchString(t.Orig):
		return "reads"
	}
	return ""
}

// TagRules are the person's own tags: tool name glob -> tags ("containers,
// restart"), and skills: skill name -> the tool name globs it allows.
type TagRules struct {
	Tags   map[string][]string
	Skills map[string][]string
}

// Tag fills in each tool's Tags (kind first, then topics, then the person's
// tags, sorted, no repeats) and Skills. It returns the shelf for chaining.
func Tag(all []Tool, r TagRules) []Tool {
	for i := range all {
		t := &all[i]
		text := strings.ToLower(strings.ReplaceAll(t.Orig, "_", " ") + " " + firstLine(t.About, 300))
		seen := map[string]bool{}
		var tags []string
		add := func(s string) {
			s = strings.ToLower(strings.TrimSpace(s))
			if s != "" && !seen[s] {
				seen[s] = true
				tags = append(tags, s)
			}
		}
		for _, tp := range Topics {
			if tp.Re.MatchString(text) {
				add(tp.Tag)
			}
		}
		for glob, extra := range r.Tags {
			if matchTool(glob, t) {
				for _, x := range extra {
					add(x)
				}
			}
		}
		sort.Strings(tags)
		if k := Kind(*t); k != "" {
			tags = append([]string{k}, tags...)
		}
		t.Tags = tags
		t.Skills = nil
		for skill, globs := range r.Skills {
			for _, g := range globs {
				if matchTool(g, t) {
					t.Skills = append(t.Skills, skill)
					break
				}
			}
		}
		sort.Strings(t.Skills)
	}
	return all
}

// matchTool matches a glob against the tool's full name (mcp__unraid__x),
// its server__tool name, or its own name.
func matchTool(glob string, t *Tool) bool {
	glob = strings.TrimSpace(glob)
	if glob == "" {
		return false
	}
	for _, n := range []string{t.Name, t.Server + "__" + t.Orig, t.Orig} {
		if ok, _ := path.Match(glob, n); ok {
			return true
		}
	}
	return false
}

// Filter is what get_tool may narrow the shelf to: a parent app, a tag, a skill.
type Filter struct {
	App, Tag, Skill string
}

// Empty says the filter narrows nothing.
func (f Filter) Empty() bool { return f.App == "" && f.Tag == "" && f.Skill == "" }

// Narrow keeps the tools that match every part of f. Matching ignores case.
func Narrow(all []Tool, f Filter) []Tool {
	if f.Empty() {
		return all
	}
	var out []Tool
	for _, t := range all {
		if f.App != "" && !strings.EqualFold(t.Server, strings.TrimSpace(f.App)) {
			continue
		}
		if f.Tag != "" && !hasFold(t.Tags, f.Tag) {
			continue
		}
		if f.Skill != "" && !hasFold(t.Skills, f.Skill) {
			continue
		}
		out = append(out, t)
	}
	return out
}

func hasFold(xs []string, x string) bool {
	x = strings.TrimSpace(x)
	for _, y := range xs {
		if strings.EqualFold(y, x) {
			return true
		}
	}
	return false
}

// Group is one parent's tools with tag counts, for listings.
type Group struct {
	App   string
	Tools []Tool
	Tags  map[string]int
}

// Groups sorts the shelf by parent app (name order), tools by name inside.
func Groups(all []Tool) []Group {
	by := map[string]*Group{}
	var names []string
	for _, t := range all {
		g := by[t.Server]
		if g == nil {
			g = &Group{App: t.Server, Tags: map[string]int{}}
			by[t.Server] = g
			names = append(names, t.Server)
		}
		g.Tools = append(g.Tools, t)
		for _, tag := range t.Tags {
			g.Tags[tag]++
		}
	}
	sort.Strings(names)
	out := make([]Group, 0, len(names))
	for _, n := range names {
		g := by[n]
		sort.Slice(g.Tools, func(i, j int) bool { return g.Tools[i].Name < g.Tools[j].Name })
		out = append(out, *g)
	}
	return out
}

// TopTags lists a group's tags, most tools first, then by name.
func (g Group) TopTags(n int) []string {
	tags := make([]string, 0, len(g.Tags))
	for t := range g.Tags {
		tags = append(tags, t)
	}
	sort.Slice(tags, func(i, j int) bool {
		if g.Tags[tags[i]] != g.Tags[tags[j]] {
			return g.Tags[tags[i]] > g.Tags[tags[j]]
		}
		return tags[i] < tags[j]
	})
	if n > 0 && len(tags) > n {
		tags = tags[:n]
	}
	return tags
}
