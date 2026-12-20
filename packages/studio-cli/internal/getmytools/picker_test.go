package getmytools

import (
	"context"
	"errors"
	"testing"
)

var box = []Tool{
	{Name: "mcp__ha__light_off", Server: "ha", Orig: "light_off", About: "Turn a light off.", Args: []string{"entity"}},
	{Name: "mcp__ha__light_on", Server: "ha", Orig: "light_on", About: "Turn a light on.", Args: []string{"entity"}},
	{Name: "mcp__argos__gpu_temps", Server: "argos", Orig: "gpu_temps", About: "GPU temperatures on every PC."},
}

func TestPicker_ModelPickIsCheckedAgainstTheBox(t *testing.T) {
	p := &Picker{Max: 2, Ask: func(ctx context.Context, sys, user string) (string, error) {
		return "<think>hmm</think>```json\n{\"tools\": [\"gpu_temps\", \"rm_everything\", \"mcp__ha__light_on\", \"mcp__ha__light_off\"]}\n```", nil
	}}
	got := p.Choose(context.Background(), "how hot are the cards", box, nil, 0)
	if got.By != "model" || len(got.Tools) != 2 || got.Tools[0] != "mcp__argos__gpu_temps" || got.Tools[1] != "mcp__ha__light_on" {
		t.Fatalf("got %+v", got)
	}
}

func TestPicker_FallsBackToWordsAndLearns(t *testing.T) {
	mem := OpenMemory(t.TempDir())
	p := &Picker{Mem: mem, Ask: func(ctx context.Context, sys, user string) (string, error) { return "", errors.New("down") }}
	got := p.Choose(context.Background(), "turn the light off", box, nil, 1)
	if got.By != "words" || len(got.Tools) != 1 || got.Tools[0] != "mcp__ha__light_off" {
		t.Fatalf("got %+v", got)
	}
	mem.Learn("make the room dark", "mcp__ha__light_off", true)
	got = p.Choose(context.Background(), "make the room dark", box, nil, 1)
	if got.By != "memory" || got.Tools[0] != "mcp__ha__light_off" {
		t.Fatalf("after learning: %+v", got)
	}
	if again := OpenMemory(mem.path[:len(mem.path)-len("/memory.json")]); len(again.Top(3)) != 1 {
		t.Fatal("memory wasn't saved")
	}
	if err := mem.Forget(); err != nil || len(mem.Top(3)) != 0 {
		t.Fatal("forget")
	}
}

func TestPicker_NothingFits(t *testing.T) {
	p := &Picker{Ask: func(ctx context.Context, sys, user string) (string, error) {
		return `{"tools": [], "note": "no shopping tools"}`, nil
	}}
	got := p.Choose(context.Background(), "order pizza", box, nil, 0)
	if len(got.Tools) != 0 || got.Note != "no shopping tools" {
		t.Fatalf("got %+v", got)
	}
}
