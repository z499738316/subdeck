package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/tls"
	"crypto/x509"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func newDownloadTestManager(t *testing.T, server *httptest.Server) (*UpgradeManager, string) {
	t.Helper()
	manager := newUpgradeManager(t.TempDir(), "2.8.9", nil)
	if server != nil {
		pool := x509.NewCertPool()
		pool.AddCert(server.Certificate())
		manager.tlsRootCAs = pool
	}
	return manager, filepath.Join(t.TempDir(), "agent-download")
}

func TestUpgradeHTTPClientHardening(t *testing.T) {
	client := newUpgradeHTTPClient(10*time.Second, 120*time.Second, nil)
	transport, ok := client.Transport.(*http.Transport)
	if !ok {
		t.Fatal("unexpected transport")
	}
	if transport.Proxy != nil {
		t.Fatal("proxy must be disabled")
	}
	if !transport.DisableCompression {
		t.Fatal("compression must be disabled")
	}
	if transport.TLSClientConfig == nil || transport.TLSClientConfig.InsecureSkipVerify {
		t.Fatal("TLS verification must be enabled")
	}
	if transport.TLSClientConfig.MinVersion != tls.VersionTLS12 {
		t.Fatal("TLS minimum version must be 1.2")
	}
}

func TestUpgradeDownloadSuccess(t *testing.T) {
	var method, encoding string
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method = r.Method
		encoding = r.Header.Get("Accept-Encoding")
		_, _ = w.Write([]byte("payload"))
	}))
	defer server.Close()
	manager, filePath := newDownloadTestManager(t, server)

	size, digest, err := manager.download(context.Background(), server.URL+"/asset", filePath)
	if err != nil {
		t.Fatalf("download failed: %s", err.code)
	}
	if size != int64(len("payload")) {
		t.Fatalf("size = %d", size)
	}
	if !hashMatches(digest, "239f59ed55e737c77147cf55ad0c1b030b6d7ee748a7426952f9b852d5a935e5") {
		t.Fatal("unexpected sha256")
	}
	if method != http.MethodGet || encoding != "identity" {
		t.Fatalf("method=%q encoding=%q", method, encoding)
	}
	info, statErr := os.Stat(filePath)
	if statErr != nil {
		t.Fatal(statErr)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %o", info.Mode().Perm())
	}
}

func TestUpgradeDownloadRejectsUntrustedTLS(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("payload"))
	}))
	defer server.Close()
	manager := newUpgradeManager(t.TempDir(), "2.8.9", nil)
	filePath := filepath.Join(t.TempDir(), "agent-download")

	_, _, err := manager.download(context.Background(), server.URL+"/asset", filePath)
	if err == nil || err.code != upgradeErrorDownloadFailed {
		t.Fatalf("expected download_failed, got %v", err)
	}
	if _, statErr := os.Stat(filePath); !os.IsNotExist(statErr) {
		t.Fatal("partial file must be removed")
	}
}

func TestUpgradeDownloadRejectsRedirect(t *testing.T) {
	var targetHits int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/asset" {
			http.Redirect(w, r, "/target", http.StatusFound)
			return
		}
		atomic.AddInt32(&targetHits, 1)
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	manager, filePath := newDownloadTestManager(t, server)

	_, _, err := manager.download(context.Background(), server.URL+"/asset", filePath)
	if err == nil || err.code != upgradeErrorDownloadFailed {
		t.Fatalf("expected download_failed, got %v", err)
	}
	if atomic.LoadInt32(&targetHits) != 0 {
		t.Fatal("redirect target must not be requested")
	}
}

func TestUpgradeDownloadIgnoresProxyEnvironment(t *testing.T) {
	var proxyHits int32
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&proxyHits, 1)
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer proxy.Close()
	t.Setenv("HTTP_PROXY", proxy.URL)
	t.Setenv("HTTPS_PROXY", proxy.URL)
	t.Setenv("http_proxy", proxy.URL)
	t.Setenv("https_proxy", proxy.URL)

	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("payload"))
	}))
	defer server.Close()
	manager, filePath := newDownloadTestManager(t, server)

	if _, _, err := manager.download(context.Background(), server.URL+"/asset", filePath); err != nil {
		t.Fatalf("download failed: %s", err.code)
	}
	if atomic.LoadInt32(&proxyHits) != 0 {
		t.Fatal("proxy environment must be ignored")
	}
}

