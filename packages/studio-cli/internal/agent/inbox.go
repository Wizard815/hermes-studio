package agent

import (
	"strings"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
)

// The inbox holds what arrives while the model is busy or the chat is idle:
// a background job that ended, and lines the person typed while a reply was
// being made. The run loop hands it to the model at the next step, between
// tool calls, so the person never has to stop a reply to add something.

type inboxItem struct {
	job  string // a background job's id, or ""
	text string // the person's words
}

// AddNote queues the person's words for the model's next step.
func (a *Agent) AddNote(text string) {
	if text = strings.TrimSpace(text); text == "" {
		return
	}
	a.inboxMu.Lock()
	a.inbox = append(a.inbox, inboxItem{text: text})
	a.inboxMu.Unlock()
	a.wake()
}

func (a *Agent) jobEnded(id string) {
	a.inboxMu.Lock()
	a.inbox = append(a.inbox, inboxItem{job: id})
	a.inboxMu.Unlock()
	a.wake()
}

func (a *Agent) wake() {
	select {
	case a.Wake <- struct{}{}:
	default:
	}
}

// TakeInbox empties the inbox into one message for the model. kinds says
// what was in it, for the screen: "job", "note" or both.
func (a *Agent) TakeInbox() (text string, kinds []string) {
	a.inboxMu.Lock()
	items := a.inbox
	a.inbox = nil
	a.inboxMu.Unlock()
	var parts []string
	seen := map[string]bool{}
	for _, it := range items {
		if it.job != "" {
			if news := a.Env.JobNews(it.job); news != "" {
				parts = append(parts, news)
				if !seen["job"] {
					kinds, seen["job"] = append(kinds, "job"), true
				}
			}
			continue
		}
		parts = append(parts, "[The person added this while you were working. It is from them, like any message of theirs:]\n"+it.text)
		if !seen["note"] {
			kinds, seen["note"] = append(kinds, "note"), true
		}
	}
	return strings.Join(parts, "\n\n"), kinds
}

// HasInbox says whether something waits for the model.
func (a *Agent) HasInbox() bool {
	a.inboxMu.Lock()
	defer a.inboxMu.Unlock()
	return len(a.inbox) > 0
}

// deliver puts the inbox into the chat. Some chat templates refuse two user
// messages in a row, so it joins a user message that is already last.
func (a *Agent) deliver() bool {
	text, kinds := a.TakeInbox()
	if text == "" {
		return false
	}
	if n := len(a.Messages); n > 0 && a.Messages[n-1].Role == "user" {
		last := &a.Messages[n-1]
		if len(last.Parts) > 0 {
			last.Parts = append(last.Parts, llm.Part{Type: "text", Text: text})
		} else {
			last.Content += "\n\n" + text
		}
	} else {
		a.Messages = append(a.Messages, llm.Message{Role: "user", Content: text})
	}
	for _, k := range kinds {
		if k == "job" {
			a.note("A background job ended; told the model.")
		} else {
			a.note("Passed on what you typed.")
		}
	}
	return true
}
