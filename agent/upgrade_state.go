package main

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"time"
)

const (
	maxUpgradeStateBytes = 8 * 1024
	maxPendingAttempts   = 5
	pendingResultTTL     = 24 * time.Hour
	upgradeThrottle      = 24 * time.Hour
)

// upgradeState 是安装目录内的节流 + 结果队列状态文件内容：
// 只含目标版本、尝试时间、最近结果/错误码、待送达结果；不含 token/URL/响应体。
type upgradeState struct {
	TargetVersion string          `json:"targetVersion,omitempty"`
	AttemptedAtMs int64           `json:"attemptedAtMs,omitempty"`
	Result        string          `json:"result,omitempty"`
	Error         string          `json:"error,omitempty"`
	Pending       *upgradePending `json:"pending,omitempty"`
}

type upgradePending struct {
	From      string `json:"from"`
	To        string `json:"to"`
	Status    string `json:"status"`
	Error     string `json:"error,omitempty"`
	CreatedMs int64  `json:"createdMs"`
	Attempts  int    `json:"attempts"`
}

func (m *UpgradeManager) loadState() (upgradeState, bool) {
	file, err := os.Open(m.statePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return upgradeState{}, false
		}
		return upgradeState{}, true
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxUpgradeStateBytes+1))
	if err != nil || len(data) > maxUpgradeStateBytes {
		return upgradeState{}, true
	}
	var state upgradeState
	if err := json.Unmarshal(data, &state); err != nil {
		return upgradeState{}, true
	}
	if !validUpgradeState(state) {
		return upgradeState{}, true
	}
	return state, false
}

func validUpgradeState(state upgradeState) bool {
	if state.TargetVersion != "" {
		if _, ok := parseAgentVersion(state.TargetVersion); !ok {
			return false
		}
	}
	if state.AttemptedAtMs < 0 {
		return false
	}
	if state.Result != "" && state.Result != "success" && state.Result != "failed" {
		return false
	}
	if state.Result == "success" && state.Error != "" {
		return false
	}
	if state.Error != "" && !validUpgradeErrorCode(state.Error) {
		return false
	}
	if state.Pending != nil && !validUpgradePending(state.Pending) {
		return false
	}
	return true
}

func validUpgradePending(pending *upgradePending) bool {
	if _, ok := parseAgentVersion(pending.From); !ok {
		return false
	}
	if _, ok := parseAgentVersion(pending.To); !ok {
		return false
	}
	if pending.Status != "success" && pending.Status != "failed" {
		return false
	}
	if pending.Status == "success" && pending.Error != "" {
		return false
	}
	if pending.Error != "" && !validUpgradeErrorCode(pending.Error) {
		return false
	}
	if pending.Status == "failed" && pending.Error == "" {
		return false
	}
	if pending.CreatedMs <= 0 || pending.Attempts < 0 {
		return false
	}
	return true
}

// saveState 原子写状态文件：同目录临时文件 0600 + fsync + rename。
func (m *UpgradeManager) saveState(state upgradeState) error {
	data, err := json.Marshal(state)
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(m.installDir, ".upgrade-state-")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	saved := false
	defer func() {
		_ = temp.Close()
		if !saved {
			_ = os.Remove(tempPath)
		}
	}()
	if err := temp.Chmod(0o600); err != nil {
		return err
	}
	if _, err := temp.Write(data); err != nil {
		return err
	}
	if err := temp.Sync(); err != nil {
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tempPath, m.statePath); err != nil {
		return err
	}
	saved = true
	return nil
}

// PreparePending 返回本次上报可携带的结果；过期、超过尝试上限或非法的结果会被清除。
func (m *UpgradeManager) PreparePending() *UpgradeResult {
	state, corrupted := m.loadState()
	if corrupted {
		_ = m.saveState(upgradeState{})
		return nil
	}
	pending := state.Pending
	if pending == nil {
		return nil
	}
	now := m.nowMs()
	if !validUpgradePending(pending) || pending.Attempts >= m.maxPendingAttempts ||
		now-pending.CreatedMs >= m.pendingTTL.Milliseconds() {
		state.Pending = nil
		_ = m.saveState(state)
		return nil
	}
	return &UpgradeResult{From: pending.From, To: pending.To, Status: pending.Status, Error: pending.Error}
}

// RecordDelivery 根据上报结果更新待送达结果：成功/被旧服务端拒绝则清除；401/429/其它失败保留并计次。
func (m *UpgradeManager) RecordDelivery(pending *UpgradeResult, outcome ReportOutcome) {
	if pending == nil {
		return
	}
	state, corrupted := m.loadState()
	if corrupted || state.Pending == nil {
		return
	}
	statePending := state.Pending
	if statePending.From != pending.From || statePending.To != pending.To || statePending.Status != pending.Status {
		return
	}
	if outcome.ResultAccepted || outcome.ResultRejected {
		state.Pending = nil
		_ = m.saveState(state)
		return
	}
	if !outcome.ResultIncluded {
		return
	}
	statePending.Attempts++
	now := m.nowMs()
	if statePending.Attempts >= m.maxPendingAttempts ||
		now-statePending.CreatedMs >= m.pendingTTL.Milliseconds() {
		state.Pending = nil
	}
	_ = m.saveState(state)
}
