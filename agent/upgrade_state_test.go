package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newStateTestManager(t *testing.T) (*UpgradeManager, string) {
	t.Helper()
	dir := t.TempDir()
	manager := newUpgradeManager(dir, "2.8.9", nil)
	manager.now = func() time.Time { return time.Unix(1700000000, 0) }
	return manager, dir
}

func samplePending() *upgradePending {
	return &upgradePending{
		From:      "2.8.9",
		To:        "2.9.0",
		Status:    "failed",
		Error:     upgradeErrorHashMismatch,
		CreatedMs: 1700000000000,
		Attempts:  1,
	}
}

func TestSaveAndLoadState(t *testing.T) {
	manager, dir := newStateTestManager(t)
	state := upgradeState{
		TargetVersion: "2.9.0",
		AttemptedAtMs: 1700000000000,
		Result:        "failed",
		Error:         upgradeErrorHashMismatch,
		Pending:       samplePending(),
	}
	if err := manager.saveState(state); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Join(dir, upgradeStateFileName))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("state mode = %o", info.Mode().Perm())
	}
	data, err := os.ReadFile(filepath.Join(dir, upgradeStateFileName))
	if err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{"token", "http://", "https://", "secret"} {
		if strings.Contains(strings.ToLower(string(data)), forbidden) {
			t.Fatalf("state contains %q: %s", forbidden, string(data))
		}
	}
	loaded, corrupted := manager.loadState()
	if corrupted {
		t.Fatal("state should load")
	}
	if loaded.TargetVersion != state.TargetVersion || loaded.Pending == nil ||
		loaded.Pending.Error != upgradeErrorHashMismatch || loaded.Pending.Attempts != 1 {
		t.Fatalf("loaded = %#v", loaded)
	}
}

