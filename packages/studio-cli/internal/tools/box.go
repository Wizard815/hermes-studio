package tools

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// BoxOptions describe a clean room: a throwaway Docker container that the
// model's bash runs in. Only the working folder is shared with it.
type BoxOptions struct {
	Dir      string
	Image    string
	Network  bool
	ReadOnly bool
	Root     bool
	Memory   string
	CPUs     string
	Docker   string // the docker program; "docker" by default
}

// Box is a running clean room.
type Box struct {
	Name     string
	Image    string
	Dir      string
	Network  bool
	ReadOnly bool
	// Copied: files copied into a Workshop room at the start (0 for Docker, which shares the folder).
	Copied int
	docker string
	ws     *wsRoom // set for a room on Workshop
}

// StartBox starts the container. The image must have bash.
func StartBox(ctx context.Context, o BoxOptions) (*Box, error) {
	if o.Docker == "" {
		o.Docker = "docker"
	}
	if _, err := exec.LookPath(o.Docker); err != nil {
		return nil, fmt.Errorf("the clean room needs Docker, and %s is not installed here", o.Docker)
	}
	if o.Image == "" {
		o.Image = "ubuntu:24.04"
	}
	if o.Memory == "" {
		o.Memory = "4g"
	}
	if o.CPUs == "" {
		o.CPUs = "2"
	}
	id := make([]byte, 4)
	_, _ = rand.Read(id)
	b := &Box{Name: "studio-cli-" + hex.EncodeToString(id), Image: o.Image, Dir: o.Dir, Network: o.Network, ReadOnly: o.ReadOnly, docker: o.Docker}
	mount := o.Dir + ":" + o.Dir
	if o.ReadOnly {
		mount += ":ro"
	}
	args := []string{"run", "-d", "--rm", "--init", "--name", b.Name, "--label", "studio-cli=1",
		"-v", mount, "-w", o.Dir,
		"--security-opt", "no-new-privileges", "--pids-limit", "2048", "--memory", o.Memory, "--cpus", o.CPUs,
		"-e", "STUDIO_CLI=1", "-e", "TERM=dumb", "-e", "PAGER=cat", "-e", "GIT_PAGER=cat", "-e", "NO_COLOR=1"}
	if !o.Network {
		args = append(args, "--network", "none")
	}
	if !o.Root {
		args = append(args, "--user", fmt.Sprintf("%d:%d", os.Getuid(), os.Getgid()), "-e", "HOME=/tmp")
	}
	args = append(args, o.Image, "sleep", "infinity")
	rctx, cancel := context.WithTimeout(ctx, 15*time.Minute) // the first run may pull the image
	defer cancel()
	if out, err := exec.CommandContext(rctx, o.Docker, args...).CombinedOutput(); err != nil {
		return nil, fmt.Errorf("the clean room didn't start: %s", lastLine(string(out), err))
	}
	if out, err := exec.CommandContext(rctx, o.Docker, "exec", b.Name, "bash", "-c", "true").CombinedOutput(); err != nil {
		b.Close()
		return nil, fmt.Errorf("the image %s has no bash, which the clean room needs (%s). Pick another image", o.Image, lastLine(string(out), err))
	}
	return b, nil
}

func lastLine(out string, err error) string {
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if l := strings.TrimSpace(lines[len(lines)-1]); l != "" {
		return l
	}
	return err.Error()
}

