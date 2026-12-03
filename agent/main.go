package main

import (
	"context"
	"fmt"
	"log"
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
	if args[0] == "--once" {
		return reportOnce(collector, reporter, logger)
	}
	return runLoop(collector, reporter, config, logger)
}

func usage(logger *log.Logger) {
	logger.Print("usage: subdeck-agent --once|--loop|--version")
}

func reportOnce(collector *Collector, reporter *Reporter, logger *log.Logger) int {
	metrics, err := collector.Collect()
	if err != nil {
		logger.Printf("collect failed: %s", err)
		return exitNetworkError
	}
	outcome := reporter.Report(context.Background(), metrics)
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
	return code
}

func runLoop(collector *Collector, reporter *Reporter, config *Config, logger *log.Logger) int {
	interval := time.Duration(config.Interval()) * time.Second
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	reportCycle(ctx, collector, reporter, logger)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return exitOK
		case <-ticker.C:
			reportCycle(ctx, collector, reporter, logger)
		}
	}
}

func reportCycle(ctx context.Context, collector *Collector, reporter *Reporter, logger *log.Logger) {
	metrics, err := collector.Collect()
	if err != nil {
		logger.Printf("collect failed: %s", err)
		return
	}
	outcome := reporter.Report(ctx, metrics)
	switch outcomeExitCode(outcome) {
	case exitOK:
	case exitUnauthorized:
		logger.Print("report rejected: token invalid or rotated")
	case exitBadRequest:
		logger.Print("report rejected: invalid payload or clock skew")
	default:
		logger.Print("report failed: network or server error")
	}
}
