//go:build unix

package ui

import "golang.org/x/sys/unix"

// canPoll: this system can tell whether a key was pressed without reading it.
const canPoll = true

// stdinReady waits up to ms for something to read on fd.
func stdinReady(fd int, ms int) bool {
	fds := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLIN}}
	n, err := unix.Poll(fds, ms)
	return err == nil && n > 0 && fds[0].Revents&(unix.POLLIN|unix.POLLHUP) != 0
}