func TestUpgradeDownloadRejectsBadStatus(t *testing.T) {
	for _, status := range []int{http.StatusCreated, http.StatusNoContent, http.StatusPartialContent, http.StatusInternalServerError, http.StatusServiceUnavailable} {
		status := status
		t.Run(http.StatusText(status), func(t *testing.T) {
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(status)
			}))
			defer server.Close()
			manager, filePath := newDownloadTestManager(t, server)
			_, _, err := manager.download(context.Background(), server.URL+"/asset", filePath)
			if err == nil || err.code != upgradeErrorDownloadFailed {
				t.Fatalf("%d: expected download_failed, got %v", status, err)
			}
		})
	}
}

func TestUpgradeDownloadRejectsCompressed(t *testing.T) {
	var compressed bytes.Buffer
	writer := gzip.NewWriter(&compressed)
	_, _ = writer.Write([]byte("payload"))
	_ = writer.Close()
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Encoding", "gzip")
		_, _ = w.Write(compressed.Bytes())
	}))
	defer server.Close()
	manager, filePath := newDownloadTestManager(t, server)

	_, _, err := manager.download(context.Background(), server.URL+"/asset", filePath)
	if err == nil || err.code != upgradeErrorDownloadFailed {
		t.Fatalf("expected download_failed, got %v", err)
	}
}

func TestUpgradeDownloadRejectsTruncated(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "100")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("short"))
	}))
	defer server.Close()
	manager, filePath := newDownloadTestManager(t, server)

	_, _, err := manager.download(context.Background(), server.URL+"/asset", filePath)
	if err == nil || err.code != upgradeErrorDownloadFailed {
		t.Fatalf("expected download_failed, got %v", err)
	}
	if _, statErr := os.Stat(filePath); !os.IsNotExist(statErr) {
		t.Fatal("partial file must be removed")
	}
}

func TestUpgradeDownloadRejectsOversize(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(bytes.Repeat([]byte("x"), 4096))
	}))
	defer server.Close()
	manager, filePath := newDownloadTestManager(t, server)
	manager.maxDownloadBytes = 1024

	_, _, err := manager.download(context.Background(), server.URL+"/asset", filePath)
	if err == nil || err.code != upgradeErrorSizeExceeded {
		t.Fatalf("expected size_exceeded, got %v", err)
	}
	if _, statErr := os.Stat(filePath); !os.IsNotExist(statErr) {
		t.Fatal("partial file must be removed")
	}
}

func TestUpgradeDownloadTimeout(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(2 * time.Second):
		}
	}))
	defer server.Close()
	manager, filePath := newDownloadTestManager(t, server)
	manager.downloadTimeout = 50 * time.Millisecond

	start := time.Now()
	_, _, err := manager.download(context.Background(), server.URL+"/asset", filePath)
	if err == nil || err.code != upgradeErrorTimeout {
		t.Fatalf("expected timeout, got %v", err)
	}
	if time.Since(start) > 2*time.Second {
		t.Fatal("timeout was not enforced")
	}
}

func TestUpgradeDownloadDefaults(t *testing.T) {
	if upgradeMaxDownloadBytes != 32<<20 {
		t.Fatalf("max bytes = %d", upgradeMaxDownloadBytes)
	}
	if upgradeDialTimeout != 10*time.Second || upgradeDownloadTimeout != 120*time.Second {
		t.Fatal("unexpected timeout defaults")
	}
	manager := newUpgradeManager(t.TempDir(), "2.8.9", nil)
	if manager.maxDownloadBytes != 32<<20 || manager.dialTimeout != 10*time.Second ||
		manager.downloadTimeout != 120*time.Second || manager.execTimeout != 10*time.Second {
		t.Fatal("manager defaults drifted")
	}
}
