package agent

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// A chat that a program has open carries a lock file with that program's
// process id, so a second program (another window, or the coordinator asking
// the chat) can't write the same chat at the same time.

func (s Store) lockPath(id string) string {
	return filepath.Join(s.Dir, filepath.Base(id)+".lock")
}

// Holder returns the process that has the chat open, or 0. A lock left by a
// program that is gone doesn't count.
func (s Store) Holder(id string) int {
	if s.Dir == "" {
		return 0
	}
	raw, err := os.ReadFile(s.lockPath(id))
	if err != nil {
		return 0
	}
	pid, _ := strconv.Atoi(strings.TrimSpace(string(raw)))
	if pid <= 0 || !alive(pid, s.lockPath(id)) {
		return 0
	}
	return pid
}

// Lock marks the chat as open in this program. It fails when another live
// program has it.
func (s Store) Lock(id string) error {
	if s.Dir == "" {
		return nil
	}
	if pid := s.Holder(id); pid != 0 && pid != os.Getpid() {
		return fmt.Errorf("the chat %s is open in another Studio-cli (process %d). Close that one, or read the chat instead", id, pid)
	}
	if err := os.MkdirAll(s.Dir, 0o700); err != nil {
		return err
	}
	return os.WriteFile(s.lockPath(id), []byte(strconv.Itoa(os.Getpid())), 0o600)
}

// Unlock lets the chat go, if this program holds it.
func (s Store) Unlock(id string) {
	if s.Dir == "" || id == "" {
		return
	}
	if raw, err := os.ReadFile(s.lockPath(id)); err == nil && strings.TrimSpace(string(raw)) == strconv.Itoa(os.Getpid()) {
		os.Remove(s.lockPath(id))
	}
}

// hold moves this agent's lock to the chat it has now.
func (a *Agent) hold(id string) error {
	if a.sub || a.Store.Dir == "" {
		return nil
	}
	if err := a.Store.Lock(id); err != nil {
		return err
	}
	if a.held != "" && a.held != id {
		a.Store.Unlock(a.held)
	}
	a.held = id
	return nil
}
