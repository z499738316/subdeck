package main

import (
	"context"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func newCycleCollector() *Collector {
	return &Collector{
		procRoot:   "testdata/proc",
		sysRoot:    "testdata/sys",
		diskPath:   "/",
		pingTarget: "223.5.5.5",
		version:    "2.8.9",
		sleep:      func(time.Duration) {},
		now:        func() time.Time { return time.Unix(1700000000, 0) },
		probe:      func(string) *ProbeResult { return nil },
	}
}

func TestRunReportCycleKeepsReportCodeOnUpgradeFailure(t *testing.T) {
	arch, ok := upgradeArchName(runtime.GOARCH)
	if !ok {
		t.Skip("unsupported test architecture")
	}
	body := `{"ok":true,"upgrade":{"version":"2.9.0","url":"https://evil.example.com/deck/api/host/agent/2.9.0/` + arch + `","sha256":"` +
		"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" +
		`","arch":"` + arch + `","signature":"c2lnbmF0dXJl"}}`
	server := newUpgradeReportServer(t, http.StatusOK, body)
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
	manager := newUpgradeManager(t.TempDir(), "2.8.9", nil)
	logger := log.New(io.Discard, "", 0)

	code, attempted := runReportCycle(context.Background(), newCycleCollector(), reporter, manager, &Config{BaseURL: server.URL}, logger)
	if code != exitOK {
		t.Fatalf("code = %d", code)
	}
	if !attempted {
		t.Fatal("expected upgrade attempt")
	}
	state, corrupted := manager.loadState()
	if corrupted || state.Result != "failed" || state.Error != upgradeErrorOriginInvalid {
		t.Fatalf("state = %#v corrupted=%v", state, corrupted)
	}
}

func TestRunReportCycleNoUpgrade(t *testing.T) {
	server := newUpgradeReportServer(t, http.StatusOK, `{"ok":true}`)
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
	manager := newUpgradeManager(t.TempDir(), "2.8.9", nil)
	logger := log.New(io.Discard, "", 0)

	code, attempted := runReportCycle(context.Background(), newCycleCollector(), reporter, manager, &Config{BaseURL: server.URL}, logger)
	if code != exitOK || attempted {
		t.Fatalf("code=%d attempted=%v", code, attempted)
	}
	if _, err := os.Stat(manager.statePath); !os.IsNotExist(err) {
		t.Fatal("no upgrade state expected")
	}
}

func TestRunReportCycleUnauthorizedKeepsCode(t *testing.T) {
	server := newUpgradeReportServer(t, http.StatusUnauthorized, `{"error":"unauthorized"}`)
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
	manager := newUpgradeManager(t.TempDir(), "2.8.9", nil)
	logger := log.New(io.Discard, "", 0)

	code, attempted := runReportCycle(context.Background(), newCycleCollector(), reporter, manager, &Config{BaseURL: server.URL}, logger)
	if code != exitUnauthorized || attempted {
		t.Fatalf("code=%d attempted=%v", code, attempted)
	}
}

func TestReportOnceReturnsOKWhenUpgradeFails(t *testing.T) {
	arch, ok := upgradeArchName(runtime.GOARCH)
	if !ok {
		t.Skip("unsupported test architecture")
	}
	body := `{"ok":true,"upgrade":{"version":"2.9.0","url":"https://evil.example.com/deck/api/host/agent/2.9.0/` + arch + `","sha256":"` +
		"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" +
		`","arch":"` + arch + `","signature":"c2lnbmF0dXJl"}}`
	server := newUpgradeReportServer(t, http.StatusOK, body)
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
	manager := newUpgradeManager(t.TempDir(), "2.8.9", nil)
	logger := log.New(io.Discard, "", 0)

	if code := reportOnce(newCycleCollector(), reporter, manager, &Config{BaseURL: server.URL}, logger); code != exitOK {
		t.Fatalf("code = %d", code)
	}
}

func TestRunReportCycleStateUnwritableStillReports(t *testing.T) {
	arch, ok := upgradeArchName(runtime.GOARCH)
	if !ok {
		t.Skip("unsupported test architecture")
	}
	body := `{"ok":true,"upgrade":{"version":"2.9.0","url":"https://deck.example.com/deck/api/host/agent/2.9.0/` + arch + `","sha256":"` +
		"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" +
		`","arch":"` + arch + `","signature":"c2lnbmF0dXJl"}}`
	server := newUpgradeReportServer(t, http.StatusOK, body)
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
	manager := newUpgradeManager(filepath.Join(t.TempDir(), "missing"), "2.8.9", nil)
	logger := log.New(io.Discard, "", 0)

	code, attempted := runReportCycle(context.Background(), newCycleCollector(), reporter, manager, &Config{BaseURL: server.URL}, logger)
	if code != exitOK || attempted {
		t.Fatalf("code=%d attempted=%v", code, attempted)
	}
}

func TestRunLoopExitsAfterUpgradeAttempt(t *testing.T) {
	arch, ok := upgradeArchName(runtime.GOARCH)
	if !ok {
		t.Skip("unsupported test architecture")
	}
	body := `{"ok":true,"upgrade":{"version":"2.9.0","url":"https://deck.example.com/deck/api/host/agent/2.9.0/` + arch + `","sha256":"` +
		"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" +
		`","arch":"` + arch + `","signature":"c2lnbmF0dXJl"}}`
	server := newUpgradeReportServer(t, http.StatusOK, body)
	config := &Config{BaseURL: server.URL, Token: "test-secret-value", IntervalSeconds: 1, PingTarget: defaultPingTarget}
	reporter := NewReporter(config, "2.8.9")
	manager := newUpgradeManager(t.TempDir(), "2.8.9", nil)
	logger := log.New(io.Discard, "", 0)

	start := time.Now()
	code := runLoop(newCycleCollector(), reporter, manager, config, logger)
	if code != exitOK {
		t.Fatalf("code = %d", code)
	}
	if time.Since(start) > 2*time.Second {
		t.Fatal("loop did not exit after upgrade attempt")
	}
}
