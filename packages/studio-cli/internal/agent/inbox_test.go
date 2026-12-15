package agent

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/fakes"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
)

func lastUser(a *Agent) string {
	for i := len(a.Messages) - 1; i >= 0; i-- {
		if a.Messages[i].Role == "user" {
			return a.Messages[i].Text()
		}
	}
	return ""
}

func TestAgent_ABackgroundJobThatEndsWakesTheModel(t *testing.T) {
	m := fakes.NewModel(
		fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"sleep 1; echo built ok; exit 3","background":true}`}}},
		fakes.Reply{Text: "Started it."},
	)
	defer m.Close()
	cfg := testConfig(t, m.URL)
	cfg.Mode = ModeFull
	a, _ := newAgent(t, cfg, Hooks{})
	if out, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "build in the background"}); err != nil || out != "Started it." {
		t.Fatalf("out %q err %v", out, err)
	}
	select {
	case <-a.Wake:
	case <-time.After(10 * time.Second):
		t.Fatal("no wake-up when the job ended")
	}
	text, kinds := a.TakeInbox()
	if len(kinds) != 1 || kinds[0] != "job" || !strings.Contains(text, "job1 ended on its own: exit 3") || !strings.Contains(text, "built ok") {
		t.Fatalf("news %q kinds %v", text, kinds)
	}
	// Told once.
	if a.Env.JobNews("job1") != "" {
		t.Error("the same job was reported twice")
	}
}

func TestAgent_NoWakeForAJobTheModelWatchedOrStopped(t *testing.T) {
	m := fakes.NewModel(
		fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"sleep 0.6; echo done","background":true}`}}},
		fakes.Reply{Calls: []fakes.Call{{Name: "bash_job", Args: `{"id":"job1","action":"wait","seconds":20}`}}},
		fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"sleep 60","background":true}`}}},
		fakes.Reply{Calls: []fakes.Call{{Name: "bash_job", Args: `{"id":"job2","action":"kill"}`}}},
		fakes.Reply{Text: "All done."},
	)
	defer m.Close()
	cfg := testConfig(t, m.URL)
	cfg.Mode = ModeFull
	a, _ := newAgent(t, cfg, Hooks{})
	if out, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "go"}); err != nil || out != "All done." {
		t.Fatalf("out %q err %v", out, err)
	}
	time.Sleep(300 * time.Millisecond)
	if text, _ := a.TakeInbox(); text != "" {
		t.Fatalf("the model was told again about jobs it had seen end: %q", text)
	}
	if n := len(m.Seen()); n != 5 {
		t.Fatalf("%d model calls, want 5: a stale wake-up cost a turn", n)
	}
}

func TestAgent_WhatThePersonTypesReachesTheModelAtItsNextStep(t *testing.T) {
	var a *Agent
	m := fakes.NewModel()
	defer m.Close()
	step := 0
	m.Pick = func(req map[string]any) *fakes.Reply {
		step++
		switch step {
		case 1:
			a.AddNote("use port 8175, not 8170") // typed while the first tool call runs
			return &fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"echo checking"}`}}}
		case 2:
			a.AddNote("and say hi") // typed while the answer is written
			return &fakes.Reply{Text: "Using 8175."}
		}
		return &fakes.Reply{Text: "Hi. Using 8175."}
	}
	cfg := testConfig(t, m.URL)
	cfg.Mode = ModeFull
	a, _ = newAgent(t, cfg, Hooks{})
	out, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "check the port"})
	if err != nil || out != "Hi. Using 8175." {
		t.Fatalf("out %q err %v", out, err)
	}
	var users []string
	for i, msg := range a.Messages {
		if msg.Role == "user" {
			users = append(users, msg.Text())
			if i > 0 && a.Messages[i-1].Role == "user" {
				t.Error("two user messages in a row")
			}
		}
	}
	if len(users) != 3 || !strings.Contains(users[1], "use port 8175") || !strings.Contains(users[1], "from them") || !strings.Contains(users[2], "and say hi") {
		t.Fatalf("user messages: %q", users)
	}
	if lastUser(a) != users[2] || a.HasInbox() {
		t.Error("the inbox was not emptied")
	}
}
