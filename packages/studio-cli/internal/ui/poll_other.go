//go:build !unix

package ui

// canPoll is false here: typing while a reply is made, and wake-ups at the
// prompt, are left out. A job that ended is told with your next message.
const canPoll = false

func stdinReady(fd int, ms int) bool { return false }
