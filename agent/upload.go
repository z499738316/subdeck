package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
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
	TS              int64                 `json:"ts"`
	CPUPct          float64               `json:"cpu_pct"`
	Load1           float64               `json:"load1"`
	Load5           float64               `json:"load5"`
	Load15          float64               `json:"load15"`
	MemTotalBytes   uint64                `json:"mem_total_bytes"`
	MemUsedBytes    uint64                `json:"mem_used_bytes"`
	DiskTotalBytes  uint64                `json:"disk_total_bytes"`
	DiskUsedBytes   uint64                `json:"disk_used_bytes"`
	NetRxTotalBytes uint64                `json:"net_rx_total_bytes"`
	NetTxTotalBytes uint64                `json:"net_tx_total_bytes"`
	UptimeSeconds   uint64                `json:"uptime_seconds"`
	OS              string                `json:"os"`
	OSVersion       string                `json:"os_version"`
	Arch            string                `json:"arch"`
	IP              string                `json:"ip,omitempty"`
	AgentVersion    string                `json:"agent_version,omitempty"`
	CPUCores        int                   `json:"cpu_cores,omitempty"`
	Virt            string                `json:"virt,omitempty"`
	LatencyMs       *int64                `json:"latency_ms,omitempty"`
	PacketLossPct   *float64              `json:"packet_loss_pct,omitempty"`
	UpgradeResult   *upgradeResultPayload `json:"upgrade_result,omitempty"`
}

// upgradeResultPayload 对应 01 §4.3 的 upgrade_result；只在升级尝试后的下一次上报携带。
type upgradeResultPayload struct {
	From   string `json:"from"`
	To     string `json:"to"`
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
}

// ReportOutcome 汇总一次上报：Err 非空表示未拿到 HTTP 响应（网络/TLS/重定向）。
// ResultIncluded 表示请求体带了 upgrade_result；ResultAccepted 表示结果被 2xx 接受；
// ResultRejected 表示旧服务端 400 后去字段重试仍失败，结果应丢弃。
type ReportOutcome struct {
	Status         int
	Err            error
	Message        string
	Upgrade        *UpgradeInstruction
	ResultIncluded bool
	ResultAccepted bool
	ResultRejected bool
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
		endpoint: strings.TrimRight(cfg.BaseURL, "/") + "/api/v1/host/report",
		token:    cfg.Token,
		version:  agentVersion,
		client: &http.Client{
			Timeout:   reportTimeout,
			Transport: transport,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
				return errRedirectNotAllowed
			},
		},
	}
}

// Report 发送一次上报，不携带升级结果（兼容既有调用）。
func (r *Reporter) Report(ctx context.Context, metrics Metrics) ReportOutcome {
	return r.ReportWithResult(ctx, metrics, nil)
}

// ReportWithResult 发送一次上报；pending 非空时携带 upgrade_result。
// 200 响应体最多读取 64 KiB，严格解析可选 upgrade。旧服务端对未知字段返回 400 时，
// 去掉 upgrade_result 重试一次（只一次），仍失败则丢弃结果，不影响正常上报。
func (r *Reporter) ReportWithResult(ctx context.Context, metrics Metrics, pending *UpgradeResult) ReportOutcome {
	payload := buildReportPayload(metrics, r.version)
	result := buildUpgradeResultPayload(pending)
	payload.UpgradeResult = result
	outcome := r.send(ctx, payload)
	outcome.ResultIncluded = result != nil
	if result != nil && outcome.Err == nil && outcome.Status == http.StatusBadRequest {
		payload.UpgradeResult = nil
		retried := r.send(ctx, payload)
		retried.ResultIncluded = true
		retried.ResultRejected = true
		return retried
	}
	if result != nil && outcome.Err == nil && outcome.Status >= 200 && outcome.Status < 300 {
		outcome.ResultAccepted = true
	}
	return outcome
}

func (r *Reporter) send(ctx context.Context, payload reportPayload) ReportOutcome {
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
	responseBody, _ := io.ReadAll(io.LimitReader(response.Body, reportBodyLimit))
	_ = response.Body.Close()
	outcome := ReportOutcome{Status: response.StatusCode}
	if response.StatusCode == http.StatusOK {
		outcome.Upgrade = parseUpgradeInstruction(responseBody)
	} else if response.StatusCode < 200 || response.StatusCode >= 300 {
		// 只提取白名单服务端信息（脱敏、截断），不保留原始响应体。
		outcome.Message = extractServerMessage(responseBody, r.token)
	}
	return outcome
}

// parseUpgradeInstruction 严格解析可选 upgrade：未知键忽略，任何已知字段类型不对视为无指令。
func parseUpgradeInstruction(body []byte) *UpgradeInstruction {
	var envelope struct {
		Upgrade json.RawMessage `json:"upgrade"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		return nil
	}
	if len(envelope.Upgrade) == 0 || bytes.Equal(bytes.TrimSpace(envelope.Upgrade), []byte("null")) {
		return nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(envelope.Upgrade, &fields); err != nil {
		return nil
	}
	readString := func(key string) (string, bool) {
		raw, ok := fields[key]
		if !ok {
			return "", true
		}
		if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
			return "", false
		}
		var value string
		if err := json.Unmarshal(raw, &value); err != nil {
			return "", false
		}
		return value, true
	}
	version, ok := readString("version")
	if !ok {
		return nil
	}
	rawURL, ok := readString("url")
	if !ok {
		return nil
	}
	sha256Value, ok := readString("sha256")
	if !ok {
		return nil
	}
	arch, ok := readString("arch")
	if !ok {
		return nil
	}
	signature, ok := readString("signature")
	if !ok {
		return nil
	}
	return &UpgradeInstruction{Version: version, URL: rawURL, SHA256: sha256Value, Arch: arch, Signature: signature}
}

func buildUpgradeResultPayload(result *UpgradeResult) *upgradeResultPayload {
	if result == nil {
		return nil
	}
	if _, ok := parseAgentVersion(result.From); !ok {
		return nil
	}
	if _, ok := parseAgentVersion(result.To); !ok {
		return nil
	}
	if result.Status != "success" && result.Status != "failed" {
		return nil
	}
	errorCode := result.Error
	if result.Status == "success" {
		errorCode = ""
	} else if !validUpgradeErrorCode(errorCode) {
		return nil
	}
	return &upgradeResultPayload{
		From:   result.From,
		To:     result.To,
		Status: result.Status,
		Error:  errorCode,
	}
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
