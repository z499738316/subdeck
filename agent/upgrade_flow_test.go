package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func flowTestArch(t *testing.T) string {
	t.Helper()
	arch, ok := upgradeArchName(runtime.GOARCH)
	if !ok {
		t.Skip("unsupported test architecture")
	}
	return arch
}

func newFlowServer(t *testing.T, data []byte, status int) (*httptest.Server, *int32) {
	t.Helper()
	var hits int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		if status != 0 {
			w.WriteHeader(status)
			return
		}
		_, _ = w.Write(data)
	}))
	t.Cleanup(server.Close)
	return server, &hits
}

func newFlowManager(t *testing.T, server *httptest.Server, dir string) *UpgradeManager {
	t.Helper()
	manager := newUpgradeManager(dir, "2.8.9", nil)
	pool := x509.NewCertPool()
	pool.AddCert(server.Certificate())
	manager.tlsRootCAs = pool
	manager.now = func() time.Time { return time.Unix(1700000000, 0) }
	return manager
}

func makeInstruction(t *testing.T, serverURL, version, arch string, data []byte, privateKey ed25519.PrivateKey, shaOverride string) *UpgradeInstruction {
	t.Helper()
	sha := shaOverride
	if sha == "" {
		digest := sha256.Sum256(data)
		sha = hex.EncodeToString(digest[:])
	}
	signature := base64.StdEncoding.EncodeToString(ed25519.Sign(privateKey, data))
	return &UpgradeInstruction{
		Version:   version,
		URL:       serverURL + "/deck/api/host/agent/" + version + "/" + arch,
		SHA256:    sha,
		Arch:      arch,
		Signature: signature,
	}
}

func readState(t *testing.T, manager *UpgradeManager) upgradeState {
	t.Helper()
	state, corrupted := manager.loadState()
	if corrupted {
		t.Fatal("state corrupted")
	}
	return state
}

func assertNoUpgradeResidue(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".upgrade-") || strings.HasPrefix(name, ".exec-") || strings.HasPrefix(name, ".prev-") {
			t.Fatalf("unexpected residue: %s", name)
		}
	}
}

func TestTryUpgradeSuccess(t *testing.T) {
	arch := flowTestArch(t)
	data := copyTestBinary(t)
	server, hits := newFlowServer(t, data, 0)
	dir, target := createInstallLayout(t, "old-binary")
	manager := newFlowManager(t, server, dir)
	publicKey, privateKey := newTestKeyPair(t)
	setEmbeddedPublicKey(t, publicKey)
	instruction := makeInstruction(t, server.URL, testAgentVersion, arch, data, privateKey, "")

	if !manager.TryUpgrade(context.Background(), &Config{BaseURL: server.URL + "/deck"}, instruction) {
		t.Fatal("expected upgrade attempt")
	}
	if atomic.LoadInt32(hits) != 1 {
		t.Fatalf("hits = %d", atomic.LoadInt32(hits))
	}
	targetData, err := os.ReadFile(target)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(targetData, data) {
		t.Fatal("target binary not replaced")
	}
	prevData, err := os.ReadFile(filepath.Join(dir, previousBinaryName))
	if err != nil {
		t.Fatal(err)
	}
	if string(prevData) != "old-binary" {
		t.Fatalf("prev = %q", string(prevData))
	}
	prevInfo, err := os.Stat(filepath.Join(dir, previousBinaryName))
	if err != nil {
		t.Fatal(err)
	}
	if prevInfo.Mode().Perm() != 0o700 {
		t.Fatalf("prev mode = %o", prevInfo.Mode().Perm())
	}
	targetInfo, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	if targetInfo.Mode().Perm() != 0o755 {
		t.Fatalf("target mode = %o", targetInfo.Mode().Perm())
	}
	assertNoUpgradeResidue(t, dir)

	state := readState(t, manager)
	if state.Result != "success" || state.TargetVersion != testAgentVersion {
		t.Fatalf("state = %#v", state)
	}
	if state.Pending == nil || state.Pending.Status != "success" || state.Pending.From != "2.8.9" || state.Pending.To != testAgentVersion {
		t.Fatalf("pending = %#v", state.Pending)
	}
	stateData, err := os.ReadFile(manager.statePath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(stateData), server.URL) {
		t.Fatal("state must not contain upgrade URL")
	}
}

