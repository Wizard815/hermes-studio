package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/llm"
)

func toolDef(name, desc, sch string) llm.ToolDef {
	return llm.ToolDef{Name: name, Description: desc, Schema: schema(sch)}
}

// PathArg pulls the path out of a file tool's arguments.
func PathArg(args json.RawMessage) string {
	var a struct {
		Path string `json:"path"`
	}
	_ = json.Unmarshal(args, &a)
	return a.Path
}

// ReadFile shows a text file with line numbers.
func ReadFile(env *Env) *Tool {
	type in struct {
		Path   string `json:"path"`
		Offset int    `json:"offset"`
		Limit  int    `json:"limit"`
	}
	return &Tool{
		Kind: KindRead,
		Def: toolDef("read_file",
			"Read a text file with line numbers. For big files give offset (first line, from 1) and limit. For pictures use view_image; for many files or searching use bash.",
			`{"type":"object","properties":{"path":{"type":"string"},"offset":{"type":"integer"},"limit":{"type":"integer"}},"required":["path"]}`),
		Summary: PathArg,
		Run: func(ctx context.Context, args json.RawMessage) Result {
			var a in
			if err := decode(args, &a); err != nil {
				return Errorf("%v", err)
			}
			path := env.Abs(a.Path)
			if err := env.Allowed(path, false); err != nil {
				return Errorf("%v", err)
			}
			if isImage(path) {
				return Errorf("%s is a picture. Call view_image to look at it", a.Path)
			}
			st, err := os.Stat(path)
			if err != nil {
				return Errorf("can't read %s: %v", a.Path, err)
			}
			if st.IsDir() {
				return Errorf("%s is a folder. List it with bash: ls -la %s", a.Path, a.Path)
			}
			if st.Size() > 20<<20 {
				return Errorf("%s is %d MB. Look at a slice with bash (head, sed -n, grep)", a.Path, st.Size()>>20)
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				return Errorf("can't read %s: %v", a.Path, err)
			}
			if !utf8.Valid(raw) {
				return Errorf("%s is not text (binary). Try bash: file %s", a.Path, a.Path)
			}
			lines := strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n")
			start := max(a.Offset, 1)
			limit := a.Limit
			if limit <= 0 {
				limit = 2000
			}
			if start > len(lines) {
				return Errorf("%s has %d lines; offset %d is past the end", a.Path, len(lines), start)
			}
			readMax := env.ReadMax
			if readMax <= 0 {
				readMax = 120000
			}
			end := min(start-1+limit, len(lines))
			var b strings.Builder
			for i := start - 1; i < end; i++ {
				line := lines[i]
				if len(line) > 2000 {
					line = line[:2000] + "…"
				}
				fmt.Fprintf(&b, "%5d\t%s\n", i+1, line)
				if b.Len() > readMax {
					end = i + 1
					break
				}
			}
			if end < len(lines) {
				fmt.Fprintf(&b, "[lines %d-%d of %d; read on with offset %d, or search the file with grep in bash]\n", start, end, len(lines), end+1)
			}
			if len(raw) == 0 {
				return Result{Text: "(the file is empty)"}
			}
			return Result{Text: b.String()}
		},
	}
}

// WriteFile makes or replaces a file.
func WriteFile(env *Env) *Tool {
	type in struct {
		Path    string `json:"path"`
		Content string `json:"content"`
	}
	return &Tool{
		Kind: KindEdit,
		Def: toolDef("write_file",
			"Create a file or replace all of it. Folders are made as needed. To change part of a file use edit_file.",
			`{"type":"object","properties":{"path":{"type":"string"},"content":{"type":"string"}},"required":["path","content"]}`),
		Summary: func(args json.RawMessage) string {
			var a in
			_ = json.Unmarshal(args, &a)
			return fmt.Sprintf("%s (%d lines)", a.Path, strings.Count(a.Content, "\n")+1)
		},
		Run: func(ctx context.Context, args json.RawMessage) Result {
			var a in
			if err := decode(args, &a); err != nil {
				return Errorf("%v", err)
			}
			if strings.TrimSpace(a.Path) == "" {
				return Errorf("path is empty")
			}
			path := env.Abs(a.Path)
			if err := env.Allowed(path, true); err != nil {
				return Errorf("%v", err)
			}
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				return Errorf("can't make the folder: %v", err)
			}
			_, statErr := os.Stat(path)
			mode := os.FileMode(0o644)
			if st, err := os.Stat(path); err == nil {
				mode = st.Mode().Perm()
			}
			if err := os.WriteFile(path, []byte(a.Content), mode); err != nil {
				return Errorf("can't write %s: %v", a.Path, err)
			}
			verb := "Replaced"
			if statErr != nil {
				verb = "Created"
			}
			return Result{Text: fmt.Sprintf("%s %s (%d bytes).", verb, path, len(a.Content))}
		},
	}
}

