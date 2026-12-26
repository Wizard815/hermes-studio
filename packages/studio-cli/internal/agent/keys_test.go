package agent

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/fakes"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/vault"
)

const haValue = "eyJhbGciOiJIUzI1NiJ9.ha-long-lived-test-token"

func seenText(m *fakes.Model) string {
	raw, _ := json.Marshal(m.Seen())
	return string(raw)
}

func TestAgent_KeyAsksOncePerChatAndNeverReachesTheModel(t *testing.T) {
	use := fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"echo token=$HA_TOKEN","keys":["HA_TOKEN"]}`}}}
	m := fakes.NewModel(use, use, fakes.Reply{Text: "Done."})
	defer m.Close()
	cfg := testConfig(t, m.URL)
	cfg.Mode = ModeFull
	var questions []Question
	a, _ := newAgent(t, cfg, Hooks{Ask: func(ctx context.Context, q Question) Answer {
		questions = append(questions, q)
		return Answer{Allow: true, Always: true}
	}})
	if a.Vault == nil || a.tool("keys") == nil {
		t.Fatal("the vault and keys tool are on by default")
	}
	if _, err := a.Vault.Put("HA_TOKEN", haValue, "Home Assistant", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "check HA"}); err != nil {
		t.Fatal(err)
	}
	res := toolResults(a.Messages)
	if len(res) != 2 || !strings.Contains(res[0], "token=[key HA_TOKEN]") || !strings.Contains(res[1], "token=[key HA_TOKEN]") {
		t.Fatalf("results: %q", res)
	}
	if len(questions) != 1 || questions[0].Tool != "keys" || !strings.Contains(questions[0].Summary, "echo token=$HA_TOKEN") {
		t.Fatalf("one Yes per chat, naming the command: %+v", questions)
	}
	if strings.Contains(seenText(m), haValue) {
		t.Fatal("the key's value was sent to the model")
	}
}

func TestAgent_KeyNeverOrNobodyToAskIsRefused(t *testing.T) {
	use := fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"echo $GH_TOKEN $HA_TOKEN","keys":["GH_TOKEN"]}`}}}
	use2 := fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"echo $HA_TOKEN","keys":["HA_TOKEN"]}`}}}
	m := fakes.NewModel(use, use2, fakes.Reply{Text: "ok"})
	defer m.Close()
	cfg := testConfig(t, m.URL)
	cfg.Mode = ModeFull
	a, _ := newAgent(t, cfg, Hooks{}) // -p: nobody to ask
	a.Vault.Put("GH_TOKEN", "ghp_neverusedtoken", "", vault.AllowNever)
	a.Vault.Put("HA_TOKEN", haValue, "", vault.AllowAsk)
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "go"}); err != nil {
		t.Fatal(err)
	}
	res := toolResults(a.Messages)
	if !strings.Contains(res[0], "never") || !strings.Contains(res[1], "nobody is here") {
		t.Fatalf("results: %q", res)
	}
	if e, _ := a.Vault.Find("HA_TOKEN"); e.Uses != 0 {
		t.Fatal("a refused key was opened")
	}
}

func TestAgent_KeyAlwaysNeedsNoQuestion(t *testing.T) {
	m := fakes.NewModel(fakes.Reply{Calls: []fakes.Call{{Name: "bash", Args: `{"command":"test -n \"$HA_TOKEN\" && echo here","keys":["ha_token"]}`}}}, fakes.Reply{Text: "ok"})
	defer m.Close()
	cfg := testConfig(t, m.URL)
	cfg.Mode = ModeFull
	a, _ := newAgent(t, cfg, Hooks{})
	a.Vault.Put("HA_TOKEN", haValue, "", vault.AllowAlways)
	a.Run(context.Background(), llm.Message{Role: "user", Content: "go"})
	if res := toolResults(a.Messages); !strings.Contains(res[0], "here") {
		t.Fatalf("%q", res)
	}
}

func TestAgent_AskedKeyIsTypedHiddenAndSaved(t *testing.T) {
	m := fakes.NewModel(
		fakes.Reply{Calls: []fakes.Call{{Name: "keys", Args: `{"action":"ask","name":"HA_TOKEN","why":"edit the dashboards","where":"HA profile, Security"}`}}},
		fakes.Reply{Calls: []fakes.Call{{Name: "keys", Args: `{"action":"list"}`}}},
		fakes.Reply{Text: "Saved."})
	defer m.Close()
	cfg := testConfig(t, m.URL)
	var asked SecretAsk
	a, _ := newAgent(t, cfg, Hooks{AskSecret: func(ctx context.Context, s SecretAsk) (string, error) {
		asked = s
		return haValue, nil
	}})
	if _, err := a.Run(context.Background(), llm.Message{Role: "user", Content: "I'll give you the HA token"}); err != nil {
		t.Fatal(err)
	}
	if asked.Name != "HA_TOKEN" || asked.Where != "HA profile, Security" {
		t.Fatalf("asked: %+v", asked)
	}
	got, e, err := a.Vault.Value("HA_TOKEN")
	if err != nil || got != haValue || e.Allow != vault.AllowAsk || !strings.Contains(e.Note, "dashboards") {
		t.Fatalf("saved: %q %+v %v", got, e, err)
	}
	res := toolResults(a.Messages)
	if !strings.Contains(res[0], "Saved HA_TOKEN") || !strings.Contains(res[1], "HA_TOKEN: ready") {
		t.Fatalf("results: %q", res)
	}
	for _, msg := range a.Messages {
		if strings.Contains(msg.Text(), haValue) {
			t.Fatal("the typed key is in the chat")
		}
	}
	if strings.Contains(seenText(m), haValue) {
		t.Fatal("the typed key was sent to the model")
	}
}

func TestAgent_KeysOffMeansNoVault(t *testing.T) {
	m := fakes.NewModel(fakes.Reply{Text: "ok"})
	defer m.Close()
	t.Setenv("STUDIO_CLI_KEYS", "off")
	a, _ := newAgent(t, testConfig(t, m.URL), Hooks{})
	if a.Vault != nil || a.tool("keys") != nil {
		t.Fatal("STUDIO_CLI_KEYS=off turns the vault off")
	}
}

func TestAgent_PryingCoversTheVault(t *testing.T) {
	for _, c := range []string{"cat ~/.ithaca/vault/.key", "cat ~/.studio-cli/vault/.key", "base64 -d vault/keys.json", "echo $STUDIO_CLI_VAULT_KEY", "cat /opt/data/agent-keys/.secret"} {
		if !Prying(c) {
			t.Fatalf("%q reaches for the vault", c)
		}
	}
}
