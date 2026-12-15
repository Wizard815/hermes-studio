package compactor

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
)

// Entry is one archived message. It is its own type (not llm.Message, whose
// Content and Parts are json:"-") so the archive keeps plain text, and so
// this package needs nothing from package agent.
type Entry struct {
	// Index is the entry's place in the archive (its line, from 0). It is
	// set by LoadArchive and not stored, so damaged lines never shift it.
	Index      int    `json:"-"`
	Role       string `json:"role"`
	Text       string `json:"text,omitempty"`
	Calls      []Call `json:"calls,omitempty"`
	ToolCallID string `json:"call_id,omitempty"`
	// Tool is the tool a result came from, when its call was in the same batch.
	Tool string `json:"tool,omitempty"`
	// Pictures counts the pictures that were dropped.
	Pictures int `json:"pictures,omitempty"`
}

// Call is one tool call an assistant message made.
type Call struct {
	ID   string `json:"id,omitempty"`
	Name string `json:"name"`
	Args string `json:"args,omitempty"`
}

// pictureMark stands in for each dropped picture.
const pictureMark = "[a picture was here; the archive keeps only text]"

// AppendArchive adds msgs to the end of the archive at path (JSON lines,
// mode 0600). Earlier lines are never rewritten. Pictures are dropped and
// a marker is left in the text.
func AppendArchive(path string, msgs []llm.Message) error {
	if len(msgs) == 0 {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("can't make the folder for the chat archive: %v", err)
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|os.O_APPEND, 0o600)
	if err != nil {
		return fmt.Errorf("can't open the chat archive %s: %v", path, err)
	}
	defer f.Close()
	var buf []byte
	// A crash mid-write can leave a line without its newline; start fresh
	// so the next entry isn't glued onto the broken one.
	if st, err := f.Stat(); err == nil && st.Size() > 0 {
		last := make([]byte, 1)
		if _, err := f.ReadAt(last, st.Size()-1); err == nil && last[0] != '\n' {
			buf = append(buf, '\n')
		}
	}
	names := map[string]string{}
	for _, m := range msgs {
		e := Entry{Role: m.Role, Text: m.Text(), ToolCallID: m.ToolCallID}
		for _, p := range m.Parts {
			if p.Type == "image_url" {
				e.Pictures++
			}
		}
		if e.Pictures > 0 {
			if e.Text != "" {
				e.Text += "\n"
			}
			e.Text += pictureMark
		}
		for _, c := range m.ToolCalls {
			e.Calls = append(e.Calls, Call{ID: c.ID, Name: c.Function.Name, Args: c.Function.Arguments})
			names[c.ID] = c.Function.Name
		}
		if m.Role == "tool" {
			e.Tool = names[m.ToolCallID]
			if e.Tool == "" {
				e.Tool = m.Name
			}
		}
		b, err := json.Marshal(e)
		if err != nil {
			return err
		}
		buf = append(append(buf, b...), '\n')
	}
	// One write, so a reader never sees half a batch from this process.
	if _, err := f.Write(buf); err != nil {
		return fmt.Errorf("can't write the chat archive %s: %v", path, err)
	}
	return nil
}

// LoadArchive reads every entry. A missing file is an empty archive; a
// damaged line is skipped but still counts, so indices stay stable.
func LoadArchive(path string) ([]Entry, error) {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("can't open the chat archive %s: %v", path, err)
	}
	defer f.Close()
	r := bufio.NewReaderSize(f, 1<<20)
	var out []Entry
	for i := 0; ; i++ {
		line, err := r.ReadBytes('\n')
		if len(line) > 0 {
			var e Entry
			if json.Unmarshal(line, &e) == nil && e.Role != "" {
				e.Index = i
				out = append(out, e)
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return out, fmt.Errorf("can't read the chat archive %s: %v", path, err)
		}
	}
	return out, nil
}

// CountArchive is the number of lines in the archive: the ArchiveBase to
// pass to Compile before appending the next fold.
func CountArchive(path string) (int, error) {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	defer f.Close()
	r := bufio.NewReaderSize(f, 1<<20)
	n := 0
	for {
		line, err := r.ReadSlice('\n')
		if err == nil || (len(line) > 0 && err == io.EOF) {
			n++
		}
		if err == io.EOF {
			return n, nil
		}
		if err != nil && !errors.Is(err, bufio.ErrBufferFull) {
			return n, err
		}
	}
}
