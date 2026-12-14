package main

import (
	"os"
	"path/filepath"
	"testing"
)

func createInstallLayout(t *testing.T, content string) (string, string) {
	t.Helper()
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(dir, agentBinaryName)
	if err := os.WriteFile(target, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(target, 0o755); err != nil {
		t.Fatal(err)
	}
	return dir, target
}

func readFileString(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestVerifyInstallTarget(t *testing.T) {
	dir, target := createInstallLayout(t, "old")
	if err := verifyInstallTarget(dir, target); err != nil {
		t.Fatalf("standard layout rejected: %s", err.code)
	}

	if err := os.Chmod(dir, 0o775); err != nil {
		t.Fatal(err)
	}
	if err := verifyInstallTarget(dir, target); err == nil || err.code != upgradeErrorPermissionDenied {
		t.Fatalf("group-writable dir: %v", err)
	}
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}

	if err := os.Chmod(target, 0o664); err != nil {
		t.Fatal(err)
	}
	if err := verifyInstallTarget(dir, target); err == nil || err.code != upgradeErrorPermissionDenied {
		t.Fatalf("group-writable target: %v", err)
	}
}

func TestVerifyInstallTargetRejectsSymlinks(t *testing.T) {
	dir := t.TempDir()
	victim := filepath.Join(t.TempDir(), "victim")
	if err := os.WriteFile(victim, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, agentBinaryName)
	if err := os.Symlink(victim, link); err != nil {
		t.Fatal(err)
	}
	if err := verifyInstallTarget(dir, link); err == nil || err.code != upgradeErrorPermissionDenied {
		t.Fatalf("symlink target: %v", err)
	}
	if data := readFileString(t, victim); data != "keep" {
		t.Fatalf("victim changed: %q", data)
	}

	realDir := t.TempDir()
	linkDir := filepath.Join(t.TempDir(), "install")
	if err := os.Symlink(realDir, linkDir); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(realDir, agentBinaryName)
	if err := os.WriteFile(target, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := verifyInstallTarget(linkDir, target); err == nil || err.code != upgradeErrorPermissionDenied {
		t.Fatalf("symlink dir: %v", err)
	}
}

func TestVerifyInstallTargetRejectsNonRootOwner(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("requires root to chown")
	}
	dir, target := createInstallLayout(t, "old")
	if err := os.Chown(dir, 65534, 65534); err != nil {
		t.Fatal(err)
	}
	if err := os.Chown(target, 65534, 65534); err != nil {
		t.Fatal(err)
	}
	if err := verifyInstallTarget(dir, target); err == nil || err.code != upgradeErrorPermissionDenied {
		t.Fatalf("non-root owner: %v", err)
	}
}

func TestCreateUpgradeTempDirMode(t *testing.T) {
	dir, _ := createInstallLayout(t, "old")
	tempDir, err := createUpgradeTempDir(dir)
	if err != nil {
		t.Fatalf("temp dir: %s", err.code)
	}
	defer os.RemoveAll(tempDir)
	info, statErr := os.Stat(tempDir)
	if statErr != nil {
		t.Fatal(statErr)
	}
	if info.Mode().Perm() != 0o700 {
		t.Fatalf("mode = %o", info.Mode().Perm())
	}
}

func TestInstallNewBinaryKeepsPreviousGeneration(t *testing.T) {
	dir, target := createInstallLayout(t, "old-binary")
	manager := newUpgradeManager(dir, "2.8.9", nil)

	install := func(content string) {
		t.Helper()
		tempDir, err := createUpgradeTempDir(dir)
		if err != nil {
			t.Fatal(err.code)
		}
		newPath := filepath.Join(tempDir, agentBinaryName)
		if writeErr := os.WriteFile(newPath, []byte(content), 0o600); writeErr != nil {
			t.Fatal(writeErr)
		}
		if chmodErr := os.Chmod(newPath, 0o755); chmodErr != nil {
			t.Fatal(chmodErr)
		}
		if installErr := manager.installNewBinary(tempDir, newPath); installErr != nil {
			t.Fatalf("install failed: %s", installErr.code)
		}
		if removeErr := os.RemoveAll(tempDir); removeErr != nil {
			t.Fatal(removeErr)
		}
	}

	install("new-binary")
	if data := readFileString(t, target); data != "new-binary" {
		t.Fatalf("target = %q", data)
	}
	prevPath := filepath.Join(dir, previousBinaryName)
	if data := readFileString(t, prevPath); data != "old-binary" {
		t.Fatalf("prev = %q", data)
	}
	info, err := os.Stat(prevPath)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o700 {
		t.Fatalf("prev mode = %o", info.Mode().Perm())
	}

	install("newer-binary")
	if data := readFileString(t, target); data != "newer-binary" {
		t.Fatalf("target = %q", data)
	}
	if data := readFileString(t, prevPath); data != "new-binary" {
		t.Fatalf("prev generation = %q", data)
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 2 {
		names := make([]string, 0, len(entries))
		for _, entry := range entries {
			names = append(names, entry.Name())
		}
		t.Fatalf("unexpected residue: %v", names)
	}
}
