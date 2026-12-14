package main

import (
	"strings"
	"testing"
)

func TestParseAgentVersionValid(t *testing.T) {
	cases := map[string]agentVersion{
		"0.0.0":    {major: 0, minor: 0, patch: 0},
		"2.9.0":    {major: 2, minor: 9, patch: 0},
		"10.20.30": {major: 10, minor: 20, patch: 30},
	}
	for value, expected := range cases {
		parsed, ok := parseAgentVersion(value)
		if !ok {
			t.Fatalf("%q: expected valid", value)
		}
		if parsed != expected {
			t.Fatalf("%q: got %#v", value, parsed)
		}
	}
}

func TestParseAgentVersionInvalid(t *testing.T) {
	values := []string{
		"", "dev", "2", "2.9", "2.9.0." + "1", "v2.9.0", "2..0", ".2.9",
		"2.9.0.", " 2.9.0", "2.9.0 ", "2.9.0\n", "2.9.0x", "2.9.-1",
		"2.9.+1", "2.9.0-beta", "۲.9.0", "02.9.0", "2.09.0", "2.9.00",
		strings.Repeat("9", 20) + ".0.0", strings.Repeat("9", 100) + ".0.0",
	}
	for _, value := range values {
		if _, ok := parseAgentVersion(value); ok {
			t.Fatalf("%q: expected invalid", value)
		}
	}
}

func TestCompareAgentVersions(t *testing.T) {
	cases := []struct {
		left, right string
		expected    int
	}{
		{"2.9.0", "2.9.0", 0},
		{"2.10.0", "2.9.0", 1},
		{"2.9.0", "2.10.0", -1},
		{"3.0.0", "2.99.99", 1},
		{"2.9.1", "2.9.0", 1},
	}
	for _, testCase := range cases {
		left, leftOK := parseAgentVersion(testCase.left)
		right, rightOK := parseAgentVersion(testCase.right)
		if !leftOK || !rightOK {
			t.Fatalf("parse failed: %q %q", testCase.left, testCase.right)
		}
		if got := compareAgentVersions(left, right); got != testCase.expected {
			t.Fatalf("%s vs %s = %d", testCase.left, testCase.right, got)
		}
	}
}

func TestSameVersionString(t *testing.T) {
	if !sameVersionString("2.9.0", "2.9.0") {
		t.Fatal("same versions must match")
	}
	if sameVersionString("2.9.0", "2.9.1") {
		t.Fatal("different versions must not match")
	}
	if sameVersionString("02.9.0", "2.9.0") {
		t.Fatal("invalid versions fall back to string comparison")
	}
	if !sameVersionString("dev", "dev") {
		t.Fatal("invalid versions fall back to string comparison")
	}
	if sameVersionString("dev", "dev2") {
		t.Fatal("different invalid versions must not match")
	}
}
