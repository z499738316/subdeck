package main

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"io"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"time"
)

// UpgradeInstruction 是 200 上报响应里的可选升级指令（字段与 01 §4.2 冻结契约一致）。
type UpgradeInstruction struct {
	Version   string
	URL       string
	SHA256    string
	Arch      string
	Signature string
}

// UpgradeResult 是下一次上报要携带的 upgrade_result。
type UpgradeResult struct {
	From   string
	To     string
	Status string
	Error  string
}

// UpgradeManager 持有自升级所需的本地路径、时钟与可注入限制；生产默认值在构造时固定。
type UpgradeManager struct {
	installDir     string
	statePath      string
	binaryPath     string
	currentVersion string
	ownArch        string
	trustValid     bool
	logger         *log.Logger

	now                func() time.Time
	throttleWindow     time.Duration
	pendingTTL         time.Duration
	maxPendingAttempts int
	downloadTimeout    time.Duration
	dialTimeout        time.Duration
	maxDownloadBytes   int64
	execTimeout        time.Duration
	tlsRootCAs         *x509.CertPool
}

// NewUpgradeManager 使用标准安装目录创建管理器；测试用 newUpgradeManager 显式传目录。
func NewUpgradeManager(currentVersion string, logger *log.Logger) *UpgradeManager {
	return newUpgradeManager(defaultUpgradeInstallDir(), currentVersion, logger)
}

func newUpgradeManager(installDir, currentVersion string, logger *log.Logger) *UpgradeManager {
	if logger == nil {
		logger = log.New(io.Discard, "", 0)
	}
	arch, _ := upgradeArchName(runtime.GOARCH)
	publicKey, publicKeyOK := decodeStrictBase64(embeddedPublicKeyB64)
	return &UpgradeManager{
		installDir:         installDir,
		statePath:          filepath.Join(installDir, upgradeStateFileName),
		binaryPath:         filepath.Join(installDir, agentBinaryName),
		currentVersion:     currentVersion,
		ownArch:            arch,
		trustValid:         publicKeyOK && len(publicKey) == ed25519.PublicKeySize,
		logger:             logger,
		now:                time.Now,
		throttleWindow:     upgradeThrottle,
		pendingTTL:         pendingResultTTL,
		maxPendingAttempts: maxPendingAttempts,
		downloadTimeout:    upgradeDownloadTimeout,
		dialTimeout:        upgradeDialTimeout,
		maxDownloadBytes:   upgradeMaxDownloadBytes,
		execTimeout:        10 * time.Second,
	}
}

func (m *UpgradeManager) nowMs() int64 {
	return m.now().UnixMilli()
}

func upgradeArchName(goarch string) (string, bool) {
	switch goarch {
	case "amd64":
		return "linux-amd64", true
	case "arm64":
		return "linux-arm64", true
	default:
		return "", false
	}
}

// TryUpgrade 处理一次升级指令：先按目标版本节流并落盘 attempted，再校验/下载/替换。
// 返回 true 表示已完成一次升级尝试（成功或失败结果均已尽量写入状态），调用方据此决定退出。
func (m *UpgradeManager) TryUpgrade(ctx context.Context, cfg *Config, instruction *UpgradeInstruction) bool {
	if m == nil || instruction == nil || m.ownArch == "" {
		return false
	}
	from := m.currentVersion
	if _, ok := parseAgentVersion(from); !ok {
		return false
	}
	if _, ok := parseAgentVersion(instruction.Version); !ok {
		return false
	}
	state, corrupted := m.loadState()
	if corrupted {
		state = upgradeState{}
		_ = m.saveState(state)
	}
	now := m.nowMs()
	if state.AttemptedAtMs > 0 && sameVersionString(state.TargetVersion, instruction.Version) &&
		now-state.AttemptedAtMs < m.throttleWindow.Milliseconds() {
		return false
	}
	previousPending := state.Pending
	state.TargetVersion = instruction.Version
	state.AttemptedAtMs = now
	state.Result = ""
	state.Error = ""
	state.Pending = previousPending
	if err := m.saveState(state); err != nil {
		return false
	}

	code := m.evaluateInstruction(ctx, cfg, instruction)
	if code != nil {
		state.Result = "failed"
		state.Error = code.code
		state.Pending = &upgradePending{
			From: from, To: instruction.Version, Status: "failed", Error: code.code, CreatedMs: now,
		}
		saveErr := m.saveState(state)
		m.logger.Printf("upgrade %s -> %s failed: %s", from, instruction.Version, code.code)
		return saveErr == nil
	}
	state.Result = "success"
	state.Error = ""
	state.Pending = &upgradePending{From: from, To: instruction.Version, Status: "success", CreatedMs: now}
	_ = m.saveState(state)
	m.logger.Printf("upgrade %s -> %s applied", from, instruction.Version)
	// 二进制已经替换；即使状态写入失败也必须退出旧进程，让调度加载新二进制。
	return true
}

