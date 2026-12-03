package main

import (
	"context"
	"errors"
	"io"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

const upgradeVersionOutputLimit = 64

// limitedWriter 只保留前 limit 字节，其余丢弃但继续计数，避免子进程因管道写满而阻塞。
type limitedWriter struct {
	data  []byte
	limit int
	total int
}

func (w *limitedWriter) Write(p []byte) (int, error) {
	w.total += len(p)
	if len(w.data) < w.limit {
		remaining := w.limit - len(w.data)
		if remaining > len(p) {
			remaining = len(p)
		}
		w.data = append(w.data, p[:remaining]...)
	}
	return len(p), nil
}

// versionOutputMatches 去空白后必须精确等于目标版本；多行/后缀/超长一律拒绝。
func versionOutputMatches(output []byte, targetVersion string) bool {
	if len(output) > upgradeVersionOutputLimit {
		return false
	}
	trimmed := strings.TrimSpace(string(output))
	if trimmed != targetVersion {
		return false
	}
	return !strings.ContainsAny(trimmed, "\r\n\t ")
}

// checkBinaryVersion 在私有目录直接执行（无 shell）--version：最小 env、10 秒超时、
// stdout 最多 64 字节、stderr 丢弃；超时/非零/输出不符映射为 exec_failed。
func (m *UpgradeManager) checkBinaryVersion(ctx context.Context, binaryPath, workDir, targetVersion string) *upgradeError {
	timeoutCtx, cancel := context.WithTimeout(ctx, m.execTimeout)
	defer cancel()
	command := exec.CommandContext(timeoutCtx, binaryPath, "--version")
	command.Dir = workDir
	command.Env = []string{"PATH=/usr/bin:/bin", "HOME="}
	command.Stderr = io.Discard
	command.WaitDelay = 2 * time.Second
	output := &limitedWriter{limit: upgradeVersionOutputLimit}
	command.Stdout = output
	runErr := command.Run()
	if runErr != nil {
		if timeoutCtx.Err() == context.DeadlineExceeded {
			return newUpgradeError(upgradeErrorExecFailed)
		}
		if errors.Is(runErr, syscall.EACCES) || errors.Is(runErr, syscall.EPERM) {
			return newUpgradeError(upgradeErrorPermissionDenied)
		}
		return newUpgradeError(upgradeErrorExecFailed)
	}
	if output.total > upgradeVersionOutputLimit || !versionOutputMatches(output.data, targetVersion) {
		return newUpgradeError(upgradeErrorExecFailed)
	}
	return nil
}
