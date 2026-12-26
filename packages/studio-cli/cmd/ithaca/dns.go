package main

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// On Android (Termux) there is no /etc/resolv.conf, and a Go program built
// without the system's C library then asks a name server on the phone itself
// that isn't there: every host name fails. fixDNS points name lookups at
// real servers: STUDIO_CLI_DNS, else Termux's own resolv.conf, else public ones.

// nameservers pulls the servers out of resolv.conf text.
func nameservers(text string) []string {
	var out []string
	for _, line := range strings.Split(text, "\n") {
		f := strings.Fields(line)
		if len(f) >= 2 && f[0] == "nameserver" && net.ParseIP(strings.TrimSuffix(strings.SplitN(f[1], "%", 2)[0], ".")) != nil {
			out = append(out, f[1])
		}
	}
	return out
}

// dnsServers picks the servers for a phone: the setting first, then Termux's file.
func dnsServers(setting, prefix string) []string {
	var out []string
	for _, s := range strings.FieldsFunc(setting, func(r rune) bool { return r == ',' || r == ' ' }) {
		if net.ParseIP(s) != nil {
			out = append(out, s)
		}
	}
	if len(out) > 0 {
		return out
	}
	if prefix != "" {
		if raw, err := os.ReadFile(filepath.Join(prefix, "etc", "resolv.conf")); err == nil {
			if out = nameservers(string(raw)); len(out) > 0 {
				return out
			}
		}
	}
	return []string{"8.8.8.8", "1.1.1.1"}
}

func fixDNS() {
	if runtime.GOOS != "android" {
		return
	}
	if _, err := os.Stat("/etc/resolv.conf"); err == nil {
		return
	}
	servers := dnsServers(os.Getenv("STUDIO_CLI_DNS"), os.Getenv("PREFIX"))
	net.DefaultResolver = &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		d := net.Dialer{Timeout: 3 * time.Second}
		var last error
		for _, s := range servers {
			c, err := d.DialContext(ctx, network, net.JoinHostPort(s, "53"))
			if err == nil {
				return c, nil
			}
			last = err
		}
		return nil, last
	}}
}
