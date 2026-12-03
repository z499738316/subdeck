package main

import (
	"os"
	"path/filepath"
	"testing"
)

func writeTestFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestDetectVirtDockerMarker(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, ".dockerenv"), "")
	if got := detectVirt(root, filepath.Join(root, "proc"), filepath.Join(root, "sys")); got != "docker" {
		t.Fatalf("got %q", got)
	}
}

func TestDetectVirtCgroups(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "proc", "1", "cgroup"), "12:pids:/docker/abc123\n")
	if got := detectVirt(root, filepath.Join(root, "proc"), filepath.Join(root, "sys")); got != "docker" {
		t.Fatalf("got %q", got)
	}

	lxcRoot := t.TempDir()
	writeTestFile(t, filepath.Join(lxcRoot, "proc", "1", "cgroup"), "10:cpuset:/lxc/demo\n")
	if got := detectVirt(lxcRoot, filepath.Join(lxcRoot, "proc"), filepath.Join(lxcRoot, "sys")); got != "lxc" {
		t.Fatalf("got %q", got)
	}
}

func TestDetectVirtHypervisorFlag(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "proc", "cpuinfo"), "processor\t: 0\nflags\t\t: fpu vme hypervisor\n")
	if got := detectVirt(root, filepath.Join(root, "proc"), filepath.Join(root, "sys")); got != "kvm" {
		t.Fatalf("got %q", got)
	}
}

func TestDetectVirtDMI(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "sys", "class", "dmi", "id", "sys_vendor"), "QEMU\n")
	writeTestFile(t, filepath.Join(root, "proc", "cpuinfo"), "processor\t: 0\n")
	if got := detectVirt(root, filepath.Join(root, "proc"), filepath.Join(root, "sys")); got != "kvm" {
		t.Fatalf("got %q", got)
	}
}

func TestDetectVirtPhysicalAndUnknown(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "proc", "cpuinfo"), "processor\t: 0\n")
	writeTestFile(t, filepath.Join(root, "proc", "1", "cgroup"), "0::/init.scope\n")
	writeTestFile(t, filepath.Join(root, "sys", "class", "dmi", "id", "sys_vendor"), "Dell Inc.\n")
	writeTestFile(t, filepath.Join(root, "sys", "class", "dmi", "id", "product_name"), "PowerEdge\n")
	if got := detectVirt(root, filepath.Join(root, "proc"), filepath.Join(root, "sys")); got != "physical" {
		t.Fatalf("got %q", got)
	}
	empty := t.TempDir()
	if got := detectVirt(empty, filepath.Join(empty, "proc"), filepath.Join(empty, "sys")); got != "unknown" {
		t.Fatalf("got %q", got)
	}
}
