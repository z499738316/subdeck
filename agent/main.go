package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

// version 由构建脚本通过 -ldflags "-X main.version=<package.json version>" 注入。
var version = "dev"

const (
	exitOK           = 0
	exitNetworkError = 2
	exitUnauthorized = 3
	exitBadRequest   = 4
)

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	logger := log.New(os.Stderr, "subdeck-agent: ", 0)
	if len(args) != 1 {
		usage(logger)
		return exitNetworkError
	}
	switch args[0] {
	case "--version":
		fmt.Println(version)
		return exitOK
	case "--once", "--loop":
	default:
		usage(logger)
		return exitNetworkError
	}

	config, err := LoadConfig(defaultConfigPath)
	if err != nil {
		logger.Printf("config error: %s", err)
		return exitNetworkError
	}
	lock, acquired, err := acquireLock(defaultLockPath)
	if err != nil {
		logger.Print("lock error: cannot create single-instance lock")
		return exitNetworkError
	}
	if !acquired {
		return exitOK
	}
	defer lock.Close()

	collector := NewCollector(config, version)
	reporter := NewReporter(config, version)
	manager := NewUpgradeManager(version, logger)
	if args[0] == "--once" {
		return reportOnce(collector, reporter, manager, config, logger)
	}
	return runLoop(collector, reporter, manager, config, logger)
}

func usage(logger *log.Logger) {
	logger.Print("usage: subdeck-agent --once|--loop|--version")
}

func reportOnce(collector *Collector, reporter *Reporter, manager *UpgradeManager, config *Config, logger *log.Logger) int {
	code, _ := runReportCycle(context.Background(), collector, reporter, manager, config, logger)
	return code
}

func runLoop(collector *Collector, reporter *Reporter, manager *UpgradeManager, config *Config, logger *log.Logger) int {
	interval := time.Duration(config.Interval()) * time.Second
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if _, attempted := runReportCycle(ctx, collector, reporter, manager, config, logger); attempted {
		return exitOK
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return exitOK
		case <-ticker.C:
			if _, attempted := runReportCycle(ctx, collector, reporter, manager, config, logger); attempted {
				// 升级尝试已完成且结果持久化；由 procd 重启加载新二进制。
				return exitOK
			}
		}
	}
}

// runReportCycle 先完成上报（含待发结果），仅在 200 且带 upgrade 时尝试升级；
// 升级失败不改变本次上报退出码。返回是否发生了升级尝试。
func runReportCycle(ctx context.Context, collector *Collector, reporter *Reporter, manager *UpgradeManager, config *Config, logger *log.Logger) (int, bool) {
	metrics, err := collector.Collect()
	if err != nil {
		logger.Printf("collect failed: %s", err)
		return exitNetworkError, false
	}
	pending := manager.PreparePending()
	outcome := reporter.ReportWithResult(ctx, metrics, pending)
	manager.RecordDelivery(pending, outcome)
	code := outcomeExitCode(outcome)
	switch code {
	case exitOK:
	case exitUnauthorized:
		logger.Print("report rejected: token invalid or rotated")
	case exitBadRequest:
		logger.Print("report rejected: invalid payload or clock skew")
	default:
		logger.Print("report failed: network or server error")
	}
	if outcome.Status == http.StatusOK && outcome.Upgrade != nil {
		return code, manager.TryUpgrade(ctx, config, outcome.Upgrade)
	}
	return code, false
}
