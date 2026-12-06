package main

import (
	"bytes"
	"context"
	"crypto/x509"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestExtractServerMessagePriorityAndSanitize(t *testing.T) {
	cases := []struct {
		name string
		body string
		want string
	}{
		{"error.message", `{"error":{"message":"主机凭据无效"}}`, "主机凭据无效"},
		{"error string", `{"error":"plain error"}`, "plain error"},
		{"top message", `{"message":"top message"}`, "top message"},
		{"error.message non-string falls back", `{"error":{"message":123},"message":"fallback"}`, "fallback"},
		{"error object without message falls back", `{"error":{"code":"x"},"message":"fallback"}`, "fallback"},
		{"non-string error falls back", `{"error":123,"message":"fallback"}`, "fallback"},
		{"html ignored", `<html><body>bad gateway</body></html>`, ""},
		{"plain text ignored", `upstream unavailable`, ""},
		{"empty message", `{"error":{"message":""}}`, ""},
		{"newlines and controls collapse", `{"error":{"message":"a\nb\tc\u0000d"}}`, "a b c d"},
		{"bidi and zero width replaced", `{"error":{"message":"a‮b​c⁦d⁩e"}}`, "a b c d e"},
		{"line separators collapse", `{"error":{"message":"a b c"}}`, "a b c"},
		{"esc stripped", `{"error":{"message":"a\u001b[31mb"}}`, "a [31mb"},
		{"token redacted", `{"error":{"message":"bad token test-secret-value here"}}`, "bad token *** here"},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if got := extractServerMessage([]byte(testCase.body), "test-secret-value"); got != testCase.want {
				t.Fatalf("message = %q, want %q", got, testCase.want)
			}
		})
	}

	long := strings.Repeat("错", 250)
	got := extractServerMessage([]byte(`{"error":{"message":"`+long+`"}}`), "")
	runes := []rune(got)
	if len(runes) != reportMessageLimit {
		t.Fatalf("long message runes = %d", len(runes))
	}
	if !strings.HasSuffix(got, "…") {
		t.Fatal("truncated message must end with ellipsis")
	}
}

func TestReportFailureLineMapping(t *testing.T) {
	cases := []struct {
		outcome ReportOutcome
		want    string
	}{
		{
			ReportOutcome{Status: 401, Message: "主机凭据无效"},
			"report failed: HTTP 401 token 无效或已轮换：主机凭据无效",
		},
		{
			ReportOutcome{Status: 400, Message: "采样时间戳超出允许窗口"},
			"report failed: HTTP 400 载荷无效或时钟偏差：采样时间戳超出允许窗口",
		},
		{
			ReportOutcome{Status: 409, Message: "采样时间戳重复或乱序"},
			"report failed: HTTP 409 采样时间戳重复或乱序：采样时间戳重复或乱序",
		},
		{
			ReportOutcome{Status: 429, Message: "上报过于频繁，请按 60 秒周期上报"},
			"report failed: HTTP 429 上报过于频繁（约 60 秒周期，稍后重试）：上报过于频繁，请按 60 秒周期上报",
		},
		{
			ReportOutcome{Status: 503, Message: "服务暂不可用"},
			"report failed: HTTP 503 服务暂不可用：服务暂不可用",
		},
		{
			ReportOutcome{Status: 415},
			"report failed: HTTP 415 未预期响应",
		},
		{
			ReportOutcome{Err: context.DeadlineExceeded},
			"report failed: network error：timeout",
		},
		{
			ReportOutcome{Err: errRedirectNotAllowed},
			"report failed: network error：redirect",
		},
		{
			ReportOutcome{Err: &net.OpError{Op: "dial", Net: "tcp", Err: context.DeadlineExceeded}},
			"report failed: network error：timeout",
		},
		{
			ReportOutcome{Err: x509.UnknownAuthorityError{}},
			"report failed: network error：tls",
		},
		{
			ReportOutcome{Err: &net.OpError{Op: "dial", Net: "tcp", Err: &net.DNSError{IsNotFound: true}}},
			"report failed: network error：connection",
		},
	}
	for _, testCase := range cases {
		if got := reportFailureLine(testCase.outcome); got != testCase.want {
			t.Fatalf("%#v: line = %q, want %q", testCase.outcome, got, testCase.want)
		}
	}
}

func runCycleWithServer(t *testing.T, status int, body, token string) (int, string) {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(server.Close)
	reporter := NewReporter(&Config{BaseURL: server.URL, Token: token}, "2.9.1")
	manager := newUpgradeManager(t.TempDir(), "2.9.1", nil)
	var output bytes.Buffer
	logger := log.New(&output, "", 0)
	code, _ := runReportCycle(context.Background(), newCycleCollector(), reporter, manager, &Config{BaseURL: server.URL}, logger)
	return code, output.String()
}