// EditFile swaps one exact piece of text for another.
func EditFile(env *Env) *Tool {
	type in struct {
		Path       string `json:"path"`
		OldString  string `json:"old_string"`
		NewString  string `json:"new_string"`
		ReplaceAll bool   `json:"replace_all"`
	}
	return &Tool{
		Kind: KindEdit,
		Def: toolDef("edit_file",
			"Change a file by replacing old_string with new_string. old_string must match the file exactly (spaces and line breaks too) and only once, unless replace_all is true. Include a few lines around the change to make it unique.",
			`{"type":"object","properties":{"path":{"type":"string"},"old_string":{"type":"string"},"new_string":{"type":"string"},"replace_all":{"type":"boolean"}},"required":["path","old_string","new_string"]}`),
		Summary: func(args json.RawMessage) string {
			var a in
			_ = json.Unmarshal(args, &a)
			return fmt.Sprintf("%s (-%d +%d lines)", a.Path, strings.Count(a.OldString, "\n")+1, strings.Count(a.NewString, "\n")+1)
		},
		Run: func(ctx context.Context, args json.RawMessage) Result {
			var a in
			if err := decode(args, &a); err != nil {
				return Errorf("%v", err)
			}
			path := env.Abs(a.Path)
			if err := env.Allowed(path, true); err != nil {
				return Errorf("%v", err)
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				return Errorf("can't read %s: %v. To make a new file use write_file", a.Path, err)
			}
			if a.OldString == "" {
				return Errorf("old_string is empty. To write a whole file use write_file")
			}
			if a.OldString == a.NewString {
				return Errorf("old_string and new_string are the same")
			}
			text := string(raw)
			n := strings.Count(text, a.OldString)
			if n == 0 {
				hint := ""
				if strings.Contains(strings.ReplaceAll(text, "\r\n", "\n"), a.OldString) {
					hint = " The file uses Windows line endings (\\r\\n)."
				} else if strings.Contains(squash(text), squash(a.OldString)) {
					hint = " The words are there but the spacing or indentation differs: read the lines again and copy them exactly."
				}
				return Errorf("old_string was not found in %s.%s", a.Path, hint)
			}
			if n > 1 && !a.ReplaceAll {
				return Errorf("old_string is in %s %d times. Add more lines around it so it matches once, or set replace_all", a.Path, n)
			}
			if a.ReplaceAll {
				text = strings.ReplaceAll(text, a.OldString, a.NewString)
			} else {
				text = strings.Replace(text, a.OldString, a.NewString, 1)
			}
			st, _ := os.Stat(path)
			if err := os.WriteFile(path, []byte(text), st.Mode().Perm()); err != nil {
				return Errorf("can't write %s: %v", a.Path, err)
			}
			return Result{Text: fmt.Sprintf("Edited %s (%d change(s)).", path, n)}
		},
	}
}

func squash(s string) string { return strings.Join(strings.Fields(s), " ") }

// TodoTool keeps the model's task list where the user can see it.
func TodoTool(env *Env) *Tool {
	type in struct {
		Todos []Todo `json:"todos"`
	}
	return &Tool{
		Kind: KindSelf,
		Def: toolDef("todo",
			"Keep a short task list for work with several steps. Send the whole list each time; status is pending, doing or done. Skip it for simple asks.",
			`{"type":"object","properties":{"todos":{"type":"array","items":{"type":"object","properties":{"text":{"type":"string"},"status":{"type":"string","enum":["pending","doing","done"]}},"required":["text","status"]}}},"required":["todos"]}`),
		Summary: func(args json.RawMessage) string {
			var a in
			_ = json.Unmarshal(args, &a)
			done := 0
			for _, t := range a.Todos {
				if t.Status == "done" {
					done++
				}
			}
			return fmt.Sprintf("%d of %d done", done, len(a.Todos))
		},
		Run: func(ctx context.Context, args json.RawMessage) Result {
			var a in
			if err := decode(args, &a); err != nil {
				return Errorf("%v", err)
			}
			env.mu.Lock()
			env.Todos = a.Todos
			env.mu.Unlock()
			if env.OnTodos != nil {
				env.OnTodos(a.Todos)
			}
			return Result{Text: "Task list saved."}
		},
	}
}
