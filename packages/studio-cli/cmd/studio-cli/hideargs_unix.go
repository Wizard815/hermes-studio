//go:build !windows

package main

import (
	"encoding/json"
	"os"
	"strings"
	"syscall"
)

const hiddenArgsEnv = "STUDIO_CLI_HIDDEN_ARGS"

// hideArgs keeps prompts out of the process's command line. A prompt on the
// command line shows in ps to every user of the machine, and a model that
// runs `pkill -f "some words"` with words from the prompt stops Studio-cli
// itself. Arguments with a space in them are swapped for a short stand-in and
// handed over in the environment of a fresh copy of this program.
func hideArgs() {
	if raw := os.Getenv(hiddenArgsEnv); raw != "" {
		os.Unsetenv(hiddenArgsEnv)
		var real []string
		if json.Unmarshal([]byte(raw), &real) == nil && len(real) == len(os.Args)-1 {
			os.Args = append(os.Args[:1], real...)
		}
		return
	}
	if os.Getenv("STUDIO_CLI_SHOW_ARGS") != "" {
		return
	}
	shown := make([]string, 0, len(os.Args))
	shown = append(shown, os.Args[0])
	any := false
	for _, a := range os.Args[1:] {
		if strings.ContainsAny(a, " \t\n") {
			a, any = "[hidden]", true
		}
		shown = append(shown, a)
	}
	if !any {
		return
	}
	self, err := os.Executable()
	if err != nil {
		return
	}
	raw, err := json.Marshal(os.Args[1:])
	if err != nil || len(raw) > 100<<10 { // one env value may not be longer than about 128 KB
		return
	}
	// On success this never returns; on failure we simply carry on as we are.
	_ = syscall.Exec(self, shown, append(os.Environ(), hiddenArgsEnv+"="+string(raw)))
}
