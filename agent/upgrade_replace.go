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

// stagePreviousBinary 把当前二进制复制到 tempDir 下的 .prev-* 临时文件（root-only 0700），
// 暂不发布为 subdeck-agent.prev；任何失败都不动当前二进制与已有 .prev。
// 返回临时文件路径与原二进制权限，供发布失败时回滚保持可执行权限。
func (m *UpgradeManager) stagePreviousBinary(tempDir string) (string, os.FileMode, *upgradeError) {
	source, err := os.OpenFile(m.binaryPath, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return "", 0, mapWriteError(err)
	}
	defer source.Close()
	sourceInfo, err := source.Stat()
	if err != nil {
		return "", 0, mapWriteError(err)
	}
	originalMode := sourceInfo.Mode().Perm()
	temp, err := os.CreateTemp(tempDir, ".prev-")
	if err != nil {
		return "", 0, mapWriteError(err)
	}
	tempPath := temp.Name()
	cleanup := func() {
		_ = temp.Close()
		_ = os.Remove(tempPath)
	}
	if err := temp.Chmod(0o600); err != nil {
		cleanup()
		return "", 0, mapWriteError(err)
	}
	if _, err := io.Copy(temp, source); err != nil {
		cleanup()
		return "", 0, mapWriteError(err)
	}
	if err := temp.Sync(); err != nil {
		cleanup()
		return "", 0, mapReplaceError(err)
	}
	if err := temp.Chmod(0o700); err != nil {
		cleanup()
		return "", 0, mapWriteError(err)
	}
	if err := temp.Close(); err != nil {
		_ = os.Remove(tempPath)
		return "", 0, mapReplaceError(err)
	}
	return tempPath, originalMode, nil
}

// installNewBinary 先把旧二进制暂存到临时文件，再原子 rename 覆盖目标；
// 只有目标替换成功后才发布 subdeck-agent.prev。替换失败时目标与已有 .prev 均不变，
// 发布 .prev 失败时尽力用旧二进制回滚目标，不留下新增 .prev 或临时文件。
func (m *UpgradeManager) installNewBinary(tempDir, newPath string) *upgradeError {
	prevTemp, originalMode, err := m.stagePreviousBinary(tempDir)
	if err != nil {
		return err
	}
	if err := os.Rename(newPath, m.binaryPath); err != nil {
		_ = os.Remove(prevTemp)
		return mapReplaceError(err)
	}
	if err := os.Rename(prevTemp, filepath.Join(m.installDir, previousBinaryName)); err != nil {
		if rollbackErr := os.Rename(prevTemp, m.binaryPath); rollbackErr == nil {
			_ = os.Chmod(m.binaryPath, originalMode)
		} else {
			_ = os.Remove(prevTemp)
		}
		return mapReplaceError(err)
	}
	if dir, err := os.Open(m.installDir); err == nil {
		_ = dir.Sync()
		_ = dir.Close()
	}
	return nil
}
