package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"strings"

	"golang.org/x/term"

	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/config"
	"github.com/Wizard815/hermes-studio/packages/studio-cli/internal/vault"
)

const keyUsage = `studio-cli key: the keys your agents may use (docs/agent-keys.md)

  studio-cli key add HA_TOKEN [--note "Home Assistant, desktop"] [--allow ask|always|never]
                       type or paste the value (hidden), or pipe it in: … | studio-cli key add HA_TOKEN
  studio-cli key list  names, rules and when each was last used; never values
  studio-cli key allow HA_TOKEN ask|always|never
                       ask: Yes once per chat (default) · always: no question · never: kept, not used
  studio-cli key note HA_TOKEN "text"
  studio-cli key rm HA_TOKEN

A chat uses a key as $HA_TOKEN in one bash command; what the command prints is masked.
There is no command that prints a value.`

// keyCmd is `studio-cli key …`. It refuses to run inside a chat's own bash:
// the model must not add, unlock or change keys itself.
func keyCmd(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if os.Getenv("STUDIO_CLI") == "1" || os.Getenv("STUDIO_CLI_ASKED") == "1" {
		fmt.Fprintln(stderr, "studio-cli key: not from inside a chat. The person manages keys in their own terminal; a chat asks with the keys tool.")
		return 2
	}
	if len(args) == 0 || args[0] == "help" || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprintln(stdout, keyUsage)
		return 0
	}
	v, err := vault.Open(config.Home())
	if err != nil {
		fmt.Fprintln(stderr, "studio-cli key: "+err.Error())
		return 1
	}
	fail := func(err error) int {
		fmt.Fprintln(stderr, "studio-cli key: "+err.Error())
		return 1
	}
	switch args[0] {
	case "list", "ls":
		list, err := v.List()
		if err != nil {
			return fail(err)
		}
		if len(list) == 0 {
			fmt.Fprintln(stdout, "No keys yet. Add one with: studio-cli key add HA_TOKEN")
			return 0
		}
		for _, e := range list {
			used := "never used"
			if !e.Used.IsZero() {
				used = fmt.Sprintf("used %d× · last %s", e.Uses, e.Used.Local().Format("2006-01-02 15:04"))
			}
			line := fmt.Sprintf("%-24s %-7s %s", e.Name, e.Allow, used)
			if e.Note != "" {
				line += " · " + e.Note
			}
			fmt.Fprintln(stdout, line)
		}
		return 0
	case "add", "set":
		if len(args) < 2 {
			return fail(fmt.Errorf("name the key: studio-cli key add HA_TOKEN"))
		}
		name, err := vault.CleanName(args[1])
		if err != nil {
			return fail(err)
		}
		note, allow := "", ""
		rest := args[2:]
		for i := 0; i < len(rest); i++ {
			switch rest[i] {
			case "--note":
				if i+1 < len(rest) {
					note, i = rest[i+1], i+1
				}
			case "--allow":
				if i+1 < len(rest) {
					allow, i = rest[i+1], i+1
				}
			default:
				// A value on the command line would land in the shell's history and in ps.
				return fail(fmt.Errorf("unknown %q. The value is never an argument: type it at the prompt or pipe it in", rest[i]))
			}
		}
		if allow != "" {
			if _, err := vault.CleanAllow(allow); err != nil {
				return fail(err)
			}
		}
		value := readKey(stdin, stderr, name)
		if value == "" {
			return fail(fmt.Errorf("nothing was typed; %s is unchanged", name))
		}
		e, err := v.Put(name, value, note, allow)
		if err != nil {
			return fail(err)
		}
		fmt.Fprintf(stdout, "Saved %s (%s). A chat uses it as $%s after your Yes%s.\n", e.Name, e.Allow, e.Name, map[bool]string{true: " (always: no question)", false: ""}[e.Allow == vault.AllowAlways])
		return 0
	case "allow":
		if len(args) < 3 {
			return fail(fmt.Errorf("studio-cli key allow NAME ask|always|never"))
		}
		name, err := vault.CleanName(args[1])
		if err != nil {
			return fail(err)
		}
		e, err := v.SetAllow(name, args[2])
		if err != nil {
			return fail(err)
		}
		fmt.Fprintf(stdout, "%s: %s\n", e.Name, e.Allow)
		return 0
	case "note":
		if len(args) < 3 {
			return fail(fmt.Errorf("studio-cli key note NAME \"text\""))
		}
		name, err := vault.CleanName(args[1])
		if err != nil {
			return fail(err)
		}
		if _, err := v.SetNote(name, strings.Join(args[2:], " ")); err != nil {
			return fail(err)
		}
		fmt.Fprintln(stdout, "Saved the note.")
		return 0
	case "rm", "remove", "delete":
		if len(args) < 2 {
			return fail(fmt.Errorf("studio-cli key rm NAME"))
		}
		name, err := vault.CleanName(args[1])
		if err != nil {
			return fail(err)
		}
		if err := v.Remove(name); err != nil {
			return fail(err)
		}
		fmt.Fprintf(stdout, "Removed %s. Revoke it where it was made too (it may still work there).\n", name)
		return 0
	}
	return fail(fmt.Errorf("unknown %q\n\n%s", args[0], keyUsage))
}

// readKey reads the value hidden from a terminal, or the first line of a pipe.
func readKey(stdin io.Reader, stderr io.Writer, name string) string {
	if f, ok := stdin.(*os.File); ok && term.IsTerminal(int(f.Fd())) {
		fmt.Fprintf(stderr, "%s (hidden): ", name)
		b, err := term.ReadPassword(int(f.Fd()))
		fmt.Fprintln(stderr)
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(b))
	}
	line, _ := bufio.NewReader(stdin).ReadString('\n')
	return strings.TrimSpace(line)
}
