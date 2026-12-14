package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseConfigFormats(t *testing.T) {
	for _, name := range []string{"config/keyvalue.conf", "config/config.json"} {
		path := filepath.Join("testdata", name)
		config, err := LoadConfig(path)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if config.BaseURL != "https://subdeck.example.com/deck" {
			t.Fatalf("%s: base = %q", name, config.BaseURL)
		}
		if config.Interval() != 60 {
			t.Fatalf("%s: interval = %d", name, config.Interval())
		}
		if config.PingTarget != defaultPingTarget {
			t.Fatalf("%s: ping = %q", name, config.PingTarget)
		}
	}
}

func TestParseConfigDefaults(t *testing.T) {
	config, err := ParseConfig([]byte("base=https://example.com\ntoken=secret-value\n"))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if config.Interval() != defaultIntervalSeconds {
		t.Fatalf("interval = %d", config.Interval())
	}
	if config.PingTarget != defaultPingTarget {
		t.Fatalf("ping = %q", config.PingTarget)
	}
	if config.BaseURL != "https://example.com" {
		t.Fatalf("base = %q", config.BaseURL)
	}
}

func TestParseConfigRejectsBadInput(t *testing.T) {
	base := "base=https://example.com\ntoken=secret-value\n"
	cases := map[string]string{
		"empty":            "",
		"missing token":    "base=https://example.com\n",
		"missing base":     "token=secret-value\n",
		"ftp base":         "base=ftp://example.com\ntoken=secret-value\n",
		"userinfo":         "base=https://user:pass@example.com\ntoken=secret-value\n",
		"query":            "base=https://example.com/?a=1\ntoken=secret-value\n",
		"fragment":         "base=https://example.com/#x\ntoken=secret-value\n",
		"control":          "base=https://example.com/\ntoken=sec\x00ret\n",
		"space token":      "base=https://example.com\ntoken=sec ret\n",
		"bad interval":     base + "interval=abc\n",
		"interval too big": base + "interval=4000\n",
		"unknown field":    base + "extra=1\n",
		"ping url":         base + "ping_target=https://1.1.1.1\n",
		"ping port":        base + "ping_target=example.com:80\n",
		"ping path":        base + "ping_target=1.1.1.1/ping\n",
		"bad json":         `{"base":`,
		"json token num":   `{"base":"https://example.com","token":42}`,
	}
	for name, input := range cases {
		if _, err := ParseConfig([]byte(input)); err == nil {
			t.Fatalf("%s: expected error", name)
		}
	}
}

func TestParseConfigPingTargets(t *testing.T) {
	publicV6 := "2400:3200" + "::1"
	ulaV6 := "fd" + "00::1"
	for _, target := range []string{"223.5.5.5", publicV6, "::1", "router.example.com", ulaV6} {
		input := "base=https://example.com\ntoken=secret-value\nping_target=" + target + "\n"
		config, err := ParseConfig([]byte(input))
		if err != nil {
			t.Fatalf("%s: %v", target, err)
		}
		if config.PingTarget != target {
			t.Fatalf("%s: got %q", target, config.PingTarget)
		}
	}
}

func TestLoadConfigMissingFile(t *testing.T) {
	if _, err := LoadConfig(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Fatal("expected error")
	}
}

func TestLoadConfigRejectsOversizedFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config")
	if err := os.WriteFile(path, []byte(strings.Repeat("a", maxConfigBytes+1)), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadConfig(path); err == nil {
		t.Fatal("expected error")
	}
}

func TestValidateToken(t *testing.T) {
	if err := validateToken("secret-value"); err != nil {
		t.Fatalf("unexpected: %v", err)
	}
	for _, token := range []string{"", "with space", "with\nnewline", strings.Repeat("a", 257), "quote\"x"} {
		if err := validateToken(token); err == nil {
			t.Fatalf("expected error for %q", token)
		}
	}
}
