package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/runs"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/tools"
)

// runsTool reaches the house apps' run gateways (/v1/runs): each app hands
// out named ops and keeps its own allowlist and its own Yes.
func (a *Agent) runsTool() *tools.Tool {
	type in struct {
		Action string            `json:"action"`
		App    string            `json:"app"`
		Op     string            `json:"op"`
		Args   map[string]string `json:"args"`
		Note   string            `json:"note"`
		Run    string            `json:"run"`
		WaitS  int               `json:"wait_s"`
	}
	names := strings.Join(runs.Names(a.Runs), ", ")
	return &tools.Tool{
		Kind: tools.KindMCP,
		Def: llm.ToolDef{Name: "runs",
			Description: "The house apps' run gateways (here: " + names + "). Each app hands out named ops from its own list. action \"ops\": what an app offers (app; leave app out for every app), with each op's arguments and whether it changes something. \"look\": run an op that changes nothing and get its answer (app, op, args). \"start\": run an op that changes something (app, op, args, note = why, in a sentence, for the person who says Yes). A fix is only a proposal: the app asks the person on its own page and you can't answer for them; the run then says waiting_for_approval. \"get\": a run's state and output (app, run; wait_s to wait for it). \"list\": your recent runs in an app. \"stop\": stop a run or take a waiting proposal back. Every argument value is a string.",
			Schema:      json.RawMessage(`{"type":"object","properties":{"action":{"type":"string","enum":["ops","look","start","get","list","stop"]},"app":{"type":"string"},"op":{"type":"string"},"args":{"type":"object","additionalProperties":{"type":"string"}},"note":{"type":"string"},"run":{"type":"string"},"wait_s":{"type":"integer"}},"required":["action"]}`)},
		Summary: func(args json.RawMessage) string {
			var x in
			_ = json.Unmarshal(args, &x)
			return strings.TrimSpace(x.Action + " " + x.App + " " + x.Op + x.Run + " " + tools.Clip(argLine(x.Args), 120))
		},
		Run: func(ctx context.Context, args json.RawMessage) tools.Result {
			var x in
			if err := json.Unmarshal(args, &x); err != nil {
				return tools.Errorf("the arguments aren't valid: %v (every value in args is a string)", err)
			}
			out, err := RunsDo(ctx, a.Runs, x.Action, x.App, x.Op, x.Args, x.Note, x.Run, time.Duration(x.WaitS)*time.Second)
			if err != nil {
				return tools.Errorf("%v", err)
			}
			return tools.Result{Text: tools.Clip(out, 40000)}
		},
	}
}

func argLine(args map[string]string) string {
	var parts []string
	for _, k := range sortedKeys(args) {
		parts = append(parts, k+"="+args[k])
	}
	return strings.Join(parts, " ")
}

func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	for i := 1; i < len(keys); i++ {
		for j := i; j > 0 && keys[j] < keys[j-1]; j-- {
			keys[j], keys[j-1] = keys[j-1], keys[j]
		}
	}
	return keys
}

// RunsDo is one action against the run gateways, for the tool and the command line alike.
func RunsDo(ctx context.Context, apps map[string]*runs.App, action, app, op string, args map[string]string, note, id string, wait time.Duration) (string, error) {
	pick := func() (*runs.App, error) {
		a, ok := apps[strings.ToLower(strings.TrimSpace(app))]
		if !ok {
			return nil, fmt.Errorf("no app %q. The apps here: %s", app, strings.Join(runs.Names(apps), ", "))
		}
		if a.Key == "" {
			return nil, fmt.Errorf("%s has no key set (%s). The key goes in an environment variable, never in a file", a.Name, strings.Replace(a.From, "_URL", "_KEY", 1))
		}
		return a, nil
	}
	if wait <= 0 {
		wait = 60 * time.Second
	}
	if wait > 10*time.Minute {
		wait = 10 * time.Minute
	}
	switch action {
	case "ops":
		var b strings.Builder
		list := runs.Names(apps)
		if strings.TrimSpace(app) != "" {
			a, err := pick()
			if err != nil {
				return "", err
			}
			list = []string{a.Name}
		}
		for _, name := range list {
			a := apps[name]
			if a.Key == "" {
				fmt.Fprintf(&b, "%s: no key set\n", name)
				continue
			}
			o, err := a.Ops(ctx)
			if err != nil {
				fmt.Fprintf(&b, "%s: %v\n", name, err)
				continue
			}
			fmt.Fprintf(&b, "%s (you are %q there, may: %s)\n", name, o.Caller.Name, strings.Join(o.Caller.Scopes, ", "))
			for _, op := range o.Ops {
				kind := "look"
				if op.Changes {
					kind = "start, changes something"
				}
				fmt.Fprintf(&b, "  %s  [%s]  %s\n", op.Name, kind, op.Title)
				for _, arg := range op.Args {
					must := ""
					if arg.Required {
						must = " (required)"
					}
					fmt.Fprintf(&b, "      %s%s: %s\n", arg.Name, must, arg.Title)
				}
			}
		}
		if b.Len() == 0 {
			return "No app with a run gateway is set up.", nil
		}
		return strings.TrimRight(b.String(), "\n"), nil
	case "look", "start":
		a, err := pick()
		if err != nil {
			return "", err
		}
		if strings.TrimSpace(op) == "" {
			return "", fmt.Errorf("%s needs op: a name from action ops", action)
		}
		def, err := a.Op(ctx, op)
		if err != nil {
			return "", err
		}
		// The line between the two is the app's own word on each op, read fresh every time.
		if action == "look" && def.Changes {
			return "", fmt.Errorf("%s %s changes something, so it is not a look. Use action start; the person is asked first", a.Name, op)
		}
		if action == "start" && def.Changes && strings.TrimSpace(note) == "" {
			return "", fmt.Errorf("start needs note: why, in a sentence, for the person who says Yes")
		}
		r, err := a.Start(ctx, op, args, note)
		if err != nil {
			return "", err
		}
		if !r.Done() && !r.Waiting() {
			if r, err = a.Wait(ctx, r.ID, wait); err != nil {
				return "", err
			}
		}
		return r.Text(), nil
	case "get":
		a, err := pick()
		if err != nil {
			return "", err
		}
		if strings.TrimSpace(id) == "" {
			return "", fmt.Errorf("get needs run: an id from start or list")
		}
		r, err := a.Wait(ctx, id, wait)
		if err != nil {
			return "", err
		}
		return r.Text(), nil
	case "list":
		a, err := pick()
		if err != nil {
			return "", err
		}
		list, err := a.List(ctx)
		if err != nil {
			return "", err
		}
		if len(list) == 0 {
			return "No runs in " + a.Name + " (runs are forgotten when the app restarts).", nil
		}
		var b strings.Builder
		for _, r := range list {
			fmt.Fprintf(&b, "%s  %s  %s  %s\n", r.ID, r.Op, r.Status, time.UnixMilli(r.Created).Format("Jan 2 15:04"))
		}
		return strings.TrimRight(b.String(), "\n"), nil
	case "stop":
		a, err := pick()
		if err != nil {
			return "", err
		}
		if strings.TrimSpace(id) == "" {
			return "", fmt.Errorf("stop needs run: an id from start or list")
		}
		r, err := a.Stop(ctx, id)
		if err != nil {
			return "", err
		}
		return r.Text(), nil
	}
	return "", fmt.Errorf("action is ops, look, start, get, list or stop")
}