// Close removes the container and everything in it.
func (b *Box) Close() {
	if b.ws != nil {
		b.wsClose()
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	_ = exec.CommandContext(ctx, b.docker, "rm", "-f", b.Name).Run()
}

// exec builds a docker exec for a script.
func (b *Box) exec(ctx context.Context, cwd, script string, timeout time.Duration, keys ...map[string]string) *exec.Cmd {
	if b.ws != nil {
		return b.wsCommand(ctx, cwd, script, timeout)
	}
	args := []string{"exec", "-i", "-w", cwd}
	// Keys go in as -e NAME with the value in docker's own environment, so
	// they never show in a process list.
	var env []string
	for _, k := range keys {
		for name, value := range k {
			args = append(args, "-e", name)
			env = append(env, name+"="+value)
		}
	}
	args = append(args, b.Name)
	if timeout > 0 {
		// Stopping docker's client does not stop the program inside, so it carries its own limit.
		args = append(args, "timeout", "-k", "2", fmt.Sprint(int(timeout.Seconds())+1))
	}
	args = append(args, "bash", "-c", script)
	var cmd *exec.Cmd
	if ctx == nil {
		cmd = exec.Command(b.docker, args...)
	} else {
		cmd = exec.CommandContext(ctx, b.docker, args...)
	}
	if len(env) > 0 {
		cmd.Env = append(os.Environ(), env...)
	}
	return cmd
}

// Describe is the line for the system prompt.
func (b *Box) Describe() string {
	net := "no network"
	if b.Network {
		net = "network on"
	}
	if b.ws != nil {
		return fmt.Sprintf("Clean room: bash runs in a throwaway Workshop workspace on another machine (%s, %s). The working folder %s was COPIED there when the chat began and has the same path inside; nothing is shared. Work on files with bash only (cat, sed, tee, patch, heredocs): the file tools can't reach the room. What you change stays in the room until the person brings it back with /pull, so say which files you changed. A background job is followed for at most an hour.", b.Image, net, b.Dir)
	}
	share := "shared with the user's machine"
	if b.ReadOnly {
		share = "shared read-only: you can't change files in it"
	}
	return fmt.Sprintf("Clean room: bash runs inside a throwaway Docker container (%s, %s). The working folder %s is %s; everything else belongs to the container and is gone when the chat ends. File tools only reach the working folder.", b.Image, net, b.Dir, share)
}

// Allowed checks a path for the file tools while a clean room is on.
func (e *Env) Allowed(path string, write bool) error {
	if e.Box == nil {
		return nil
	}
	if !write {
		// Skill folders live outside the shared folder; reading them is still fine.
		for _, dir := range e.ReadAlso {
			if r, err := filepath.Rel(dir, path); err == nil && r != ".." && !strings.HasPrefix(r, ".."+string(filepath.Separator)) {
				if real, err := filepath.EvalSymlinks(path); err == nil {
					root, _ := filepath.EvalSymlinks(dir)
					if rr, err := filepath.Rel(root, real); err == nil && rr != ".." && !strings.HasPrefix(rr, ".."+string(filepath.Separator)) {
						return nil
					}
				}
			}
		}
	}
	if e.Box.Remote() {
		return fmt.Errorf("the working folder lives in the Workshop clean room, which the file tools can't reach. Use bash for %s (cat, sed, tee, a heredoc)", path)
	}
	rel, err := filepath.Rel(e.Box.Dir, path)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return fmt.Errorf("%s is outside the clean room's shared folder (%s). Inside the clean room, use bash for files elsewhere", path, e.Box.Dir)
	}
	// A link inside the folder must not lead out of it.
	// For a file that isn't there yet, the nearest folder that is gets checked.
	probe := path
	for {
		if _, err := os.Lstat(probe); err == nil || probe == filepath.Dir(probe) {
			break
		}
		probe = filepath.Dir(probe)
	}
	if real, err := filepath.EvalSymlinks(probe); err == nil {
		root, _ := filepath.EvalSymlinks(e.Box.Dir)
		if r, err := filepath.Rel(root, real); err != nil || r == ".." || strings.HasPrefix(r, ".."+string(filepath.Separator)) {
			return fmt.Errorf("%s is a link that leads outside the clean room's shared folder", path)
		}
	}
	if write && e.Box.ReadOnly {
		return fmt.Errorf("the clean room shares the working folder read-only, so files in it can't be changed")
	}
	return nil
}
