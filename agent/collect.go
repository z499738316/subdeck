package main

import (
	"bufio"
	"errors"
	"io"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Metrics 与上报白名单字段一一对应；可选字段用指针表示「未探测/不可用」。
type Metrics struct {
	Timestamp       int64
	CPUPct          float64
	Load1           float64
	Load5           float64
	Load15          float64
	MemTotalBytes   uint64
	MemUsedBytes    uint64
	DiskTotalBytes  uint64
	DiskUsedBytes   uint64
	NetRxTotalBytes uint64
	NetTxTotalBytes uint64
	UptimeSeconds   uint64
	OS              string
	OSVersion       string
	Arch            string
	IP              string
	CPUCores        int
	Virt            string
	LatencyMs       *int64
	PacketLossPct   *float64
}

type cpuSample struct {
	total uint64
	idle  uint64
}

// Collector 采集主机指标；路径与时钟可注入，便于单测。
type Collector struct {
	procRoot   string
	sysRoot    string
	diskPath   string
	pingTarget string
	version    string
	sleep      func(time.Duration)
	now        func() time.Time
	probe      func(string) *ProbeResult
}

// NewCollector 按配置创建采集器。
func NewCollector(cfg *Config, agentVersion string) *Collector {
	osInfo := detectOS("")
	diskPath := "/"
	if osInfo.Kind == osKindDSM && pathExists("/volume1") {
		diskPath = "/volume1"
	}
	return &Collector{
		procRoot:   "/proc",
		sysRoot:    "/sys",
		diskPath:   diskPath,
		pingTarget: cfg.PingTarget,
		version:    agentVersion,
		sleep:      time.Sleep,
		now:        time.Now,
		probe:      probeICMP,
	}
}

// Collect 采集一个周期的全部指标。任一必需指标读取失败都返回错误，不发送半截载荷。
func (c *Collector) Collect() (Metrics, error) {
	first, err := readCPUStatFile(filepath.Join(c.procRoot, "stat"))
	if err != nil {
		return Metrics{}, err
	}
	c.sleep(200 * time.Millisecond)
	second, err := readCPUStatFile(filepath.Join(c.procRoot, "stat"))
	if err != nil {
		return Metrics{}, err
	}

	memTotal, memUsed, err := readMemInfoFile(filepath.Join(c.procRoot, "meminfo"))
	if err != nil {
		return Metrics{}, err
	}
	load1, load5, load15, err := readLoadAvgFile(filepath.Join(c.procRoot, "loadavg"))
	if err != nil {
		return Metrics{}, err
	}
	uptime, err := readUptimeFile(filepath.Join(c.procRoot, "uptime"))
	if err != nil {
		return Metrics{}, err
	}
	rx, tx, err := readNetDevFile(filepath.Join(c.procRoot, "net", "dev"))
	if err != nil {
		return Metrics{}, err
	}
	diskTotal, diskUsed, err := diskUsage(c.diskPath)
	if err != nil {
		return Metrics{}, errors.New("磁盘信息不可读")
	}
	cores := readCPUCoresFile(filepath.Join(c.procRoot, "cpuinfo"))
	if cores <= 0 {
		cores = runtime.NumCPU()
	}
	osInfo := detectOS("")
	metrics := Metrics{
		Timestamp:       c.now().Unix(),
		CPUPct:          roundTo(first, second),
		Load1:           load1,
		Load5:           load5,
		Load15:          load15,
		MemTotalBytes:   memTotal,
		MemUsedBytes:    memUsed,
		DiskTotalBytes:  diskTotal,
		DiskUsedBytes:   diskUsed,
		NetRxTotalBytes: rx,
		NetTxTotalBytes: tx,
		UptimeSeconds:   uptime,
		OS:              sanitizeText(osInfo.Name, 64),
		OSVersion:       sanitizeText(osInfo.Version, 64),
		Arch:            sanitizeText(archName(runtime.GOARCH), 32),
		IP:              primaryIPv4(),
		CPUCores:        cores,
		Virt:            detectVirt("", c.procRoot, c.sysRoot),
	}
	if metrics.OS == "" {
		metrics.OS = "unknown"
	}
	if probe := c.probe(c.pingTarget); probe != nil {
		metrics.LatencyMs = probe.LatencyMs
		metrics.PacketLossPct = probe.PacketLossPct
	}
	return metrics, nil
}

func roundTo(first, second cpuSample) float64 {
	value := cpuPercent(first, second)
	return math.Round(value*10) / 10
}

func readCPUStatFile(path string) (cpuSample, error) {
	file, err := os.Open(path)
	if err != nil {
		return cpuSample{}, errors.New("CPU 统计不可读")
	}
	defer file.Close()
	return readCPUStat(file)
}

func readCPUStat(reader io.Reader) (cpuSample, error) {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "cpu ") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 5 {
			return cpuSample{}, errors.New("CPU 统计格式无效")
		}
		var values []uint64
		for _, field := range fields[1:] {
			value, err := strconv.ParseUint(field, 10, 64)
			if err != nil {
				return cpuSample{}, errors.New("CPU 统计格式无效")
			}
			values = append(values, value)
		}
		var total uint64
		for _, value := range values {
			total += value
		}
		idle := values[3]
		if len(values) > 4 {
			idle += values[4]
		}
		return cpuSample{total: total, idle: idle}, nil
	}
	return cpuSample{}, errors.New("CPU 统计缺失")
}

