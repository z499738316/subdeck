package main

import (
	"os"
	"syscall"
)

const defaultLockPath = "/run/subdeck-agent.lock"

// acquireLock 用 flock 保证同一主机同一时刻只有一个采集器实例。
// 拿不到锁返回 acquired=false（调用方按正常退出处理，避免 timer 重叠时重复上报）。
func acquireLock(path string) (*os.File, bool, error) {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, false, err
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = file.Close()
		if err == syscall.EWOULDBLOCK || err == syscall.EAGAIN {
			return nil, false, nil
		}
		return nil, false, err
	}
	return file, true, nil
}