func TestRunReportCycleErrorOutputAndExitCodes(t *testing.T) {
	const token = "test-secret-value"
	cases := []struct {
		name   string
		status int
		body   string
		code   int
		line   string
	}{
		{"401", 401, `{"error":{"message":"主机凭据无效"}}`, exitUnauthorized, "report failed: HTTP 401 token 无效或已轮换：主机凭据无效"},
		{"400", 400, `{"error":{"message":"采样时间戳超出允许窗口"}}`, exitBadRequest, "report failed: HTTP 400 载荷无效或时钟偏差：采样时间戳超出允许窗口"},
		{"409", 409, `{"error":{"message":"采样时间戳重复或乱序"}}`, exitNetworkError, "report failed: HTTP 409 采样时间戳重复或乱序：采样时间戳重复或乱序"},
		{"429", 429, `{"error":{"message":"上报过于频繁，请按 60 秒周期上报"}}`, exitNetworkError, "report failed: HTTP 429 上报过于频繁（约 60 秒周期，稍后重试）：上报过于频繁，请按 60 秒周期上报"},
		{"503", 503, `{"error":{"message":"服务暂不可用"}}`, exitNetworkError, "report failed: HTTP 503 服务暂不可用：服务暂不可用"},
		{"502 html", 502, `<html><body>` + strings.Repeat("x", 10000) + `</body></html>`, exitNetworkError, "report failed: HTTP 502 服务暂不可用"},
		{"400 non-json", 400, `invalid payload`, exitBadRequest, "report failed: HTTP 400 载荷无效或时钟偏差"},
		{"415", 415, `{"error":{"message":"内容类型必须是 application/json"}}`, exitNetworkError, "report failed: HTTP 415 未预期响应：内容类型必须是 application/json"},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			code, output := runCycleWithServer(t, testCase.status, testCase.body, token)
			if code != testCase.code {
				t.Fatalf("code = %d, want %d", code, testCase.code)
			}
			line := strings.TrimRight(output, "\n")
			if line != testCase.line {
				t.Fatalf("line = %q, want %q", line, testCase.line)
			}
			if strings.Count(line, "\n") != 0 {
				t.Fatal("diagnostic must be a single line")
			}
			if strings.Contains(line, token) {
				t.Fatal("diagnostic leaked token")
			}
			if strings.Contains(line, "<html>") || strings.Contains(line, "xxxx") {
				t.Fatal("diagnostic leaked response body")
			}
			if strings.Contains(line, "http://") || strings.Contains(line, "https://") {
				t.Fatal("diagnostic leaked URL")
			}
		})
	}
}

func TestRunReportCycleSuccessIsSilent(t *testing.T) {
	code, output := runCycleWithServer(t, http.StatusOK, `{"ok":true}`, "test-secret-value")
	if code != exitOK {
		t.Fatalf("code = %d", code)
	}
	if output != "" {
		t.Fatalf("success must stay silent, got %q", output)
	}
}

func TestReportNetworkErrorsSingleRequestAndNoRawDetail(t *testing.T) {
	t.Run("timeout", func(t *testing.T) {
		var calls int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			atomic.AddInt32(&calls, 1)
			time.Sleep(200 * time.Millisecond)
			w.WriteHeader(http.StatusOK)
		}))
		defer server.Close()
		reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.9.1")
		reporter.client.Timeout = 50 * time.Millisecond
		outcome := reporter.Report(context.Background(), testMetrics())
		if outcome.Err == nil {
			t.Fatal("timeout expected")
		}
		if calls != 1 {
			t.Fatalf("calls = %d", calls)
		}
		line := reportFailureLine(outcome)
		if line != "report failed: network error：timeout" {
			t.Fatalf("line = %q", line)
		}
		if strings.Contains(line, server.URL) {
			t.Fatal("diagnostic leaked URL")
		}
	})

	t.Run("connection refused", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
		base := server.URL
		server.Close()
		reporter := NewReporter(&Config{BaseURL: base, Token: "test-secret-value"}, "2.9.1")
		outcome := reporter.Report(context.Background(), testMetrics())
		if outcome.Err == nil {
			t.Fatal("connection error expected")
		}
		line := reportFailureLine(outcome)
		if line != "report failed: network error：connection" {
			t.Fatalf("line = %q", line)
		}
		if strings.Contains(line, base) || !strings.HasPrefix(line, "report failed: network error") {
			t.Fatalf("line = %q", line)
		}
	})

	t.Run("redirect is not followed", func(t *testing.T) {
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
		reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.9.1")
		outcome := reporter.Report(context.Background(), testMetrics())
		if outcome.Err == nil || followed != 0 {
			t.Fatalf("outcome = %#v followed = %d", outcome, followed)
		}
		if line := reportFailureLine(outcome); line != "report failed: network error：redirect" {
			t.Fatalf("line = %q", line)
		}
	})

	t.Run("tls", func(t *testing.T) {
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusOK)
		}))
		defer server.Close()
		reporter := NewReporter(&Config{BaseURL: server.URL, Token: "test-secret-value"}, "2.9.1")
		outcome := reporter.Report(context.Background(), testMetrics())
		if outcome.Err == nil {
			t.Fatal("tls error expected")
		}
		if line := reportFailureLine(outcome); line != "report failed: network error：tls" {
			t.Fatalf("line = %q", line)
		}
	})
}
