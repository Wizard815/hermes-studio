package main

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

func TestMain_LongPipedInputGoesToAFile(t *testing.T) {
	short := "one\ntwo"
	if got := pipedBlock(short, true); got != "[Piped in]\n"+short {
		t.Fatalf("short input changed: %q", got)
	}
	var b strings.Builder
	for i := 0; i < 300; i++ {
		b.WriteString("line ")
		b.WriteString(strings.Repeat("x", i%7))
		b.WriteString("\n")
	}
	long := strings.TrimSpace(b.String())
	if got := pipedBlock(long, false); got != "[Piped in]\n"+long {
		t.Fatal("in a clean room the text must stay in the prompt")
	}
	got := pipedBlock(long, true)
	m := regexp.MustCompile(`saved as (\S+)\.`).FindStringSubmatch(got)
	if m == nil || !strings.Contains(got, "300 lines") || !strings.Contains(got, "270 more lines") {
		t.Fatalf("no file note: %q", got[:200])
	}
	defer os.Remove(m[1])
	saved, err := os.ReadFile(m[1])
	if err != nil || strings.TrimSpace(string(saved)) != long {
		t.Fatalf("the file does not hold the input: %v", err)
	}
	if len(got) > 2500 {
		t.Fatalf("the prompt still carries the whole input: %d bytes", len(got))
	}
}
