package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/tools"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/vault"
)

// Agent keys (docs/agent-keys.md). The model can list keys by name and ask
// the person for a new one; the person types it into a hidden prompt, so it
// never enters the chat. A command that names keys gets them as environment
// variables, after the person's Yes when the key says ask, and what the
// command prints is masked before the model reads it.

// SecretAsk is a request for the person to type a key.
type SecretAsk struct {
	Name  string // the variable it becomes, e.g. HA_TOKEN
	Why   string // what the agent wants it for
	Where string // where the person finds or makes it
}

// openVault opens this home's vault for the agent's tools (nil when keys are off).
func (a *Agent) openVault() {
	if a.sub || !a.Cfg.KeysOn() {
		return
	}
	v, err := vault.Open(a.Cfg.Home)
	if err != nil {
		a.note("The key vault is off: %v", err)
		return
	}
	a.Vault = v
	a.Env.Keys = a.useKeys
}

// keyRule is what "always this chat" remembers for a set of keys.
func keyRule(names []string) string { return "keys " + strings.Join(names, ",") }

// useKeys opens keys for one command. A key that says ask needs the
// person's Yes, once per chat; nobody to ask means no.
func (a *Agent) useKeys(ctx context.Context, names []string, command string) (map[string]string, error) {
	var clean []string
	seen := map[string]bool{}
	for _, n := range names {
		name, err := vault.CleanName(n)
		if err != nil {
			return nil, fmt.Errorf("%q: %v", n, err)
		}
		if !seen[name] {
			seen[name] = true
			clean = append(clean, name)
		}
	}
	if len(clean) > 8 {
		return nil, fmt.Errorf("at most 8 keys for one command")
	}
	sort.Strings(clean)
	type found struct {
		value, allow, from string
	}
	got := map[string]found{}
	var studioKeys map[string]string // name -> allow, asked once
	for _, name := range clean {
		if e, ok := a.Vault.Find(name); ok {
			if e.Allow == vault.AllowNever {
				return nil, fmt.Errorf("the person set %s to never: no agent may use it", name)
			}
			got[name] = found{allow: e.Allow, from: "this machine"}
			continue
		}
		if a.Studio != nil {
			if studioKeys == nil {
				studioKeys = map[string]string{}
				if list, err := a.Studio.Keys(ctx); err == nil {
					for _, k := range list {
						studioKeys[k.Name] = k.Allow
					}
				}
			}
			if allow, ok := studioKeys[name]; ok {
				if allow == vault.AllowNever {
					return nil, fmt.Errorf("the person set %s to never in Studio: no agent may use it", name)
				}
				got[name] = found{allow: allow, from: "Studio"}
				continue
			}
		}
		return nil, fmt.Errorf("there is no key %s. Ask the person for it with the keys tool (action ask); never ask them to paste it into the chat", name)
	}
	var need []string
	for _, name := range clean {
		if got[name].allow != vault.AllowAlways && !a.keyOK[name] {
			need = append(need, name)
		}
	}
	if len(need) > 0 {
		if a.Hooks.Ask == nil {
			return nil, fmt.Errorf("using %s needs the person's Yes and nobody is here to give it. They can set it to always with `studio-cli key allow %s always`", strings.Join(need, ", "), need[0])
		}
		var from []string
		for _, n := range need {
			from = append(from, n+" (from "+got[n].from+")")
		}
		ans := a.Hooks.Ask(ctx, Question{Tool: "keys", Kind: tools.KindExec,
			Summary: "Give " + strings.Join(from, ", ") + " to this command:\n" + command,
			Reason:  "the command gets the key itself and can send it anywhere it reaches",
			Rule:    keyRule(need)})
		if !ans.Allow {
			why := "the person said no to the keys"
			if ans.Feedback != "" {
				why += ` and added: "` + ans.Feedback + `"`
			}
			return nil, fmt.Errorf("%s", why)
		}
		if ans.Always {
			for _, n := range need {
				a.keyOK[n] = true
			}
		}
	}
	out := map[string]string{}
	for _, name := range clean {
		f := got[name]
		if f.from == "Studio" {
			v, allow, err := a.Studio.KeyValue(ctx, name)
			if err != nil {
				return nil, fmt.Errorf("Studio didn't hand over %s: %v", name, err)
			}
			if allow == vault.AllowNever {
				return nil, fmt.Errorf("the person set %s to never in Studio", name)
			}
			f.value = v
		} else {
			v, _, err := a.Vault.Value(name)
			if err != nil {
				return nil, err
			}
			f.value = v
		}
		out[name] = f.value
	}
	return out, nil
}

