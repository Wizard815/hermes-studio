package tools

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func TestTools_BashKeysReachTheCommandButNotTheModel(t *testing.T) {
	env := NewEnv(t.TempDir(), t.TempDir(), 30)
	const secret = "hunter2-super-secret-token"
	var asked []string
	env.Keys = func(ctx context.Context, names []string, command string) (map[string]string, error) {
		asked = append(asked, names...)
		return map[string]string{"HA_TOKEN": secret}, nil
	}
	bash := Bash(env)
	if !strings.Contains(bash.Def.Description, "keys") {
		t.Fatal("bash says how to use keys when there is a vault")
	}
	res := bash.Run(context.Background(), json.RawMessage(`{"command":"echo got=$HA_TOKEN; printf %s \"$HA_TOKEN\" | base64; [ \"$HA_TOKEN\" = hunter2-super-secret-token ] && echo same","keys":["HA_TOKEN"]}`))
	if strings.Contains(res.Text, secret) || strings.Contains(res.Text, "aHVudGVyMi1zdXBlci1zZWNyZXQtdG9rZW4") {
		t.Fatalf("the value reached the model: %q", res.Text)
	}
	if !strings.Contains(res.Text, "got=[key HA_TOKEN]") || !strings.Contains(res.Text, "same") || len(asked) != 1 {
		t.Fatalf("result %q, asked %v", res.Text, asked)
	}
	// A later command without keys still has the handed value masked.
	res = bash.Run(context.Background(), json.RawMessage(`{"command":"echo hunter2-super-secret-token; echo ${HA_TOKEN:-unset}"}`))
	if strings.Contains(res.Text, secret) || !strings.Contains(res.Text, "unset") {
		t.Fatalf("second command: %q", res.Text)
	}
}

func TestTools_BashKeysWithoutVaultRefused(t *testing.T) {
	env := NewEnv(t.TempDir(), t.TempDir(), 30)
	res := Bash(env).Run(context.Background(), json.RawMessage(`{"command":"true","keys":["HA_TOKEN"]}`))
	if !res.IsError || !strings.Contains(res.Text, "no key vault") {
		t.Fatalf("%+v", res)
	}
}