func (m *UpgradeManager) evaluateInstruction(ctx context.Context, cfg *Config, instruction *UpgradeInstruction) *upgradeError {
	if !m.trustValid {
		// 内嵌公钥非法/缺失时 fail closed：不下载、不替换。
		return newUpgradeError(upgradeErrorSignatureInvalid)
	}
	current, _ := parseAgentVersion(m.currentVersion)
	target, _ := parseAgentVersion(instruction.Version)
	if compareAgentVersions(target, current) <= 0 {
		return newUpgradeError(upgradeErrorVersionMismatch)
	}
	if instruction.Arch != m.ownArch {
		return newUpgradeError(upgradeErrorArchMismatch)
	}
	if cfg == nil {
		return newUpgradeError(upgradeErrorOriginInvalid)
	}
	if err := validateUpgradeURL(cfg.BaseURL, instruction.URL, instruction.Version, m.ownArch); err != nil {
		return err
	}
	return m.applyUpgrade(ctx, instruction)
}

func (m *UpgradeManager) applyUpgrade(ctx context.Context, instruction *UpgradeInstruction) *upgradeError {
	if err := verifyInstallTarget(m.installDir, m.binaryPath); err != nil {
		return err
	}
	tempDir, tempErr := createUpgradeTempDir(m.installDir)
	if tempErr != nil {
		return tempErr
	}
	defer os.RemoveAll(tempDir)
	newPath := filepath.Join(tempDir, agentBinaryName)
	size, digest, downloadErr := m.download(ctx, instruction.URL, newPath)
	if downloadErr != nil {
		return downloadErr
	}
	if size > m.maxDownloadBytes {
		return newUpgradeError(upgradeErrorSizeExceeded)
	}
	if !hashMatches(digest, instruction.SHA256) {
		return newUpgradeError(upgradeErrorHashMismatch)
	}
	data, readErr := os.ReadFile(newPath)
	if readErr != nil {
		return mapWriteError(readErr)
	}
	if int64(len(data)) != size {
		return newUpgradeError(upgradeErrorInternalError)
	}
	// 以落盘后的精确字节再算一次 SHA-256，确保哈希与签名覆盖同一份字节。
	fileDigest := sha256.Sum256(data)
	if !hashMatches(fileDigest, instruction.SHA256) {
		return newUpgradeError(upgradeErrorHashMismatch)
	}
	if signatureErr := verifyUpgradeSignature(data, instruction.Signature); signatureErr != nil {
		return signatureErr
	}
	// 校验通过后才赋予执行位，并在私有 0700 目录执行 --version；失败不替换。
	if chmodErr := os.Chmod(newPath, 0o755); chmodErr != nil {
		return mapWriteError(chmodErr)
	}
	if versionErr := m.checkBinaryVersion(ctx, newPath, tempDir, instruction.Version); versionErr != nil {
		if versionErr.code == upgradeErrorPermissionDenied {
			return m.retryVersionCheck(ctx, newPath, instruction.Version)
		}
		return versionErr
	}
	return m.installNewBinary(tempDir, newPath)
}

// retryVersionCheck 在安装目录内另起私有可执行目录再试一次；仍失败按权限问题返回。
func (m *UpgradeManager) retryVersionCheck(ctx context.Context, newPath, targetVersion string) *upgradeError {
	altDir, err := os.MkdirTemp(m.installDir, ".exec-")
	if err != nil {
		return newUpgradeError(upgradeErrorPermissionDenied)
	}
	defer os.RemoveAll(altDir)
	_ = os.Chmod(altDir, 0o700)
	altPath := filepath.Join(altDir, agentBinaryName)
	data, readErr := os.ReadFile(newPath)
	if readErr != nil {
		return newUpgradeError(upgradeErrorPermissionDenied)
	}
	if err := os.WriteFile(altPath, data, 0o600); err != nil {
		return newUpgradeError(upgradeErrorPermissionDenied)
	}
	if err := os.Chmod(altPath, 0o755); err != nil {
		return newUpgradeError(upgradeErrorPermissionDenied)
	}
	if versionErr := m.checkBinaryVersion(ctx, altPath, altDir, targetVersion); versionErr != nil {
		return newUpgradeError(upgradeErrorPermissionDenied)
	}
	return nil
}
