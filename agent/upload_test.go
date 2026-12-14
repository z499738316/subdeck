package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func testMetrics() Metrics {
	latency := int64(15)
	loss := 33.3
	return Metrics{
		Timestamp:       1700000000,
		CPUPct:          12.5,
		Load1:           0.5,
		Load5:           0.4,
		Load15:          0.3,
		MemTotalBytes:   8000000 * 1024,
		MemUsedBytes:    3000000 * 1024,
		DiskTotalBytes:  100000 * 1024,
		DiskUsedBytes:   40000 * 1024,
		NetRxTotalBytes: 1500,
		NetTxTotalBytes: 2700,
		UptimeSeconds:   12345,
		OS:              "Debian",
		OSVersion:       "13",
		Arch:            "x86_64",
		IP:              "192.0.2.10",
		CPUCores:        4,
		Virt:            "kvm",
		LatencyMs:       &latency,
		PacketLossPct:   &loss,
	}
}

func TestReporterPayloadAndHeaders(t *testing.T) {
	var captured *http.Request
	var body []byte
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		captured = r.Clone(context.Background())
		body = make([]byte, 0)
		buffer := make([]byte, 4096)
		for {
			count, err := r.Body.Read(buffer)
			body = append(body, buffer[:count]...)
			if err != nil {
				break
			}
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()

	reporter := NewReporter(&Config{BaseURL: server.URL + "/", Token: "test-secret-value"}, "2.7.4")
	outcome := reporter.Report(context.Background(), testMetrics())
	if outcome.Err != nil || outcome.Status != http.StatusNoContent {
		t.Fatalf("outcome = %#v", outcome)
	}
	if captured.Method != http.MethodPost || captured.URL.Path != "/api/v1/host/report" {
		t.Fatalf("request = %s %s", captured.Method, captured.URL.Path)
	}
	if captured.Header.Get("Authorization") != "Bearer test-secret-value" {
		t.Fatalf("authorization = %q", captured.Header.Get("Authorization"))
	}
	if !strings.HasPrefix(captured.Header.Get("User-Agent"), "subdeck-agent/") {
		t.Fatalf("user-agent = %q", captured.Header.Get("User-Agent"))
	}
	if captured.Header.Get("Content-Type") != "application/json" {
		t.Fatalf("content-type = %q", captured.Header.Get("Content-Type"))
	}

	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatalf("payload invalid: %v", err)
	}
	expectedKeys := []string{
		"ts", "cpu_pct", "load1", "load5", "load15",
		"mem_total_bytes", "mem_used_bytes", "disk_total_bytes", "disk_used_bytes",
		"net_rx_total_bytes", "net_tx_total_bytes", "uptime_seconds",
		"os", "os_version", "arch", "ip", "agent_version", "cpu_cores", "virt",
		"latency_ms", "packet_loss_pct",
	}
	if len(payload) != len(expectedKeys) {
		t.Fatalf("payload keys = %d, body = %s", len(payload), string(body))
	}
	for _, key := range expectedKeys {
		if _, ok := payload[key]; !ok {
			t.Fatalf("missing key %s", key)
		}
	}
	for _, forbidden := range []string{"token", "host_id", "name", "expires_at", "tags"} {
		if _, ok := payload[forbidden]; ok {
			t.Fatalf("forbidden key %s", forbidden)
		}
	}
	if payload["agent_version"] != "2.7.4" || payload["virt"] != "kvm" {
		t.Fatalf("unexpected payload: %s", string(body))
	}
}

func TestReporterOmitsUnprobedFields(t *testing.T) {
	metrics := testMetrics()
	metrics.LatencyMs = nil
	metrics.PacketLossPct = nil
	payload := buildReportPayload(metrics, "2.7.4")
	data, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	if _, ok := decoded["latency_ms"]; ok {
		t.Fatal("latency_ms should be omitted")
	}
	if _, ok := decoded["packet_loss_pct"]; ok {
		t.Fatal("packet_loss_pct should be omitted")
	}
}

func TestReporterRejectsRedirects(t *testing.T) {
	var followed int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/host/report" {
			http.Redirect(w, r, "/target", http.StatusFound)
			return
		}
		atomic.AddInt32(&followed, 1)
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.7.4")
	outcome := reporter.Report(context.Background(), testMetrics())
	if outcome.Err == nil {
		t.Fatal("redirect must fail")
	}
	if atomic.LoadInt32(&followed) != 0 {
		t.Fatal("redirect target must not be requested")
	}
	if outcomeExitCode(outcome) != exitNetworkError {
		t.Fatalf("exit code = %d", outcomeExitCode(outcome))
	}
}

func TestReporterRejectsUntrustedTLS(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.7.4")
	outcome := reporter.Report(context.Background(), testMetrics())
	if outcome.Err == nil {
		t.Fatal("self-signed certificate must fail")
	}
}

func TestReporterLargeResponseIsBounded(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		chunk := make([]byte, 4096)
		for index := 0; index < 256; index++ {
			if _, err := w.Write(chunk); err != nil {
				return
			}
		}
	}))
	defer server.Close()

	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.7.4")
	start := time.Now()
	outcome := reporter.Report(context.Background(), testMetrics())
	if outcome.Err != nil || outcome.Status != http.StatusOK {
		t.Fatalf("outcome = %#v", outcome)
	}
	if time.Since(start) > 5*time.Second {
		t.Fatal("large response was not bounded")
	}
}

func TestOutcomeExitCode(t *testing.T) {
	cases := []struct {
		outcome ReportOutcome
		code    int
	}{
		{ReportOutcome{Status: 200}, exitOK},
		{ReportOutcome{Status: 204}, exitOK},
		{ReportOutcome{Status: 401}, exitUnauthorized},
		{ReportOutcome{Status: 400}, exitBadRequest},
		{ReportOutcome{Status: 409}, exitNetworkError},
		{ReportOutcome{Status: 429}, exitNetworkError},
		{ReportOutcome{Status: 500}, exitNetworkError},
		{ReportOutcome{Err: context.DeadlineExceeded}, exitNetworkError},
	}
	for _, testCase := range cases {
		if got := outcomeExitCode(testCase.outcome); got != testCase.code {
			t.Fatalf("%#v: got %d", testCase.outcome, got)
		}
	}
}
