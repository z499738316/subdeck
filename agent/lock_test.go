package main

import (
	"path/filepath"
	"testing"
)

func TestAcquireLockIsExclusive(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agent.lock")
	first, acquired, err := acquireLock(path)
	if err != nil || !acquired {
		t.Fatalf("first lock: acquired=%v err=%v", acquired, err)
	}
	second, acquired, err := acquireLock(path)
	if err != nil {
		t.Fatalf("second lock error: %v", err)
	}
	if acquired || second != nil {
		t.Fatalf("second lock should fail: acquired=%v", acquired)
	}
	first.Close()
	third, acquired, err := acquireLock(path)
	if err != nil || !acquired {
		t.Fatalf("third lock: acquired=%v err=%v", acquired, err)
	}
	third.Close()
}

func TestAcquireLockBadPath(t *testing.T) {
	if _, _, err := acquireLock(filepath.Join(t.TempDir(), "missing", "agent.lock")); err == nil {
		t.Fatal("expected error")
	}
}

func TestRunRejectsUnknownMode(t *testing.T) {
	if code := run([]string{"--bogus"}); code != exitNetworkError {
		t.Fatalf("code = %d", code)
	}
	if code := run(nil); code != exitNetworkError {
		t.Fatalf("code = %d", code)
	}
}
