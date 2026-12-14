package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writeExecutable(t *testing.T, dir, data string) string {
	t.Helper()
	path := filepath.Join(dir, agentBinaryName)
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestCheckBinaryVersion(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, agentBinaryName)
	if err := os.WriteFile(path, copyTestBinary(t), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o755); err != nil {
		t.Fatal(err)
	}
	manager := newUpgradeManager(dir, "2.8.9", nil)
	manager.execTimeout = 10 * time.Second

	if err := manager.checkBinaryVersion(context.Background(), path, dir, testAgentVersion); err != nil {
		t.Fatalf("exact version failed: %s", err.code)
	}
	if err := manager.checkBinaryVersion(context.Background(), path, dir, "9.9.8"); err == nil || err.code != upgradeErrorExecFailed {
		t.Fatalf("mismatched version: %v", err)
	}
}

func TestCheckBinaryVersionRejectsMultiline(t *testing.T) {
	dir := t.TempDir()
	path := writeExecutable(t, dir, string(copyTestBinary(t)))
	if err := os.WriteFile(filepath.Join(dir, ".multiline-version"), []byte("1"), 0o600); err != nil {
		t.Fatal(err)
	}
	manager := newUpgradeManager(dir, "2.8.9", nil)
	manager.execTimeout = 10 * time.Second
	if err := manager.checkBinaryVersion(context.Background(), path, dir, testAgentVersion); err == nil || err.code != upgradeErrorExecFailed {
		t.Fatalf("expected exec_failed, got %v", err)
	}
}

func TestCheckBinaryVersionRejectsOversizedOutput(t *testing.T) {
	dir := t.TempDir()
	path := writeExecutable(t, dir, string(copyTestBinary(t)))
	if err := os.WriteFile(filepath.Join(dir, ".flood-version"), []byte("1"), 0o600); err != nil {
		t.Fatal(err)
	}
	manager := newUpgradeManager(dir, "2.8.9", nil)
	manager.execTimeout = 10 * time.Second
	if err := manager.checkBinaryVersion(context.Background(), path, dir, testAgentVersion); err == nil || err.code != upgradeErrorExecFailed {
		t.Fatalf("expected exec_failed, got %v", err)
	}
}

func TestCheckBinaryVersionTimeout(t *testing.T) {
	dir := t.TempDir()
	path := writeExecutable(t, dir, string(copyTestBinary(t)))
	if err := os.WriteFile(filepath.Join(dir, ".hang-version"), []byte("1"), 0o600); err != nil {
		t.Fatal(err)
	}
	manager := newUpgradeManager(dir, "2.8.9", nil)
	manager.execTimeout = 100 * time.Millisecond
	start := time.Now()
	if err := manager.checkBinaryVersion(context.Background(), path, dir, testAgentVersion); err == nil || err.code != upgradeErrorExecFailed {
		t.Fatalf("expected exec_failed, got %v", err)
	}
	if time.Since(start) > 3*time.Second {
		t.Fatal("timeout was not enforced")
	}
}

func TestCheckBinaryVersionPermissionDenied(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, agentBinaryName)
	if err := os.WriteFile(path, copyTestBinary(t), 0o600); err != nil {
		t.Fatal(err)
	}
	manager := newUpgradeManager(dir, "2.8.9", nil)
	manager.execTimeout = 5 * time.Second
	if err := manager.checkBinaryVersion(context.Background(), path, dir, testAgentVersion); err == nil || err.code != upgradeErrorPermissionDenied {
		t.Fatalf("expected permission_denied, got %v", err)
	}
}

func TestCheckBinaryVersionInvalidFormat(t *testing.T) {
	dir := t.TempDir()
	path := writeExecutable(t, dir, "not an executable")
	manager := newUpgradeManager(dir, "2.8.9", nil)
	manager.execTimeout = 5 * time.Second
	if err := manager.checkBinaryVersion(context.Background(), path, dir, testAgentVersion); err == nil || err.code != upgradeErrorExecFailed {
		t.Fatalf("expected exec_failed, got %v", err)
	}
}

func TestCheckBinaryVersionMinimalEnv(t *testing.T) {
	dir := t.TempDir()
	path := writeExecutable(t, dir, string(copyTestBinary(t)))
	if err := os.WriteFile(filepath.Join(dir, ".env-version"), []byte("1"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SUBDECK_AGENT_TOKEN", "test-secret-value")
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:1")
	manager := newUpgradeManager(dir, "2.8.9", nil)
	manager.execTimeout = 10 * time.Second
	if err := manager.checkBinaryVersion(context.Background(), path, dir, testAgentVersion); err != nil {
		t.Fatalf("child process must not inherit token/proxy env: %s", err.code)
	}
}

func TestRetryVersionCheckUsesPrivateExecDir(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, agentBinaryName)
	if err := os.WriteFile(path, copyTestBinary(t), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o755); err != nil {
		t.Fatal(err)
	}
	manager := newUpgradeManager(dir, "2.8.9", nil)
	manager.execTimeout = 10 * time.Second
	if err := manager.retryVersionCheck(context.Background(), path, testAgentVersion); err != nil {
		t.Fatalf("retry check failed: %s", err.code)
	}
	if err := os.WriteFile(path, []byte("not an executable"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := manager.retryVersionCheck(context.Background(), path, testAgentVersion); err == nil || err.code != upgradeErrorPermissionDenied {
		t.Fatalf("expected permission_denied, got %v", err)
	}
}