func TestTryUpgradeThrottleAndTargetChange(t *testing.T) {
	arch := flowTestArch(t)
	data := copyTestBinary(t)
	server, hits := newFlowServer(t, data, 0)
	dir, _ := createInstallLayout(t, "old-binary")
	manager := newFlowManager(t, server, dir)
	publicKey, privateKey := newTestKeyPair(t)
	setEmbeddedPublicKey(t, publicKey)
	cfg := &Config{BaseURL: server.URL + "/deck"}
	instruction := makeInstruction(t, server.URL, testAgentVersion, arch, data, privateKey, "")

	if !manager.TryUpgrade(context.Background(), cfg, instruction) {
		t.Fatal("first attempt expected")
	}
	if manager.TryUpgrade(context.Background(), cfg, instruction) {
		t.Fatal("same target within 24h must be throttled")
	}
	if atomic.LoadInt32(hits) != 1 {
		t.Fatalf("hits after throttle = %d", atomic.LoadInt32(hits))
	}

	manager.now = func() time.Time { return time.Unix(1700000000, 0).Add(upgradeThrottle + time.Second) }
	if !manager.TryUpgrade(context.Background(), cfg, instruction) {
		t.Fatal("attempt after 24h expected")
	}
	if atomic.LoadInt32(hits) != 2 {
		t.Fatalf("hits after 24h = %d", atomic.LoadInt32(hits))
	}

	nextInstruction := makeInstruction(t, server.URL, "9.9.10", arch, data, privateKey, "")
	if !manager.TryUpgrade(context.Background(), cfg, nextInstruction) {
		t.Fatal("new target version expected to be attempted")
	}
	if atomic.LoadInt32(hits) != 3 {
		t.Fatalf("hits for new target = %d", atomic.LoadInt32(hits))
	}
	state := readState(t, manager)
	if state.TargetVersion != "9.9.10" || state.Result != "failed" || state.Error != upgradeErrorExecFailed {
		t.Fatalf("state = %#v", state)
	}
	if state.Pending == nil || state.Pending.Error != upgradeErrorExecFailed {
		t.Fatalf("pending = %#v", state.Pending)
	}
}

func TestTryUpgradeValidationFailures(t *testing.T) {
	arch := flowTestArch(t)
	otherArch := "linux-arm64"
	if arch == otherArch {
		otherArch = "linux-amd64"
	}
	data := copyTestBinary(t)
	publicKey, privateKey := newTestKeyPair(t)
	setEmbeddedPublicKey(t, publicKey)

	cases := []struct {
		name    string
		version string
		arch    string
		url     func(serverURL string) string
		sha     string
		signKey ed25519.PrivateKey
		code    string
		hits    int32
	}{
		{name: "equal version", version: "2.8.9", arch: arch, code: upgradeErrorVersionMismatch, hits: 0},
		{name: "lower version", version: "2.8.8", arch: arch, code: upgradeErrorVersionMismatch, hits: 0},
		{name: "arch mismatch", version: testAgentVersion, arch: otherArch, code: upgradeErrorArchMismatch, hits: 0},
		{
			name: "external origin", version: testAgentVersion, arch: arch, code: upgradeErrorOriginInvalid, hits: 0,
			url: func(_ string) string {
				return "https://evil.example.com/deck/api/host/agent/" + testAgentVersion + "/" + arch
			},
		},
		{
			name: "http origin", version: testAgentVersion, arch: arch, code: upgradeErrorOriginInvalid, hits: 0,
			url: func(serverURL string) string {
				return strings.Replace(serverURL, "https://", "http://", 1) + "/deck/api/host/agent/" + testAgentVersion + "/" + arch
			},
		},
		{name: "hash mismatch", version: testAgentVersion, arch: arch, sha: strings.Repeat("0", 64), code: upgradeErrorHashMismatch, hits: 1},
		{name: "wrong signature key", version: testAgentVersion, arch: arch, signKey: trueKey(t), code: upgradeErrorSignatureInvalid, hits: 1},
		{name: "download failed", version: testAgentVersion, arch: arch, code: upgradeErrorDownloadFailed, hits: 1},
	}

	for _, testCase := range cases {
		testCase := testCase
		t.Run(testCase.name, func(t *testing.T) {
			status := 0
			if testCase.name == "download failed" {
				status = http.StatusInternalServerError
			}
			server, hits := newFlowServer(t, data, status)
			dir, target := createInstallLayout(t, "old-binary")
			manager := newFlowManager(t, server, dir)
			instruction := makeInstruction(t, server.URL, testCase.version, testCase.arch, data, privateKey, testCase.sha)
			if testCase.url != nil {
				instruction.URL = testCase.url(server.URL)
			}
			if testCase.signKey != nil {
				instruction.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(testCase.signKey, data))
			}
			attempted := manager.TryUpgrade(context.Background(), &Config{BaseURL: server.URL + "/deck"}, instruction)
			if !attempted {
				t.Fatal("expected attempt")
			}
			if got := atomic.LoadInt32(hits); got != testCase.hits {
				t.Fatalf("hits = %d, want %d", got, testCase.hits)
			}
			if content, err := os.ReadFile(target); err != nil || string(content) != "old-binary" {
				t.Fatalf("old binary changed: %q %v", string(content), err)
			}
			if _, err := os.Stat(filepath.Join(dir, previousBinaryName)); !os.IsNotExist(err) {
				t.Fatal("prev must not be created on failure")
			}
			state := readState(t, manager)
			if state.Result != "failed" || state.Error != testCase.code {
				t.Fatalf("state = %#v", state)
			}
			if state.Pending == nil || state.Pending.Error != testCase.code {
				t.Fatalf("pending = %#v", state.Pending)
			}
			assertNoUpgradeResidue(t, dir)
		})
	}
}

