package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDetectOSFixtures(t *testing.T) {
	cases := []struct {
		root    string
		kind    osKind
		name    string
		version string
	}{
		{"debian", osKindDebian, "Debian", "13"},
		{"centos", osKindCentOS, "CentOS", "7"},
		{"openwrt", osKindOpenWrt, "OpenWrt", "24.10.0"},
		{"dsm", osKindDSM, "Synology DSM", "7.2.1"},
	}
	for _, testCase := range cases {
		info := detectOS(filepath.Join("testdata", "os", testCase.root))
		if info.Kind != testCase.kind || info.Name != testCase.name || info.Version != testCase.version {
			t.Fatalf("%s: got %#v", testCase.root, info)
		}
	}
}

func TestDetectOSUnknown(t *testing.T) {
	info := detectOS(t.TempDir())
	if info.Name != "unknown" {
		t.Fatalf("got %#v", info)
	}
}

func TestDetectOSGenericName(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "etc"), 0o755); err != nil {
		t.Fatal(err)
	}
	content := "NAME=\"Alpine Linux\"\nID=alpine\nVERSION_ID=3.20.0\n"
	if err := os.WriteFile(filepath.Join(root, "etc", "os-release"), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	info := detectOS(root)
	if info.Name != "Alpine Linux" || info.Version != "3.20.0" {
		t.Fatalf("got %#v", info)
	}
}

func TestDetectOSReleaseDataParsing(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "usr", "lib"), 0o755); err != nil {
		t.Fatal(err)
	}
	content := "ID='ubuntu'\nVERSION_ID='24.04'\n"
	if err := os.WriteFile(filepath.Join(root, "usr", "lib", "os-release"), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	info := detectOS(root)
	if info.Kind != osKindUbuntu || info.Version != "24.04" {
		t.Fatalf("got %#v", info)
	}
}

func TestArchName(t *testing.T) {
	if archName("amd64") != "x86_64" || archName("arm64") != "aarch64" || archName("386") != "386" {
		t.Fatal("arch mapping mismatch")
	}
}
