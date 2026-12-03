package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

const (
	reportTimeout     = 10 * time.Second
	reportDialTimeout = 5 * time.Second
	reportBodyLimit   = 64 * 1024
)

// reportPayload 严格对应 01 §6.4 上报白名单；未知字段、token、主机 ID 都不在这里。
type reportPayload struct {
	TS              int64    `json:"ts"`
	CPUPct          float64  `json:"cpu_pct"`
	Load1           float64  `json:"load1"`
	Load5           float64  `json:"load5"`
	Load15          float64  `json:"load15"`
	MemTotalBytes   uint64   `json:"mem_total_bytes"`
	MemUsedBytes    uint64   `json:"mem_used_bytes"`
	DiskTotalBytes  uint64   `json:"disk_total_bytes"`
	DiskUsedBytes   uint64   `json:"disk_used_bytes"`
	NetRxTotalBytes uint64   `json:"net_rx_total_bytes"`
	NetTxTotalBytes uint64   `json:"net_tx_total_bytes"`
	UptimeSeconds   uint64   `json:"uptime_seconds"`
	OS              string   `json:"os"`
	OSVersion       string   `json:"os_version"`
	Arch            string   `json:"arch"`
	IP              string   `json:"ip,omitempty"`
	AgentVersion    string   `json:"agent_version,omitempty"`
	CPUCores        int      `json:"cpu_cores,omitempty"`
	Virt            string   `json:"virt,omitempty"`
	LatencyMs       *int64   `json:"latency_ms,omitempty"`
	PacketLossPct   *float64 `json:"packet_loss_pct,omitempty"`
}

// ReportOutcome 汇总一次上报：Err 非空表示未拿到 HTTP 响应（网络/TLS/重定向）。
type ReportOutcome struct {
	Status int
	Err    error
}

type Reporter struct {
	endpoint string
	token    string
	version  string
	client   *http.Client
}

// NewReporter 创建上报客户端。TLS 默认校验、拒绝 3xx、连接与总超时、响应体限额。
func NewReporter(cfg *Config, agentVersion string) *Reporter {
	transport := &http.Transport{
		Proxy:               nil,
		DialContext:         (&net.Dialer{Timeout: reportDialTimeout}).DialContext,
		TLSHandshakeTimeout: reportDialTimeout,
		TLSClientConfig:     &tls.Config{MinVersion: tls.VersionTLS12},
		DisableKeepAlives:   true,
	}
	return &Reporter{
		endpoint: strings.TrimRight(cfg.BaseURL, "/") + "/api/host/report",
		token:    cfg.Token,
		version:  agentVersion,
		client: &http.Client{
			Timeout:   reportTimeout,
			Transport: transport,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
				return errors.New("redirects are not allowed")
			},
		},
	}
}

// Report 发送一次上报。响应体最多读取 64 KiB 后丢弃，不解析、不记录。
func (r *Reporter) Report(ctx context.Context, metrics Metrics) ReportOutcome {
	payload := buildReportPayload(metrics, r.version)
	body, err := json.Marshal(payload)
	if err != nil {
		return ReportOutcome{Err: err}
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, r.endpoint, bytes.NewReader(body))
	if err != nil {
		return ReportOutcome{Err: err}
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+r.token)
	request.Header.Set("User-Agent", "subdeck-agent/"+sanitizeText(r.version, 32))
	response, err := r.client.Do(request)
	if err != nil {
		return ReportOutcome{Err: err}
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, reportBodyLimit))
	_ = response.Body.Close()
	return ReportOutcome{Status: response.StatusCode}
}

func buildReportPayload(metrics Metrics, version string) reportPayload {
	return reportPayload{
		TS:              metrics.Timestamp,
		CPUPct:          metrics.CPUPct,
		Load1:           metrics.Load1,
		Load5:           metrics.Load5,
		Load15:          metrics.Load15,
		MemTotalBytes:   metrics.MemTotalBytes,
		MemUsedBytes:    metrics.MemUsedBytes,
		DiskTotalBytes:  metrics.DiskTotalBytes,
		DiskUsedBytes:   metrics.DiskUsedBytes,
		NetRxTotalBytes: metrics.NetRxTotalBytes,
		NetTxTotalBytes: metrics.NetTxTotalBytes,
		UptimeSeconds:   metrics.UptimeSeconds,
		OS:              sanitizeText(metrics.OS, 64),
		OSVersion:       sanitizeText(metrics.OSVersion, 64),
		Arch:            sanitizeText(metrics.Arch, 32),
		IP:              metrics.IP,
		AgentVersion:    sanitizeText(version, 32),
		CPUCores:        metrics.CPUCores,
		Virt:            metrics.Virt,
		LatencyMs:       metrics.LatencyMs,
		PacketLossPct:   metrics.PacketLossPct,
	}
}

// outcomeExitCode 映射退出码：0 成功；3 401；4 400；其余（含网络错误）2。
func outcomeExitCode(outcome ReportOutcome) int {
	if outcome.Err != nil {
		return exitNetworkError
	}
	switch {
	case outcome.Status >= 200 && outcome.Status < 300:
		return exitOK
	case outcome.Status == http.StatusUnauthorized:
		return exitUnauthorized
	case outcome.Status == http.StatusBadRequest:
		return exitBadRequest
	default:
		return exitNetworkError
	}
}
