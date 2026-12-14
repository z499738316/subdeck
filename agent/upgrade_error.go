package main

import (
	"errors"
	"syscall"
)

// 升级失败枚举码与服务端 01 §4.3 的 upgrade_result.error 一致。
const (
	upgradeErrorDownloadFailed   = "download_failed"
	upgradeErrorTimeout          = "timeout"
	upgradeErrorSizeExceeded     = "size_exceeded"
	upgradeErrorHashMismatch     = "hash_mismatch"
	upgradeErrorSignatureInvalid = "signature_invalid"
	upgradeErrorVersionMismatch  = "version_mismatch"
	upgradeErrorArchMismatch     = "arch_mismatch"
	upgradeErrorOriginInvalid    = "origin_invalid"
	upgradeErrorPermissionDenied = "permission_denied"
	upgradeErrorDiskFull         = "disk_full"
	upgradeErrorReplaceFailed    = "replace_failed"
	upgradeErrorExecFailed       = "exec_failed"
	upgradeErrorInternalError    = "internal_error"
)

// upgradeError 只携带枚举码，Error() 返回码本身，确保不会被当作原始错误/URL 写进日志。
type upgradeError struct {
	code string
}

func (e *upgradeError) Error() string {
	return e.code
}

func newUpgradeError(code string) *upgradeError {
	return &upgradeError{code: code}
}

func validUpgradeErrorCode(code string) bool {
	switch code {
	case upgradeErrorDownloadFailed,
		upgradeErrorTimeout,
		upgradeErrorSizeExceeded,
		upgradeErrorHashMismatch,
		upgradeErrorSignatureInvalid,
		upgradeErrorVersionMismatch,
		upgradeErrorArchMismatch,
		upgradeErrorOriginInvalid,
		upgradeErrorPermissionDenied,
		upgradeErrorDiskFull,
		upgradeErrorReplaceFailed,
		upgradeErrorExecFailed,
		upgradeErrorInternalError:
		return true
	default:
		return false
	}
}

// mapWriteError 用于下载/备份写入等普通文件操作：磁盘满、权限、其它。
func mapWriteError(err error) *upgradeError {
	switch {
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		return newUpgradeError(upgradeErrorDiskFull)
	case errors.Is(err, syscall.EACCES), errors.Is(err, syscall.EPERM), errors.Is(err, syscall.EROFS):
		return newUpgradeError(upgradeErrorPermissionDenied)
	default:
		return newUpgradeError(upgradeErrorInternalError)
	}
}

// mapReplaceError 用于 rename/fsync 等替换步骤：权限/磁盘之外统一 replace_failed。
func mapReplaceError(err error) *upgradeError {
	switch {
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		return newUpgradeError(upgradeErrorDiskFull)
	case errors.Is(err, syscall.EACCES), errors.Is(err, syscall.EPERM), errors.Is(err, syscall.EROFS):
		return newUpgradeError(upgradeErrorPermissionDenied)
	default:
		return newUpgradeError(upgradeErrorReplaceFailed)
	}
}