// keysTool lists keys and asks the person for new ones. It never shows a value.
func (a *Agent) keysTool() *tools.Tool {
	type in struct {
		Action string `json:"action"`
		Name   string `json:"name"`
		Why    string `json:"why"`
		Where  string `json:"where"`
	}
	return &tools.Tool{
		Kind: tools.KindSelf,
		Def: llm.ToolDef{Name: "keys",
			Description: "The person's saved keys (API tokens, passwords) for commands. You never see a value. action \"list\": the keys by name, with notes and whether you must ask first. " +
				"\"ask\": when a task needs a key that isn't saved, ask the person for it (name: the variable it becomes, like HA_TOKEN; why: what for; where: where they find or make it). They type it into a hidden prompt, so it never enters this chat; never ask them to paste a key into the chat instead. " +
				"To use a key, name it in bash's keys and read it as $NAME (curl -H \"Authorization: Bearer $HA_TOKEN\" …). Never print it, echo it or write it into a file.",
			Schema: json.RawMessage(`{"type":"object","properties":{"action":{"type":"string","enum":["list","ask"]},"name":{"type":"string","description":"For ask: the key's name, capital letters, digits and _, like HA_TOKEN."},"why":{"type":"string","description":"For ask: what you need it for, in a few words."},"where":{"type":"string","description":"For ask: where the person gets it, e.g. Home Assistant → Profile → Security → Long-lived access tokens."}},"required":["action"]}`)},
		Summary: func(args json.RawMessage) string {
			var x in
			_ = json.Unmarshal(args, &x)
			return strings.TrimSpace(x.Action + " " + x.Name)
		},
		Run: func(ctx context.Context, args json.RawMessage) tools.Result {
			var x in
			if err := json.Unmarshal(args, &x); err != nil {
				return tools.Errorf("the arguments aren't valid: %v", err)
			}
			switch x.Action {
			case "list":
				return a.listKeys(ctx)
			case "ask":
				return a.askKey(ctx, x.Name, x.Why, x.Where)
			}
			return tools.Errorf("action is list or ask")
		},
	}
}

func (a *Agent) listKeys(ctx context.Context) tools.Result {
	list, err := a.Vault.List()
	if err != nil {
		return tools.Errorf("the vault won't open: %v", err)
	}
	var b strings.Builder
	have := map[string]bool{}
	line := func(name, note, allow, from string) {
		switch {
		case allow == vault.AllowNever:
			allow = "never (you can't use it)"
		case allow == vault.AllowAlways || a.keyOK[name]:
			allow = "ready"
		default:
			allow = "the person says Yes first"
		}
		fmt.Fprintf(&b, "- %s: %s", name, allow)
		if note != "" {
			fmt.Fprintf(&b, " — %s", note)
		}
		if from != "" {
			fmt.Fprintf(&b, " (%s)", from)
		}
		b.WriteString("\n")
	}
	for _, e := range list {
		have[e.Name] = true
		line(e.Name, e.Note, e.Allow, "")
	}
	if a.Studio != nil {
		if keys, err := a.Studio.Keys(ctx); err == nil {
			for _, k := range keys {
				if !have[k.Name] {
					line(k.Name, k.Note, k.Allow, "Studio")
				}
			}
		} else {
			fmt.Fprintf(&b, "(Studio's keys aren't reachable: %v)\n", err)
		}
	}
	if b.Len() == 0 {
		return tools.Result{Text: "No keys are saved. Ask the person for one with action ask when a task needs it."}
	}
	return tools.Result{Text: strings.TrimSpace(b.String()) + "\nUse one with bash's keys, e.g. {\"command\":\"curl -s -H \\\"Authorization: Bearer $HA_TOKEN\\\" …\",\"keys\":[\"HA_TOKEN\"]}."}
}

func (a *Agent) askKey(ctx context.Context, rawName, why, where string) tools.Result {
	name, err := vault.CleanName(rawName)
	if err != nil {
		return tools.Errorf("%v", err)
	}
	if _, ok := a.Vault.Find(name); ok {
		return tools.Result{Text: name + " is already saved. Use it with bash's keys; if it stopped working, ask the person to replace it with `studio-cli key add " + name + "`."}
	}
	why, where = tools.Clip(strings.TrimSpace(why), 300), tools.Clip(strings.TrimSpace(where), 300)
	if a.Hooks.AskSecret == nil {
		if a.Studio != nil {
			msg, err := a.Studio.AskKey(ctx, name, why, where)
			if err != nil {
				return tools.Errorf("Studio didn't take the request: %v", err)
			}
			return tools.Result{Text: msg + " Carry on with other work, or stop and tell the person what you are waiting for."}
		}
		return tools.Errorf("nobody is here to type it. Tell the person to run `studio-cli key add %s` in a terminal, then try again", name)
	}
	value, err := a.Hooks.AskSecret(ctx, SecretAsk{Name: name, Why: why, Where: where})
	if err != nil || strings.TrimSpace(value) == "" {
		return tools.Result{Text: "The person did not give " + name + ". Don't ask again this turn; tell them what you needed it for.", IsError: true}
	}
	note := why
	if where != "" {
		note = strings.TrimSpace(note + " · " + where)
	}
	if _, err := a.Vault.Put(name, value, note, vault.AllowAsk); err != nil {
		return tools.Errorf("it wasn't saved: %v", err)
	}
	// They typed it for this chat's task: this chat may use it without asking again.
	a.keyOK[name] = true
	return tools.Result{Text: "Saved " + name + " in the vault (you can't see it). Use it with bash's keys: [\"" + name + "\"], read as $" + name + "."}
}
