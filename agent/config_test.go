package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeTempConfig(t *testing.T, data []byte, mode os.FileMode) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "config")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, mode); err != nil {
		t.Fatal(err)
	}
	return path
}

// loadConfigForTest 在 root 环境直接走 LoadConfig；非 root 环境仅注入属主期望，
// 其余权限/符号链接/HTTPS 校验仍走同一份生产代码。
func loadConfigForTest(t *testing.T, path string) (*Config, error) {
	t.Helper()
	if os.Geteuid() == 0 {
		return LoadConfig(path)
	}
	return loadConfig(path, uint32(os.Geteuid()))
}

func TestParseConfigFormats(t *testing.T) {
	for _, name := range []string{"config/keyvalue.conf", "config/config.json"} {
		data, err := os.ReadFile(filepath.Join("testdata", name))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		path := writeTempConfig(t, data, 0o600)
		config, err := loadConfigForTest(t, path)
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
		"http base":        "base=http://example.com\ntoken=secret-value\n",
		"ftp base":         "base=ftp://example.com\ntoken=secret-value\n",
		"other scheme":     "base=ws://example.com\ntoken=secret-value\n",
		"userinfo":         "base=https://user:pass@example.com\ntoken=secret-value\n",
		"query":            "base=https://example.com/?a=1\ntoken=secret-value\n",
		"fragment":         "base=https://example.com/#x\ntoken=secret-value\n",
		"dotdot path":      "base=https://example.com/../etc\ntoken=secret-value\n",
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

func TestValidateBaseURLOnlyAcceptsHTTPS(t *testing.T) {
	if err := validateBaseURL("https://subdeck.example.com/deck"); err != nil {
		t.Fatalf("https rejected: %v", err)
	}
	for _, value := range []string{
		"http://subdeck.example.com",
		"ftp://subdeck.example.com",
		"file:///etc/passwd",
		"ws://subdeck.example.com",
		"https://user:pass@subdeck.example.com",
		"https://subdeck.example.com/?a=1",
		"https://subdeck.example.com/#x",
		"https://subdeck.example.com/../etc",
		"https://subdeck.example.com/\n",
	} {
		if err := validateBaseURL(value); err == nil {
			t.Fatalf("expected error for %q", value)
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
	path := writeTempConfig(t, []byte(strings.Repeat("a", maxConfigBytes+1)), 0o600)
	if _, err := loadConfigForTest(t, path); err == nil || !strings.Contains(err.Error(), "过大") {
		t.Fatalf("expected oversized error, got %v", err)
	}
}

func TestLoadConfigRejectsUnsafePermissions(t *testing.T) {
	valid := []byte("base=https://subdeck.example.com/deck\ntoken=secret-value\n")
	for _, mode := range []os.FileMode{0o644, 0o640, 0o604, 0o400, 0o700, 0o666, 0o777} {
		path := writeTempConfig(t, valid, mode)
		if _, err := loadConfigForTest(t, path); err == nil || !strings.Contains(err.Error(), "权限") {
			t.Fatalf("mode %o: expected permission error, got %v", mode, err)
		}
	}
}

func TestLoadConfigRejectsSymlinkAndNonRegularFile(t *testing.T) {
	valid := []byte("base=https://subdeck.example.com/deck\ntoken=secret-value\n")
	target := writeTempConfig(t, valid, 0o600)
	link := filepath.Join(t.TempDir(), "config-link")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if _, err := loadConfigForTest(t, link); err == nil || !strings.Contains(err.Error(), "符号链接") {
		t.Fatalf("symlink: expected error, got %v", err)
	}
	if data, err := os.ReadFile(target); err != nil || string(data) != string(valid) {
		t.Fatalf("symlink target changed: %q %v", string(data), err)
	}
	dir := t.TempDir()
	if _, err := LoadConfig(dir); err == nil || !strings.Contains(err.Error(), "普通文件") {
		t.Fatalf("directory: expected error, got %v", err)
	}
}

func TestLoadConfigRejectsNonRootOwner(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("requires root to chown fixture")
	}
	valid := []byte("base=https://subdeck.example.com/deck\ntoken=secret-value\n")
	path := writeTempConfig(t, valid, 0o600)
	if err := os.Chown(path, 65534, 65534); err != nil {
		t.Skipf("cannot chown fixture: %v", err)
	}
	if _, err := LoadConfig(path); err == nil || !strings.Contains(err.Error(), "属主") {
		t.Fatalf("non-root owner: expected error, got %v", err)
	}
}

func TestLoadConfigOwnerExpectationSeam(t *testing.T) {
	valid := []byte("base=https://subdeck.example.com/deck\ntoken=secret-value\n")
	path := writeTempConfig(t, valid, 0o600)
	uid := uint32(os.Geteuid())
	if _, err := loadConfig(path, uid+1); err == nil || !strings.Contains(err.Error(), "属主") {
		t.Fatalf("owner mismatch seam: expected error, got %v", err)
	}
	if uid == 0 {
		cfg, err := LoadConfig(path)
		if err != nil {
			t.Fatalf("root 0600 config rejected: %v", err)
		}
		if cfg.BaseURL != "https://subdeck.example.com/deck" {
			t.Fatalf("base = %q", cfg.BaseURL)
		}
	} else if _, err := LoadConfig(path); err == nil || !strings.Contains(err.Error(), "属主") {
		t.Fatalf("non-root owned config must be rejected by LoadConfig, got %v", err)
	}
}

func TestLoadConfigRejectsHttpAndDoesNotLeakValues(t *testing.T) {
	token := "hk_leakchecktokenvalue000000000000000000"
	base := "http://secret-base.example.invalid/deck"
	path := writeTempConfig(t, []byte("base="+base+"\ntoken="+token+"\n"), 0o600)
	_, err := loadConfigForTest(t, path)
	if err == nil || !strings.Contains(err.Error(), "https") {
		t.Fatalf("expected https error, got %v", err)
	}
	if strings.Contains(err.Error(), token) || strings.Contains(err.Error(), base) ||
		strings.Contains(err.Error(), "secret-base") {
		t.Fatalf("error leaked config value: %v", err)
	}

	badMode := writeTempConfig(t, []byte("base="+base+"\ntoken="+token+"\n"), 0o644)
	if _, err := loadConfigForTest(t, badMode); err == nil {
		t.Fatal("expected permission error")
	} else if strings.Contains(err.Error(), token) || strings.Contains(err.Error(), base) ||
		strings.Contains(err.Error(), badMode) {
		t.Fatalf("permission error leaked value/path: %v", err)
	}

	linkTarget := writeTempConfig(t, []byte("base="+base+"\ntoken="+token+"\n"), 0o600)
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(linkTarget, link); err != nil {
		t.Fatal(err)
	}
	if _, err := loadConfigForTest(t, link); err == nil {
		t.Fatal("expected symlink error")
	} else if strings.Contains(err.Error(), token) || strings.Contains(err.Error(), base) ||
		strings.Contains(err.Error(), link) {
		t.Fatalf("symlink error leaked value/path: %v", err)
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
