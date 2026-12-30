//go:build !windows

package sprite

import "os/exec"

func hideWindow(cmd *exec.Cmd) {}
