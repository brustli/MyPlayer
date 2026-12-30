//go:build !windows

package transcode

import "os/exec"

func hideWindow(cmd *exec.Cmd) {}
