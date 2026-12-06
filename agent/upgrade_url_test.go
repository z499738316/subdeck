package main

import (
	"net/url"
	"testing"
)

func TestValidateUpgradeURLValid(t *testing.T) {
	cases := []struct{ base, raw, version, arch string }{
		{
			"https://deck.example.com/deck",
			"https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64",
			"2.9.0", "linux-amd64",
		},
		{
			"https://deck.example.com",
			"https://deck.example.com/api/host/agent/2.9.0/linux-arm64",
			"2.9.0", "linux-arm64",
		},
		{
			"https://deck.example.com/",
			"https://deck.example.com/api/host/agent/2.9.0/linux-amd64",
			"2.9.0", "linux-amd64",
		},
		{
			"https://deck.example.com/deck/",
			"https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64",
			"2.9.0", "linux-amd64",
		},
		{
			"https://Deck.Example.com./deck",
			"https://deck.example.com:443/deck/api/host/agent/2.9.0/linux-amd64",
			"2.9.0", "linux-amd64",
		},
		{
			"https://[::1]:8443/deck",
			"https://[::1]:8443/deck/api/host/agent/2.9.0/linux-arm64",
			"2.9.0", "linux-arm64",
		},
		{
			"https://deck.example.com",
			"https://deck.example.com/api/v1/host/agent/2.9.0/linux-amd64",
			"2.9.0", "linux-amd64",
		},
		{
			"https://deck.example.com/deck",
			"https://deck.example.com/deck/api/v1/host/agent/2.9.0/linux-arm64",
			"2.9.0", "linux-arm64",
		},
	}
	for _, testCase := range cases {
		if err := validateUpgradeURL(testCase.base, testCase.raw, testCase.version, testCase.arch); err != nil {
			t.Fatalf("%s + %s: %s", testCase.base, testCase.raw, err.code)
		}
	}
}

func TestValidateUpgradeURLRejectsOrigin(t *testing.T) {
	base := "https://deck.example.com/deck"
	version := "2.9.0"
	arch := "linux-amd64"
	rawURLs := []string{
		"http://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64",
		"https://evil.example.com/deck/api/host/agent/2.9.0/linux-amd64",
		"https://deck.example.com.attacker.example/deck/api/host/agent/2.9.0/linux-amd64",
		"https://deck.example.com:444/deck/api/host/agent/2.9.0/linux-amd64",
		"https://user:pass@deck.example.com/deck/api/host/agent/2.9.0/linux-amd64",
		"https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64?x=1",
		"https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64#frag",
		"https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64?",
		"https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64#",
		"https://deck.example.com/deck/api/host/agent/../agent/2.9.0/linux-amd64",
		"https://deck.example.com/deck/api/host/agent/%2e%2e/2.9.0/linux-amd64",
		"https://deck.example.com/deck/api/host/agent/%2E/2.9.0/linux-amd64",
		"https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64%2F..",
		"https://deck.example.com/deck/api/host/agent/2.9.0\\..\\linux-amd64",
		"https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64\n",
		"https://deck.example.com/deck/api/host/agent/2.9.1/linux-amd64",
		"https://deck.example.com/deck/api/host/agent/2.9.0/linux-arm64",
		"https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64/",
		"https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64/extra",
		"https://deck.example.com/foo/api/host/agent/2.9.0/linux-amd64",
		"https://deck.example.com/deck/deck/api/host/agent/2.9.0/linux-amd64",
		"https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64%41",
		"/deck/api/host/agent/2.9.0/linux-amd64",
		"",
	}
	for _, raw := range rawURLs {
		err := validateUpgradeURL(base, raw, version, arch)
		if err == nil || err.code != upgradeErrorOriginInvalid {
			t.Fatalf("%q: expected origin_invalid, got %v", raw, err)
		}
	}
}

func TestValidateUpgradeURLRejectsBase(t *testing.T) {
	raw := "https://deck.example.com/api/host/agent/2.9.0/linux-amd64"
	bases := []string{
		"http://deck.example.com",
		"https://deck.example.com/foo",
		"https://user:pass@deck.example.com",
		"https://deck.example.com?x=1",
		"https://deck.example.com#x",
		"https://deck.example.com/deck#",
		"",
	}
	for _, base := range bases {
		err := validateUpgradeURL(base, raw, "2.9.0", "linux-amd64")
		if err == nil || err.code != upgradeErrorOriginInvalid {
			t.Fatalf("%q: expected origin_invalid, got %v", base, err)
		}
	}
}

func TestValidateUpgradeURLVersionAndArch(t *testing.T) {
	base := "https://deck.example.com/deck"
	raw := "https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64"
	if err := validateUpgradeURL(base, raw, "2.9", "linux-amd64"); err == nil || err.code != upgradeErrorVersionMismatch {
		t.Fatalf("bad version: %v", err)
	}
	if err := validateUpgradeURL(base, raw, "2.9.0", "linux-386"); err == nil || err.code != upgradeErrorArchMismatch {
		t.Fatalf("bad arch: %v", err)
	}
}

func TestNormalizedOriginEquivalent(t *testing.T) {
	cases := []struct{ left, right string }{
		{"https://Deck.Example.com./deck", "https://deck.example.com:443/deck"},
		{"https://[::1]:8443/deck", "https://[::1]:8443/deck"},
	}
	for _, testCase := range cases {
		left, err := url.Parse(testCase.left)
		if err != nil {
			t.Fatal(err)
		}
		right, err := url.Parse(testCase.right)
		if err != nil {
			t.Fatal(err)
		}
		leftOrigin, leftOK := normalizedOrigin(left)
		rightOrigin, rightOK := normalizedOrigin(right)
		if !leftOK || !rightOK || leftOrigin != rightOrigin {
			t.Fatalf("%s vs %s: %q %q", testCase.left, testCase.right, leftOrigin, rightOrigin)
		}
	}
}
