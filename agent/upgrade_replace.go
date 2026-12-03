package main

import (
	"io"
	"os"
	"path/filepath"
	"syscall"
)

const (
	defaultInstallDir    = "/usr/local/lib/subdeck-agent"
	agentBinaryName      = "subdeck-agent"
	previousBinaryName   = "subdeck-agent.prev"
	upgradeStateFileName = "subdeck-agent.upgrade.json"
)

// defaultUpgradeInstallDir 优先使用当前可执行文件所在目录；不是标准安装布局时回退到默认安装目录。
func defaultUpgradeInstallDir() string {
	executable, err := os.Executable()
	if err == nil {
		dir := filepath.Dir(executable)
		if filepath.Base(executable) == agentBinaryName && dir != "" && dir != "." {
			return dir
		}
	}
	return defaultInstallDir
}

// verifyInstallTarget 要求安装目录与目标文件都是 root 所有、且 group/other 不可写；目标不得是符号链接。
func verifyInstallTarget(installDir, targetPath string) *upgradeError {
	dirInfo, err := os.Lstat(installDir)
	if err != nil || !dirInfo.IsDir() || dirInfo.Mode()&os.ModeSymlink != 0 {
		return newUpgradeError(upgradeErrorPermissionDenied)
	}
	if !ownedByRoot(dirInfo) || dirInfo.Mode().Perm()&0o022 != 0 {
		return newUpgradeError(upgradeErrorPermissionDenied)
	}
	targetInfo, err := os.Lstat(targetPath)
	if err != nil || targetInfo.Mode()&os.ModeSymlink != 0 || !targetInfo.Mode().IsRegular() {
		return newUpgradeError(upgradeErrorPermissionDenied)
	}
	if !ownedByRoot(targetInfo) || targetInfo.Mode().Perm()&0o022 != 0 {
		return newUpgradeError(upgradeErrorPermissionDenied)
	}
	return nil
}

func ownedByRoot(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == 0
}

// createUpgradeTempDir 在安装目录内创建 0700 临时目录（同文件系统，保证 rename 原子）。
func createUpgradeTempDir(installDir string) (string, *upgradeError) {
	dir, err := os.MkdirTemp(installDir, ".upgrade-")
	if err != nil {
		return "", mapWriteError(err)
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		_ = os.RemoveAll(dir)
		return "", mapWriteError(err)
	}
	return dir, nil
}

// backupCurrentBinary 先把当前二进制复制为 subdeck-agent.prev（仅一代，root-only 0700）。
// 任何失败都不动当前二进制。
func (m *UpgradeManager) backupCurrentBinary(tempDir string) *upgradeError {
	source, err := os.OpenFile(m.binaryPath, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return mapWriteError(err)
	}
	defer source.Close()
	temp, err := os.CreateTemp(tempDir, ".prev-")
	if err != nil {
		return mapWriteError(err)
	}
	tempPath := temp.Name()
	renamed := false
	defer func() {
		_ = temp.Close()
		if !renamed {
			_ = os.Remove(tempPath)
		}
	}()
	if err := temp.Chmod(0o600); err != nil {
		return mapWriteError(err)
	}
	if _, err := io.Copy(temp, source); err != nil {
		return mapWriteError(err)
	}
	if err := temp.Sync(); err != nil {
		return mapReplaceError(err)
	}
	if err := temp.Chmod(0o700); err != nil {
		return mapWriteError(err)
	}
	if err := temp.Close(); err != nil {
		return mapReplaceError(err)
	}
	if err := os.Rename(tempPath, filepath.Join(m.installDir, previousBinaryName)); err != nil {
		return mapReplaceError(err)
	}
	renamed = true
	return nil
}

// installNewBinary 先保留上一版本，再原子 rename 覆盖目标；不删除旧版、不跨文件系统。
func (m *UpgradeManager) installNewBinary(tempDir, newPath string) *upgradeError {
	if err := m.backupCurrentBinary(tempDir); err != nil {
		return err
	}
	if err := os.Rename(newPath, m.binaryPath); err != nil {
		return mapReplaceError(err)
	}
	if dir, err := os.Open(m.installDir); err == nil {
		_ = dir.Sync()
		_ = dir.Close()
	}
	return nil
}