func TestLoadStateMissingAndCorrupt(t *testing.T) {
	manager, dir := newStateTestManager(t)
	state, corrupted := manager.loadState()
	if corrupted || state.Pending != nil || state.TargetVersion != "" {
		t.Fatal("missing state must be empty")
	}

	path := filepath.Join(dir, upgradeStateFileName)
	if err := os.WriteFile(path, []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, corrupted := manager.loadState(); !corrupted {
		t.Fatal("invalid JSON must be corrupt")
	}
	if pending := manager.PreparePending(); pending != nil {
		t.Fatal("corrupt state must not produce pending")
	}
	if _, corrupted := manager.loadState(); corrupted {
		t.Fatal("corrupt state should be rewritten as empty")
	}

	for _, body := range []string{
		`{"targetVersion":"dev"}`,
		`{"pending":{"from":"2.8.9","to":"2.9.0","status":"weird","createdMs":1}}`,
		`{"pending":{"from":"2.8.9","to":"2.9.0","status":"failed","error":"raw url","createdMs":1}}`,
	} {
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		_, corrupted := manager.loadState()
		if !corrupted {
			t.Fatalf("%s: expected corrupt", body)
		}
	}
}

func TestPreparePendingClearsExpired(t *testing.T) {
	manager, _ := newStateTestManager(t)
	state := upgradeState{Pending: samplePending()}
	state.Pending.CreatedMs = manager.nowMs() - pendingResultTTL.Milliseconds() - 1
	if err := manager.saveState(state); err != nil {
		t.Fatal(err)
	}
	if pending := manager.PreparePending(); pending != nil {
		t.Fatal("expired pending must be dropped")
	}
	loaded, corrupted := manager.loadState()
	if corrupted || loaded.Pending != nil {
		t.Fatal("expired pending must be cleared on disk")
	}
}

func TestPreparePendingClearsAttemptLimit(t *testing.T) {
	manager, _ := newStateTestManager(t)
	state := upgradeState{Pending: samplePending()}
	state.Pending.Attempts = maxPendingAttempts
	if err := manager.saveState(state); err != nil {
		t.Fatal(err)
	}
	if pending := manager.PreparePending(); pending != nil {
		t.Fatal("attempt-capped pending must be dropped")
	}
}

func TestPreparePendingReturnsValid(t *testing.T) {
	manager, _ := newStateTestManager(t)
	state := upgradeState{Pending: samplePending()}
	if err := manager.saveState(state); err != nil {
		t.Fatal(err)
	}
	pending := manager.PreparePending()
	if pending == nil || pending.From != "2.8.9" || pending.To != "2.9.0" ||
		pending.Status != "failed" || pending.Error != upgradeErrorHashMismatch {
		t.Fatalf("pending = %#v", pending)
	}
}

func TestRecordDeliveryAcceptedClears(t *testing.T) {
	manager, _ := newStateTestManager(t)
	state := upgradeState{Pending: samplePending()}
	if err := manager.saveState(state); err != nil {
		t.Fatal(err)
	}
	pending := manager.PreparePending()
	manager.RecordDelivery(pending, ReportOutcome{Status: 200, ResultIncluded: true, ResultAccepted: true})
	loaded, corrupted := manager.loadState()
	if corrupted || loaded.Pending != nil {
		t.Fatal("accepted result must be cleared")
	}
}

func TestRecordDeliveryRejectedClears(t *testing.T) {
	manager, _ := newStateTestManager(t)
	state := upgradeState{Pending: samplePending()}
	if err := manager.saveState(state); err != nil {
		t.Fatal(err)
	}
	pending := manager.PreparePending()
	manager.RecordDelivery(pending, ReportOutcome{Status: 400, ResultIncluded: true, ResultRejected: true})
	loaded, corrupted := manager.loadState()
	if corrupted || loaded.Pending != nil {
		t.Fatal("rejected result must be cleared")
	}
}

func TestRecordDeliveryRetainsAndCaps(t *testing.T) {
	manager, _ := newStateTestManager(t)
	for attempt := 1; attempt <= maxPendingAttempts; attempt++ {
		state := upgradeState{Pending: samplePending()}
		state.Pending.Attempts = attempt - 1
		if err := manager.saveState(state); err != nil {
			t.Fatal(err)
		}
		pending := manager.PreparePending()
		if pending == nil {
			t.Fatalf("attempt %d should be deliverable", attempt)
		}
		manager.RecordDelivery(pending, ReportOutcome{Status: 401, ResultIncluded: true})
		loaded, corrupted := manager.loadState()
		if corrupted {
			t.Fatal("state corrupted")
		}
		if attempt < maxPendingAttempts && loaded.Pending == nil {
			t.Fatalf("attempt %d must retain pending", attempt)
		}
		if attempt == maxPendingAttempts && loaded.Pending != nil {
			t.Fatal("result must be cleared at attempt limit")
		}
	}
}

func TestRecordDeliveryIgnoresMissingIncluded(t *testing.T) {
	manager, _ := newStateTestManager(t)
	state := upgradeState{Pending: samplePending()}
	if err := manager.saveState(state); err != nil {
		t.Fatal(err)
	}
	pending := manager.PreparePending()
	manager.RecordDelivery(pending, ReportOutcome{Status: 429, ResultIncluded: false})
	loaded, _ := manager.loadState()
	if loaded.Pending == nil || loaded.Pending.Attempts != 1 {
		t.Fatal("unsent result must not increment attempts")
	}
}

func TestRecordDeliveryExpiresByAge(t *testing.T) {
	manager, _ := newStateTestManager(t)
	state := upgradeState{Pending: samplePending()}
	state.Pending.CreatedMs = manager.nowMs() - pendingResultTTL.Milliseconds()
	if err := manager.saveState(state); err != nil {
		t.Fatal(err)
	}
	pending := &UpgradeResult{From: "2.8.9", To: "2.9.0", Status: "failed", Error: upgradeErrorHashMismatch}
	manager.RecordDelivery(pending, ReportOutcome{Status: 500, ResultIncluded: true})
	loaded, _ := manager.loadState()
	if loaded.Pending != nil {
		t.Fatal("expired result must be cleared after a failed delivery")
	}
}