func trueKey(t *testing.T) ed25519.PrivateKey {
	t.Helper()
	_, key := newTestKeyPair(t)
	return key
}

func TestTryUpgradeExecFailureKeepsOld(t *testing.T) {
	arch := flowTestArch(t)
	data := []byte("not an executable")
	server, hits := newFlowServer(t, data, 0)
	dir, target := createInstallLayout(t, "old-binary")
	manager := newFlowManager(t, server, dir)
	publicKey, privateKey := newTestKeyPair(t)
	setEmbeddedPublicKey(t, publicKey)
	instruction := makeInstruction(t, server.URL, testAgentVersion, arch, data, privateKey, "")

	if !manager.TryUpgrade(context.Background(), &Config{BaseURL: server.URL + "/deck"}, instruction) {
		t.Fatal("expected attempt")
	}
	if atomic.LoadInt32(hits) != 1 {
		t.Fatalf("hits = %d", atomic.LoadInt32(hits))
	}
	if content := readFileString(t, target); content != "old-binary" {
		t.Fatalf("old binary changed: %q", content)
	}
	if _, err := os.Stat(filepath.Join(dir, previousBinaryName)); !os.IsNotExist(err) {
		t.Fatal("prev must not be created")
	}
	state := readState(t, manager)
	if state.Result != "failed" || state.Error != upgradeErrorExecFailed {
		t.Fatalf("state = %#v", state)
	}
}

func TestTryUpgradeOversizeKeepsOld(t *testing.T) {
	arch := flowTestArch(t)
	data := bytes.Repeat([]byte("x"), 4096)
	server, hits := newFlowServer(t, data, 0)
	dir, target := createInstallLayout(t, "old-binary")
	manager := newFlowManager(t, server, dir)
	manager.maxDownloadBytes = 1024
	publicKey, privateKey := newTestKeyPair(t)
	setEmbeddedPublicKey(t, publicKey)
	instruction := makeInstruction(t, server.URL, testAgentVersion, arch, data, privateKey, "")

	if !manager.TryUpgrade(context.Background(), &Config{BaseURL: server.URL + "/deck"}, instruction) {
		t.Fatal("expected attempt")
	}
	if atomic.LoadInt32(hits) != 1 {
		t.Fatalf("hits = %d", atomic.LoadInt32(hits))
	}
	if content := readFileString(t, target); content != "old-binary" {
		t.Fatalf("old binary changed: %q", content)
	}
	state := readState(t, manager)
	if state.Result != "failed" || state.Error != upgradeErrorSizeExceeded {
		t.Fatalf("state = %#v", state)
	}
}

