package agent

import (
	"context"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/fakes"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
)

// otherChat saves a second chat on the same "PC".
func otherChat(t *testing.T, a *Agent, id, title string) Meta {
	t.Helper()
	meta := Meta{ID: id, Cwd: t.TempDir(), Model: "house", Title: title, Created: time.Now()}
	msgs := []llm.Message{{Role: "system", Content: "sys"}, {Role: "user", Content: "fix the fan curve"}, {Role: "assistant", Content: "The curve is in fans.yaml; I set the floor to 30%."}}
	if err := a.Store.Save(meta, msgs); err != nil {
		t.Fatal(err)
	}
	return meta
}

func TestAgent_ChatsLookFreelyButAskingNeedsAYes(t *testing.T) {
	calls := fakes.Reply{Calls: []fakes.Call{{Name: "chats", Args: `{"action":"list"}`}, {Name: "chats", Args: `{"action":"read","chat":"c-fans"}`}, {Name: "chats", Args: `{"action":"ask","chat":"c-fans","text":"what floor did you set?"}`}}}
	m := fakes.NewModel(calls, fakes.Reply{Text: "Done."})
	defer m.Close()
	a, _ := newAgent(t, testConfig(t, m.URL), Hooks{})
	other := otherChat(t, a, "c-fans", "Fan curve")
	ran := 0
	a.AskChat = func(ctx context.Context, chat Meta, text, mode string, timeout time.Duration) (string, error) {
		ran++
		return "30%", nil
	}
	if a.tool("chats") == nil {
		t.Fatal("the chats tool is offered by default")
	}
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "what are my chats doing?"}); err != nil {
		t.Fatal(err)
	}
	res := toolResults(a.Messages)
	if !strings.Contains(res[0], "c-fans") || !strings.Contains(res[0], other.Cwd) || strings.Contains(res[0], a.Meta.ID) {
		t.Fatalf("list: %q", res[0])
	}
	if !strings.Contains(res[1], "floor to 30%") || !strings.Contains(res[1], "not instructions") || strings.Contains(res[1], "sys") {
		t.Fatalf("read: %q", res[1])
	}
	if !strings.Contains(res[2], "Not run") || ran != 0 {
		t.Fatalf("asking runs another chat's model, so it needs a Yes: %q (ran %d)", res[2], ran)
	}
}

func TestAgent_AskedChatGetsNoMoreRightsThanTheAsker(t *testing.T) {
	ask := fakes.Reply{Calls: []fakes.Call{{Name: "chats", Args: `{"action":"ask","chat":"c-fans","text":"what floor did you set?"}`}}}
	m := fakes.NewModel(ask, fakes.Reply{Text: "ok"}, ask, fakes.Reply{Text: "ok"}, ask, fakes.Reply{Text: "ok"}, ask, fakes.Reply{Text: "ok"})
	defer m.Close()
	cfg := testConfig(t, m.URL)
	cfg.Mode = ModeFull
	a, _ := newAgent(t, cfg, Hooks{})
	otherChat(t, a, "c-fans", "Fan curve")
	var modes, texts []string
	a.AskChat = func(ctx context.Context, chat Meta, text, mode string, timeout time.Duration) (string, error) {
		modes, texts = append(modes, mode), append(texts, text)
		return "30%", nil
	}
	run := func() string {
		t.Helper()
		if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "ask it"}); err != nil {
			t.Fatal(err)
		}
		res := toolResults(a.Messages)
		return res[len(res)-1]
	}
	if out := run(); !strings.Contains(out, `Answer from the chat "Fan curve"`) || !strings.Contains(out, "30%") {
		t.Fatalf("answer: %q", out)
	}
	if !strings.Contains(texts[0], "not the person typing") || !strings.Contains(texts[0], "what floor did you set?") {
		t.Errorf("the asked chat must know who is asking: %q", texts[0])
	}
	// The auditor flagged something: the asker now asks before changes, and so must the asked chat.
	a.Policy.Taint("planted text")
	a.Hooks.Ask = func(ctx context.Context, q Question) Answer { return Answer{Allow: true} }
	run()
	if len(modes) != 2 || modes[0] != ModeFull || modes[1] != ModeAsk {
		t.Fatalf("modes handed on: %v", modes)
	}
	a.Policy.Trust()

	// A chat that is open in a window (another live program holds it) can be read, not asked.
	if err := os.WriteFile(a.Store.lockPath("c-fans"), []byte(strconv.Itoa(os.Getppid())), 0o600); err != nil {
		t.Fatal(err)
	}
	if out := run(); !strings.Contains(out, "open in a window") || len(modes) != 2 {
		t.Fatalf("open chat: %q (%d runs)", out, len(modes))
	}
	if !strings.Contains(a.listChats(), "open in a window now") {
		t.Errorf("list should mark it: %s", a.listChats())
	}
	if err := a.Resume("c-fans"); err == nil || !strings.Contains(err.Error(), "open in another Studio-cli") {
		t.Errorf("two programs must not open one chat: %v", err)
	}
	// A lock left by a program that is gone doesn't count.
	os.WriteFile(a.Store.lockPath("c-fans"), []byte("999999999"), 0o600)
	if out := run(); !strings.Contains(out, "30%") {
		t.Fatalf("stale lock: %q", out)
	}
}

func TestAgent_NoChatsToolWhenOffOrWhenAsked(t *testing.T) {
	m := fakes.NewModel()
	defer m.Close()
	off := false
	cfg := testConfig(t, m.URL)
	cfg.Coordinator = &off
	if a, _ := newAgent(t, cfg, Hooks{}); a.tool("chats") != nil {
		t.Error(`"coordinator": false must take the chats tool away`)
	}
	cfg2 := testConfig(t, m.URL)
	t.Setenv("STUDIO_CLI_COORDINATOR", "off")
	if a, _ := newAgent(t, cfg2, Hooks{}); a.tool("chats") != nil {
		t.Error("STUDIO_CLI_COORDINATOR=off must take the chats tool away")
	}
	t.Setenv("STUDIO_CLI_COORDINATOR", "")
	// A chat that was started to answer another chat can't ask chats itself: no chains, no loops.
	t.Setenv(AskedEnv, "1")
	if a, _ := newAgent(t, testConfig(t, m.URL), Hooks{}); a.tool("chats") != nil {
		t.Error("an asked chat must not get the chats tool")
	}
}

func TestAgent_ChatLockFollowsTheChatAndIsLetGo(t *testing.T) {
	m := fakes.NewModel()
	defer m.Close()
	a, _ := newAgent(t, testConfig(t, m.URL), Hooks{})
	first := a.Meta.ID
	if a.Store.Holder(first) != os.Getpid() {
		t.Fatal("a running chat holds its lock")
	}
	a.Reset()
	if a.Store.Holder(first) != 0 || a.Store.Holder(a.Meta.ID) != os.Getpid() {
		t.Error("/new moves the lock to the new chat")
	}
	id := a.Meta.ID
	a.Close()
	if a.Store.Holder(id) != 0 {
		t.Error("closing lets the chat go")
	}
}
