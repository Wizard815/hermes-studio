package ui

import (
	"bytes"
	"strings"
	"testing"
)

func TestBar_SecretIsHiddenAndKeptOutOfHistory(t *testing.T) {
	b, chat := barIn(t, t.TempDir())
	out := b.out.(*bytes.Buffer)
	b.r.mu.Lock()
	b.secret, b.label = true, "key › "
	b.r.asking = true
	b.r.mu.Unlock()
	b.typeKeys("/settings-looking-secret-123")
	b.r.mu.Lock()
	b.draw()
	b.r.mu.Unlock()
	b.typeKeys("\r")
	if strings.Contains(out.String(), "secret-123") || strings.Contains(chat.String(), "secret-123") {
		t.Fatal("the key showed on screen")
	}
	if b.panel != nil {
		t.Fatal("a key that starts with / is not a command")
	}
	select {
	case line := <-b.lines:
		if line != "/settings-looking-secret-123" {
			t.Fatalf("line = %q", line)
		}
	default:
		t.Fatal("the key was not handed back")
	}
	if len(b.hist) != 0 || !strings.Contains(chat.String(), "hidden, 28 characters") {
		t.Fatalf("history %v, chat %q", b.hist, chat.String())
	}
}