func TestTryUpgradeRejectsUnsupportedCurrentVersion(t *testing.T) {
	arch := flowTestArch(t)
	data := []byte("payload")
	server, hits := newFlowServer(t, data, 0)
	dir, _ := createInstallLayout(t, "old-binary")
	manager := newFlowManager(t, server, dir)
	manager.currentVersion = "dev"
	_, privateKey := newTestKeyPair(t)
	instruction := makeInstruction(t, server.URL, testAgentVersion, arch, data, privateKey, "")

	if manager.TryUpgrade(context.Background(), &Config{BaseURL: server.URL + "/deck"}, instruction) {
		t.Fatal("dev version must not upgrade")
	}
	if atomic.LoadInt32(hits) != 0 {
		t.Fatal("no request expected")
	}
	if _, err := os.Stat(manager.statePath); !os.IsNotExist(err) {
		t.Fatal("no state expected")
	}
}

func TestTryUpgradeSkipsWhenStateUnwritable(t *testing.T) {
	arch := flowTestArch(t)
	data := []byte("payload")
	server, hits := newFlowServer(t, data, 0)
	dir := filepath.Join(t.TempDir(), "missing")
	manager := newFlowManager(t, server, dir)
	_, privateKey := newTestKeyPair(t)
	instruction := makeInstruction(t, server.URL, testAgentVersion, arch, data, privateKey, "")

	if manager.TryUpgrade(context.Background(), &Config{BaseURL: server.URL + "/deck"}, instruction) {
		t.Fatal("unwritable state must skip upgrade")
	}
	if atomic.LoadInt32(hits) != 0 {
		t.Fatal("no request expected")
	}
}

func TestTryUpgradeInvalidEmbeddedKeyFailsClosed(t *testing.T) {
	arch := flowTestArch(t)
	data := []byte("payload")
	server, hits := newFlowServer(t, data, 0)
	dir, target := createInstallLayout(t, "old-binary")
	oldKey := embeddedPublicKeyB64
	embeddedPublicKeyB64 = base64.StdEncoding.EncodeToString(make([]byte, 31))
	t.Cleanup(func() { embeddedPublicKeyB64 = oldKey })
	manager := newFlowManager(t, server, dir)
	_, privateKey := newTestKeyPair(t)
	instruction := makeInstruction(t, server.URL, testAgentVersion, arch, data, privateKey, "")

	if !manager.TryUpgrade(context.Background(), &Config{BaseURL: server.URL + "/deck"}, instruction) {
		t.Fatal("expected attempt record")
	}
	if atomic.LoadInt32(hits) != 0 {
		t.Fatal("invalid trust root must fail before download")
	}
	if content := readFileString(t, target); content != "old-binary" {
		t.Fatalf("old binary changed: %q", content)
	}
	state := readState(t, manager)
	if state.Result != "failed" || state.Error != upgradeErrorSignatureInvalid {
		t.Fatalf("state = %#v", state)
	}
}

func TestTryUpgradeSymlinkTargetKeepsVictim(t *testing.T) {
	arch := flowTestArch(t)
	data := []byte("payload")
	server, hits := newFlowServer(t, data, 0)
	dir := t.TempDir()
	victim := filepath.Join(t.TempDir(), "victim")
	if err := os.WriteFile(victim, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(victim, filepath.Join(dir, agentBinaryName)); err != nil {
		t.Fatal(err)
	}
	manager := newFlowManager(t, server, dir)
	publicKey, privateKey := newTestKeyPair(t)
	setEmbeddedPublicKey(t, publicKey)
	instruction := makeInstruction(t, server.URL, testAgentVersion, arch, data, privateKey, "")

	if !manager.TryUpgrade(context.Background(), &Config{BaseURL: server.URL + "/deck"}, instruction) {
		t.Fatal("expected attempt")
	}
	if atomic.LoadInt32(hits) != 0 {
		t.Fatal("permission failure must fail before download")
	}
	if content := readFileString(t, victim); content != "keep" {
		t.Fatalf("victim changed: %q", content)
	}
	state := readState(t, manager)
	if state.Result != "failed" || state.Error != upgradeErrorPermissionDenied {
		t.Fatalf("state = %#v", state)
	}
}
