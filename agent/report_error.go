package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"net"
	"strconv"
	"strings"
	"unicode"
)

/*
 * 上报失败诊断（2.9.1）：只把状态码、固定中文分类与服务端白名单错误信息
 * 写成单行，供安装窗口与日志排障。约束：
 * - 只读响应 JSON 的 error.message → error → message 第一个字符串字段；
 *   非 JSON/非字符串一律省略，不回显 HTML、纯文本或完整响应体；
 * - 服务端信息去控制字符、压成单行、命中自身 token 时替换为 ***，
 *   按 rune 截到 200 字符（含省略号）；
 * - 网络错误不打印 Go 原始错误（含 URL），只输出固定细分；
 * - 不改变上报请求、重试与退出码，只影响诊断文案。
 */

const reportMessageLimit = 200

// errRedirectNotAllowed 由 CheckRedirect 返回，用于把 3xx 归为网络类失败。
var errRedirectNotAllowed = errors.New("redirects are not allowed")

type reportErrorEnvelope struct {
	Error   json.RawMessage `json:"error"`
	Message json.RawMessage `json:"message"`
}

// extractServerMessage 按冻结优先级取服务端错误信息；任何非 JSON/非字符串都返回空。
func extractServerMessage(body []byte, token string) string {
	var envelope reportErrorEnvelope
	if err := json.Unmarshal(body, &envelope); err != nil {
		return ""
	}
	if value, ok := errorObjectMessage(envelope.Error); ok {
		return sanitizeServerMessage(value, token)
	}
	if value, ok := jsonString(envelope.Error); ok {
		return sanitizeServerMessage(value, token)
	}
	if value, ok := jsonString(envelope.Message); ok {
		return sanitizeServerMessage(value, token)
	}
	return ""
}

// errorObjectMessage 只接受 {"message":"..."} 形态的 error 对象。
func errorObjectMessage(raw json.RawMessage) (string, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return "", false
	}
	var object struct {
		Message json.RawMessage `json:"message"`
	}
	if err := json.Unmarshal(trimmed, &object); err != nil {
		return "", false
	}
	return jsonString(object.Message)
}

func jsonString(raw json.RawMessage) (string, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '"' {
		return "", false
	}
	var value string
	if err := json.Unmarshal(trimmed, &value); err != nil {
		return "", false
	}
	return value, true
}

// sanitizeServerMessage 单行化、脱敏并按 rune 截断，保证输出不超限。
func sanitizeServerMessage(value, token string) string {
	value = strings.Map(func(r rune) rune {
		// 控制字符（含 ESC）、Unicode Cf（零宽、RTL override、方向隔离符等）
		// 与 U+2028/U+2029 行分隔符统一替换为空格；随后压单行。
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || r == ' ' || r == ' ' {
			return ' '
		}
		return r
	}, strings.ToValidUTF8(value, ""))
	value = strings.Join(strings.Fields(value), " ")
	if token != "" {
		value = strings.ReplaceAll(value, token, "***")
	}
	runes := []rune(value)
	if len(runes) > reportMessageLimit {
		value = string(runes[:reportMessageLimit-1]) + "…"
	}
	return value
}

// reportFailureLine 生成唯一一行诊断；2xx 不应调用。
func reportFailureLine(outcome ReportOutcome) string {
	if outcome.Err != nil {
		return "report failed: network error" + networkErrorSuffix(outcome.Err)
	}
	line := "report failed: HTTP " + strconv.Itoa(outcome.Status) + " " + reportStatusReason(outcome.Status)
	if outcome.Message != "" {
		line += "：" + outcome.Message
	}
	return line
}

func reportStatusReason(status int) string {
	switch status {
	case 401:
		return "token 无效或已轮换"
	case 400:
		return "载荷无效或时钟偏差"
	case 409:
		return "采样时间戳重复或乱序"
	case 429:
		return "上报过于频繁（约 60 秒周期，稍后重试）"
	default:
		if status >= 500 && status <= 599 {
			return "服务暂不可用"
		}
		return "未预期响应"
	}
}

// networkErrorSuffix 只输出固定细分，绝不拼接原始错误（可能含 URL/地址）。
func networkErrorSuffix(err error) string {
	switch {
	case errors.Is(err, errRedirectNotAllowed):
		return "：redirect"
	case isTimeoutError(err):
		return "：timeout"
	case isTLSError(err):
		return "：tls"
	case isConnectionError(err):
		return "：connection"
	default:
		return ""
	}
}

func isTimeoutError(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

func isTLSError(err error) bool {
	var recordErr tls.RecordHeaderError
	if errors.As(err, &recordErr) {
		return true
	}
	var verifyErr *tls.CertificateVerificationError
	if errors.As(err, &verifyErr) {
		return true
	}
	var unknownAuthority x509.UnknownAuthorityError
	if errors.As(err, &unknownAuthority) {
		return true
	}
	var hostnameErr x509.HostnameError
	if errors.As(err, &hostnameErr) {
		return true
	}
	var invalidCert x509.CertificateInvalidError
	if errors.As(err, &invalidCert) {
		return true
	}
	var systemRoots x509.SystemRootsError
	return errors.As(err, &systemRoots)
}

func isConnectionError(err error) bool {
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return true
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) {
		return true
	}
	var dnsErr *net.DNSError
	return errors.As(err, &dnsErr)
}