func cpuPercent(first, second cpuSample) float64 {
	if second.total <= first.total {
		return 0
	}
	totalDelta := second.total - first.total
	idleDelta := uint64(0)
	if second.idle > first.idle {
		idleDelta = second.idle - first.idle
	}
	if idleDelta >= totalDelta {
		return 0
	}
	value := float64(totalDelta-idleDelta) / float64(totalDelta) * 100
	if value < 0 {
		return 0
	}
	if value > 100 {
		return 100
	}
	return value
}

func readMemInfoFile(path string) (uint64, uint64, error) {
	file, err := os.Open(path)
	if err != nil {
		return 0, 0, errors.New("内存信息不可读")
	}
	defer file.Close()
	return readMemInfo(file)
}

func readMemInfo(reader io.Reader) (uint64, uint64, error) {
	values := map[string]uint64{}
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		colon := strings.IndexByte(line, ':')
		if colon <= 0 {
			continue
		}
		key := line[:colon]
		fields := strings.Fields(line[colon+1:])
		if len(fields) == 0 {
			continue
		}
		value, err := strconv.ParseUint(fields[0], 10, 64)
		if err != nil {
			continue
		}
		values[key] = value * 1024
	}
	total := values["MemTotal"]
	if total == 0 {
		return 0, 0, errors.New("MemTotal 缺失")
	}
	available, ok := values["MemAvailable"]
	if !ok {
		available = values["MemFree"] + values["Buffers"] + values["Cached"]
	}
	if available > total {
		available = total
	}
	return total, total - available, nil
}

func readLoadAvgFile(path string) (float64, float64, float64, error) {
	file, err := os.Open(path)
	if err != nil {
		return 0, 0, 0, errors.New("负载信息不可读")
	}
	defer file.Close()
	return readLoadAvg(file)
}

func readLoadAvg(reader io.Reader) (float64, float64, float64, error) {
	data, err := io.ReadAll(io.LimitReader(reader, 1024))
	if err != nil {
		return 0, 0, 0, errors.New("负载信息不可读")
	}
	fields := strings.Fields(string(data))
	if len(fields) < 3 {
		return 0, 0, 0, errors.New("负载信息格式无效")
	}
	loads := make([]float64, 3)
	for index := 0; index < 3; index++ {
		value, err := strconv.ParseFloat(fields[index], 64)
		if err != nil || value < 0 || math.IsInf(value, 0) || math.IsNaN(value) {
			return 0, 0, 0, errors.New("负载信息格式无效")
		}
		loads[index] = value
	}
	return loads[0], loads[1], loads[2], nil
}

func readUptimeFile(path string) (uint64, error) {
	file, err := os.Open(path)
	if err != nil {
		return 0, errors.New("运行时长不可读")
	}
	defer file.Close()
	return readUptime(file)
}

func readUptime(reader io.Reader) (uint64, error) {
	data, err := io.ReadAll(io.LimitReader(reader, 1024))
	if err != nil {
		return 0, errors.New("运行时长不可读")
	}
	fields := strings.Fields(string(data))
	if len(fields) == 0 {
		return 0, errors.New("运行时长格式无效")
	}
	value, err := strconv.ParseFloat(fields[0], 64)
	if err != nil || value < 0 {
		return 0, errors.New("运行时长格式无效")
	}
	return uint64(value), nil
}

func readCPUCoresFile(path string) int {
	file, err := os.Open(path)
	if err != nil {
		return 0
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	count := 0
	for scanner.Scan() {
		if strings.HasPrefix(scanner.Text(), "processor") {
			count++
		}
	}
	return count
}

func diskUsage(path string) (uint64, uint64, error) {
	var stat syscall.Statfs_t
	if err := syscall.Statfs(path, &stat); err != nil {
		return 0, 0, err
	}
	blockSize := uint64(stat.Bsize)
	total := stat.Blocks * blockSize
	used := (stat.Blocks - stat.Bfree) * blockSize
	if used > total {
		used = total
	}
	return total, used, nil
}

func pathExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// sanitizeText 去掉控制字符并按 rune 截断，避免非法 JSON/上报字段超长。
func sanitizeText(value string, max int) string {
	value = strings.ToValidUTF8(value, "")
	var builder strings.Builder
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			continue
		}
		builder.WriteRune(r)
	}
	result := strings.TrimSpace(builder.String())
	runes := []rune(result)
	if len(runes) > max {
		result = string(runes[:max])
	}
	return result
}
