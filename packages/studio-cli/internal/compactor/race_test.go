//go:build race

package compactor

func init() { raceOn = true }
