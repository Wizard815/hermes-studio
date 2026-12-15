//go:build windows

package agent

import (
	"os"
	"time"
)

// Windows has no cheap "is this process there" check without more imports:
// a lock younger than a day counts as held.
func alive(_ int, lock string) bool {
	st, err := os.Stat(lock)
	return err == nil && time.Since(st.ModTime()) < 24*time.Hour
}
