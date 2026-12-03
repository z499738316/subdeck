package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

const validUpgradeResponse = `{"ok":true,"upgrade":{"version":"2.9.0","url":"https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64","sha256":"` +
	"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" +
	`","arch":"linux-amd64","signature":"c2lnbmF0dXJl"}}`

func newUpgradeReportServer(t *testing.T, status int, body string) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(server.Close)
	return server
}

func TestReportParsesUpgradeInstruction(t *testing.T) {
	server := newUpgradeReportServer(t, http.StatusOK, validUpgradeResponse)
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
	outcome := reporter.Report(context.Background(), testMetrics())
	if outcome.Err != nil || outcome.Status != http.StatusOK {
		t.Fatalf("outcome = %#v", outcome)
	}
	if outcome.Upgrade == nil {
		t.Fatal("upgrade missing")
	}
	if outcome.Upgrade.Version != "2.9.0" || outcome.Upgrade.Arch != "linux-amd64" ||
		outcome.Upgrade.Signature != "c2lnbmF0dXJl" || outcome.Upgrade.URL == "" || len(outcome.Upgrade.SHA256) != 64 {
		t.Fatalf("upgrade = %#v", outcome.Upgrade)
	}
}

func TestReportUpgradeParseMatrix(t *testing.T) {
	bodies := []string{
		``,
		`{"ok":true}`,
		`{"ok":true,"upgrade":null}`,
		`{"ok":true,"upgrade":"x"}`,
		`{"ok":true,"upgrade":[]}`,
		`{"ok":true,"upgrade":{"version":2}}`,
		`{"ok":true,"upgrade":{"version":"2.9.0","url":3}}`,
		`{"ok":true,"upgrade":{"version":"2.9.0","sha256":null}}`,
		`{"ok":true,"upgrade":{"version":"2.9.0"} trailing`,
		`not json`,
	}
	for _, body := range bodies {
		server := newUpgradeReportServer(t, http.StatusOK, body)
		reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
		outcome := reporter.Report(context.Background(), testMetrics())
		if outcome.Err != nil || outcome.Status != http.StatusOK {
			t.Fatalf("%q: outcome = %#v", body, outcome)
		}
		if outcome.Upgrade != nil {
			t.Fatalf("%q: expected no instruction", body)
		}
	}
}

func TestReportIgnoresUpgradeOnNon200(t *testing.T) {
	for _, status := range []int{400, 401, 409, 429, 500} {
		server := newUpgradeReportServer(t, status, validUpgradeResponse)
		reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
		outcome := reporter.Report(context.Background(), testMetrics())
		if outcome.Upgrade != nil {
			t.Fatalf("%d: upgrade must be ignored", status)
		}
	}
}

func TestReportUpgradeUnknownKeysIgnored(t *testing.T) {
	body := `{"ok":true,"extra":"ignored","upgrade":{"version":"2.9.0","url":"https://deck.example.com/deck/api/host/agent/2.9.0/linux-amd64","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","arch":"linux-amd64","signature":"c2ln","unknown":true}}`
	server := newUpgradeReportServer(t, http.StatusOK, body)
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
	outcome := reporter.Report(context.Background(), testMetrics())
	if outcome.Upgrade == nil || outcome.Upgrade.Version != "2.9.0" {
		t.Fatalf("upgrade = %#v", outcome.Upgrade)
	}
}

func TestReportIncludesUpgradeResult(t *testing.T) {
	var mu sync.Mutex
	var payloads []map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]any
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Errorf("decode: %v", err)
		}
		mu.Lock()
		payloads = append(payloads, payload)
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")

	outcome := reporter.ReportWithResult(context.Background(), testMetrics(), &UpgradeResult{
		From: "2.8.9", To: "2.9.0", Status: "success",
	})
	if outcome.Err != nil || !outcome.ResultIncluded || !outcome.ResultAccepted || outcome.ResultRejected {
		t.Fatalf("outcome = %#v", outcome)
	}
	outcome = reporter.ReportWithResult(context.Background(), testMetrics(), &UpgradeResult{
		From: "2.8.9", To: "2.9.0", Status: "failed", Error: upgradeErrorHashMismatch,
	})
	if outcome.Err != nil || !outcome.ResultIncluded || !outcome.ResultAccepted {
		t.Fatalf("outcome = %#v", outcome)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(payloads) != 2 {
		t.Fatalf("payloads = %d", len(payloads))
	}
	first, ok := payloads[0]["upgrade_result"].(map[string]any)
	if !ok {
		t.Fatalf("first payload = %#v", payloads[0])
	}
	if first["from"] != "2.8.9" || first["to"] != "2.9.0" || first["status"] != "success" {
		t.Fatalf("first result = %#v", first)
	}
	if _, exists := first["error"]; exists {
		t.Fatal("success result must omit error")
	}
	second, ok := payloads[1]["upgrade_result"].(map[string]any)
	if !ok || second["status"] != "failed" || second["error"] != upgradeErrorHashMismatch {
		t.Fatalf("second result = %#v", payloads[1])
	}
}

