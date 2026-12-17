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

func dirEntryNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}

func TestInstallNewBinaryReplaceFailureLeavesNoPrev(t *testing.T) {
	dir, target := createInstallLayout(t, "old-binary")
	manager := newUpgradeManager(dir, "2.8.9", nil)
	tempDir, err := createUpgradeTempDir(dir)
	if err != nil {
		t.Fatal(err.code)
	}
	defer os.RemoveAll(tempDir)
	missingNew := filepath.Join(tempDir, agentBinaryName)

	installErr := manager.installNewBinary(tempDir, missingNew)
	if installErr == nil || installErr.code != upgradeErrorReplaceFailed {
		t.Fatalf("install error = %v", installErr)
	}
	if data := readFileString(t, target); data != "old-binary" {
		t.Fatalf("target = %q", data)
	}
	info, statErr := os.Stat(target)
	if statErr != nil {
		t.Fatal(statErr)
	}
	if info.Mode().Perm() != 0o755 {
		t.Fatalf("target mode = %o", info.Mode().Perm())
	}
	prevPath := filepath.Join(dir, previousBinaryName)
	if _, statErr := os.Stat(prevPath); !os.IsNotExist(statErr) {
		t.Fatalf("prev must not be created: %v", statErr)
	}
	if names := dirEntryNames(t, tempDir); len(names) != 0 {
		t.Fatalf("temp dir residue: %v", names)
	}
	if removeErr := os.RemoveAll(tempDir); removeErr != nil {
		t.Fatal(removeErr)
	}
	names := dirEntryNames(t, dir)
	if len(names) != 1 || names[0] != agentBinaryName {
		t.Fatalf("unexpected residue: %v", names)
	}
}

func TestInstallNewBinaryReplaceFailureKeepsExistingPrev(t *testing.T) {
	dir, target := createInstallLayout(t, "old-binary")
	prevPath := filepath.Join(dir, previousBinaryName)
	if err := os.WriteFile(prevPath, []byte("older-prev"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(prevPath, 0o700); err != nil {
		t.Fatal(err)
	}
	manager := newUpgradeManager(dir, "2.8.9", nil)
	tempDir, err := createUpgradeTempDir(dir)
	if err != nil {
		t.Fatal(err.code)
	}
	defer os.RemoveAll(tempDir)

	installErr := manager.installNewBinary(tempDir, filepath.Join(tempDir, agentBinaryName))
	if installErr == nil || installErr.code != upgradeErrorReplaceFailed {
		t.Fatalf("install error = %v", installErr)
	}
	if data := readFileString(t, target); data != "old-binary" {
		t.Fatalf("target = %q", data)
	}
	if data := readFileString(t, prevPath); data != "older-prev" {
		t.Fatalf("existing prev changed: %q", data)
	}
	prevInfo, statErr := os.Stat(prevPath)
	if statErr != nil {
		t.Fatal(statErr)
	}
	if prevInfo.Mode().Perm() != 0o700 {
		t.Fatalf("prev mode = %o", prevInfo.Mode().Perm())
	}
	if names := dirEntryNames(t, tempDir); len(names) != 0 {
		t.Fatalf("temp dir residue: %v", names)
	}
	if removeErr := os.RemoveAll(tempDir); removeErr != nil {
		t.Fatal(removeErr)
	}
	names := dirEntryNames(t, dir)
	if len(names) != 2 {
		t.Fatalf("unexpected residue: %v", names)
	}
}

func TestInstallNewBinaryPrevPublishFailureRollsBack(t *testing.T) {
	dir, target := createInstallLayout(t, "old-binary")
	prevPath := filepath.Join(dir, previousBinaryName)
	if err := os.Mkdir(prevPath, 0o700); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(prevPath, "keep")
	if err := os.WriteFile(marker, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	manager := newUpgradeManager(dir, "2.8.9", nil)
	tempDir, err := createUpgradeTempDir(dir)
	if err != nil {
		t.Fatal(err.code)
	}
	defer os.RemoveAll(tempDir)
	newPath := filepath.Join(tempDir, agentBinaryName)
	if err := os.WriteFile(newPath, []byte("new-binary"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(newPath, 0o755); err != nil {
		t.Fatal(err)
	}

	installErr := manager.installNewBinary(tempDir, newPath)
	if installErr == nil || installErr.code != upgradeErrorReplaceFailed {
		t.Fatalf("install error = %v", installErr)
	}
	if data := readFileString(t, target); data != "old-binary" {
		t.Fatalf("rollback target = %q", data)
	}
	targetInfo, statErr := os.Stat(target)
	if statErr != nil {
		t.Fatal(statErr)
	}
	if targetInfo.Mode().Perm() != 0o755 {
		t.Fatalf("rollback target mode = %o", targetInfo.Mode().Perm())
	}
	if data := readFileString(t, marker); data != "keep" {
		t.Fatalf("existing prev dir changed: %q", data)
	}
	if names := dirEntryNames(t, tempDir); len(names) != 0 {
		t.Fatalf("temp dir residue: %v", names)
	}
}
