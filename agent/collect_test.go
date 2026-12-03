package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestReadCPUStatFixture(t *testing.T) {
	file, err := os.Open(filepath.Join("testdata", "proc", "stat"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	sample, err := readCPUStat(file)
	if err != nil {
		t.Fatal(err)
	}
	if sample.total != 937500 {
		t.Fatalf("total = %d", sample.total)
	}
	if sample.idle != 805000 {
		t.Fatalf("idle = %d", sample.idle)
	}
}

func TestCPUPercent(t *testing.T) {
	first := cpuSample{total: 1000, idle: 800}
	second := cpuSample{total: 2000, idle: 1550}
	if got := cpuPercent(first, second); got != 25 {
		t.Fatalf("pct = %f", got)
	}
	if got := cpuPercent(first, first); got != 0 {
		t.Fatalf("same sample pct = %f", got)
	}
	if got := cpuPercent(cpuSample{total: 2000}, cpuSample{total: 1000}); got != 0 {
		t.Fatalf("counter rollback pct = %f", got)
	}
	if got := cpuPercent(cpuSample{total: 1000, idle: 1000}, cpuSample{total: 2000, idle: 2500}); got != 0 {
		t.Fatalf("idle overflow pct = %f", got)
	}
}

func TestReadMemInfoFixture(t *testing.T) {
	file, err := os.Open(filepath.Join("testdata", "proc", "meminfo"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	total, used, err := readMemInfo(file)
	if err != nil {
		t.Fatal(err)
	}
	if total != 8000000*1024 || used != 3000000*1024 {
		t.Fatalf("total=%d used=%d", total, used)
	}
}

func TestReadMemInfoFallback(t *testing.T) {
	input := "MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 50 kB\nCached: 150 kB\n"
	total, used, err := readMemInfo(strings.NewReader(input))
	if err != nil {
		t.Fatal(err)
	}
	if total != 1000*1024 || used != 700*1024 {
		t.Fatalf("total=%d used=%d", total, used)
	}
	if _, _, err := readMemInfo(strings.NewReader("MemFree: 1 kB\n")); err == nil {
		t.Fatal("expected missing MemTotal error")
	}
}

func TestReadNetDevFixture(t *testing.T) {
	file, err := os.Open(filepath.Join("testdata", "proc", "net", "dev"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	rx, tx, err := readNetDev(file)
	if err != nil {
		t.Fatal(err)
	}
	if rx != 1500 || tx != 2700 {
		t.Fatalf("rx=%d tx=%d", rx, tx)
	}
}

func TestReadNetDevOnlyLoopback(t *testing.T) {
	input := "  lo: 10 1 0 0 0 0 0 0 20 1 0 0 0 0 0 0\n"
	if _, _, err := readNetDev(strings.NewReader(input)); err == nil {
		t.Fatal("expected error when only loopback")
	}
}

func TestReadLoadAvgAndUptime(t *testing.T) {
	loadFile, err := os.Open(filepath.Join("testdata", "proc", "loadavg"))
	if err != nil {
		t.Fatal(err)
	}
	defer loadFile.Close()
	load1, load5, load15, err := readLoadAvg(loadFile)
	if err != nil {
		t.Fatal(err)
	}
	if load1 != 0.52 || load5 != 0.41 || load15 != 0.3 {
		t.Fatalf("loads = %f %f %f", load1, load5, load15)
	}
	uptimeFile, err := os.Open(filepath.Join("testdata", "proc", "uptime"))
	if err != nil {
		t.Fatal(err)
	}
	defer uptimeFile.Close()
	uptime, err := readUptime(uptimeFile)
	if err != nil || uptime != 12345 {
		t.Fatalf("uptime = %d, err = %v", uptime, err)
	}
	if _, _, _, err := readLoadAvg(strings.NewReader("bad")); err == nil {
		t.Fatal("expected error")
	}
}

func TestReadCPUCores(t *testing.T) {
	cores := readCPUCoresFile(filepath.Join("testdata", "proc", "cpuinfo"))
	if cores != 4 {
		t.Fatalf("cores = %d", cores)
	}
	if cores := readCPUCoresFile(filepath.Join(t.TempDir(), "missing")); cores != 0 {
		t.Fatalf("missing cores = %d", cores)
	}
}

func TestDiskUsage(t *testing.T) {
	total, used, err := diskUsage(t.TempDir())
	if err != nil {
		t.Skipf("statfs unavailable: %v", err)
	}
	if total == 0 || used > total {
		t.Fatalf("total=%d used=%d", total, used)
	}
	if _, _, err := diskUsage(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Fatal("expected error for missing path")
	}
}

func TestSanitizeText(t *testing.T) {
	if got := sanitizeText("a\x00b\nc", 8); got != "abc" {
		t.Fatalf("got %q", got)
	}
	if got := sanitizeText("123456", 3); got != "123" {
		t.Fatalf("got %q", got)
	}
}

func TestCollectorCollectsFromInjectedFiles(t *testing.T) {
	root := t.TempDir()
	procRoot := filepath.Join(root, "proc")
	if err := os.MkdirAll(filepath.Join(procRoot, "net"), 0o755); err != nil {
		t.Fatal(err)
	}
	copies := map[string]string{
		"stat":    "proc/stat",
		"meminfo": "proc/meminfo",
		"loadavg": "proc/loadavg",
		"uptime":  "proc/uptime",
		"cpuinfo": "proc/cpuinfo",
		"net/dev": "proc/net/dev",
	}
	for target, source := range copies {
		data, err := os.ReadFile(filepath.Join("testdata", filepath.FromSlash(source)))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(procRoot, filepath.FromSlash(target)), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	latency := int64(12)
	loss := 33.3
	collector := &Collector{
		procRoot:   procRoot,
		sysRoot:    filepath.Join(root, "sys"),
		diskPath:   root,
		pingTarget: defaultPingTarget,
		version:    "test",
		sleep:      func(time.Duration) {},
		now:        func() time.Time { return time.Unix(1700000000, 0) },
		probe: func(string) *ProbeResult {
			return &ProbeResult{LatencyMs: &latency, PacketLossPct: &loss}
		},
	}
	metrics, err := collector.Collect()
	if err != nil {
		t.Fatal(err)
	}
	if metrics.Timestamp != 1700000000 {
		t.Fatalf("ts = %d", metrics.Timestamp)
	}
	if metrics.MemTotalBytes != 8000000*1024 || metrics.MemUsedBytes != 3000000*1024 {
		t.Fatalf("mem = %d/%d", metrics.MemUsedBytes, metrics.MemTotalBytes)
	}
	if metrics.NetRxTotalBytes != 1500 || metrics.NetTxTotalBytes != 2700 {
		t.Fatalf("net = %d/%d", metrics.NetRxTotalBytes, metrics.NetTxTotalBytes)
	}
	if metrics.UptimeSeconds != 12345 || metrics.CPUCores != 4 {
		t.Fatalf("uptime=%d cores=%d", metrics.UptimeSeconds, metrics.CPUCores)
	}
	if metrics.LatencyMs == nil || *metrics.LatencyMs != 12 || metrics.PacketLossPct == nil {
		t.Fatalf("probe not applied")
	}
	if metrics.OS == "" || metrics.Arch == "" || metrics.Virt == "" {
		t.Fatalf("os/arch/virt empty: %q %q %q", metrics.OS, metrics.Arch, metrics.Virt)
	}
	if metrics.DiskTotalBytes == 0 || metrics.DiskUsedBytes > metrics.DiskTotalBytes {
		t.Fatalf("disk = %d/%d", metrics.DiskUsedBytes, metrics.DiskTotalBytes)
	}
}