func TestReportRejectsInvalidUpgradeResult(t *testing.T) {
	var calls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		var payload map[string]any
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Errorf("decode: %v", err)
		}
		if _, exists := payload["upgrade_result"]; exists {
			t.Error("invalid result must not be sent")
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")

	invalid := []*UpgradeResult{
		{From: "dev", To: "2.9.0", Status: "success"},
		{From: "2.8.9", To: "2.9", Status: "success"},
		{From: "2.8.9", To: "2.9.0", Status: "unknown"},
		{From: "2.8.9", To: "2.9.0", Status: "failed", Error: "raw_url"},
	}
	for _, result := range invalid {
		outcome := reporter.ReportWithResult(context.Background(), testMetrics(), result)
		if outcome.Err != nil || outcome.ResultIncluded {
			t.Fatalf("result %#v: outcome = %#v", result, outcome)
		}
	}
	if calls != len(invalid) {
		t.Fatalf("calls = %d", calls)
	}
}

func TestReportRetriesWithoutResultOn400(t *testing.T) {
	var mu sync.Mutex
	var bodies []map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]any
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Errorf("decode: %v", err)
		}
		mu.Lock()
		bodies = append(bodies, payload)
		count := len(bodies)
		mu.Unlock()
		if count == 1 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(validUpgradeResponse))
	}))
	defer server.Close()
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
	outcome := reporter.ReportWithResult(context.Background(), testMetrics(), &UpgradeResult{
		From: "2.8.9", To: "2.9.0", Status: "failed", Error: upgradeErrorHashMismatch,
	})
	if outcome.Err != nil || outcome.Status != http.StatusOK {
		t.Fatalf("outcome = %#v", outcome)
	}
	if !outcome.ResultIncluded || !outcome.ResultRejected || outcome.ResultAccepted {
		t.Fatalf("outcome flags = %#v", outcome)
	}
	if outcome.Upgrade == nil {
		t.Fatal("retry response upgrade missing")
	}
	mu.Lock()
	defer mu.Unlock()
	if len(bodies) != 2 {
		t.Fatalf("calls = %d", len(bodies))
	}
	if _, exists := bodies[0]["upgrade_result"]; !exists {
		t.Fatal("first request must carry result")
	}
	if _, exists := bodies[1]["upgrade_result"]; exists {
		t.Fatal("retry must omit result")
	}
}

func TestReportRetryOnlyOnce(t *testing.T) {
	var calls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer server.Close()
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
	outcome := reporter.ReportWithResult(context.Background(), testMetrics(), &UpgradeResult{
		From: "2.8.9", To: "2.9.0", Status: "success",
	})
	if calls != 2 {
		t.Fatalf("calls = %d", calls)
	}
	if outcome.Status != http.StatusBadRequest || !outcome.ResultRejected || !outcome.ResultIncluded {
		t.Fatalf("outcome = %#v", outcome)
	}
}

func TestReportResultRetentionStatuses(t *testing.T) {
	cases := []struct {
		status   int
		accepted bool
		rejected bool
	}{
		{http.StatusOK, true, false},
		{http.StatusUnauthorized, false, false},
		{http.StatusTooManyRequests, false, false},
		{http.StatusInternalServerError, false, false},
	}
	for _, testCase := range cases {
		server := newUpgradeReportServer(t, testCase.status, `{"ok":true}`)
		reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
		outcome := reporter.ReportWithResult(context.Background(), testMetrics(), &UpgradeResult{
			From: "2.8.9", To: "2.9.0", Status: "success",
		})
		if outcome.Status != testCase.status || !outcome.ResultIncluded ||
			outcome.ResultAccepted != testCase.accepted || outcome.ResultRejected != testCase.rejected {
			t.Fatalf("%d: outcome = %#v", testCase.status, outcome)
		}
	}
}

func TestReportWithoutResultDoesNotRetry400(t *testing.T) {
	var calls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer server.Close()
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
	outcome := reporter.Report(context.Background(), testMetrics())
	if calls != 1 || outcome.Status != http.StatusBadRequest || outcome.ResultIncluded {
		t.Fatalf("calls=%d outcome=%#v", calls, outcome)
	}
}

func TestReportResultRetryThen401DropsResult(t *testing.T) {
	var calls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if calls == 1 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer server.Close()
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
	outcome := reporter.ReportWithResult(context.Background(), testMetrics(), &UpgradeResult{
		From: "2.8.9", To: "2.9.0", Status: "success",
	})
	if calls != 2 || outcome.Status != http.StatusUnauthorized || !outcome.ResultRejected {
		t.Fatalf("calls=%d outcome=%#v", calls, outcome)
	}
}

func TestReportUpgradeBodyIsBounded(t *testing.T) {
	body := strings.Repeat("a", reportBodyLimit+1024)
	server := newUpgradeReportServer(t, http.StatusOK, body)
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.8.9")
	outcome := reporter.Report(context.Background(), testMetrics())
	if outcome.Err != nil || outcome.Status != http.StatusOK || outcome.Upgrade != nil {
		t.Fatalf("outcome = %#v", outcome)
	}
}
