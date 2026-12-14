package main

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

const (
	upgradeMaxDownloadBytes int64 = 32 << 20
	upgradeDialTimeout            = 10 * time.Second
	upgradeDownloadTimeout        = 120 * time.Second
)

// newUpgradeHTTPClient 是升级专用的独立客户端：禁代理、拒绝重定向、TLS 默认校验（>=1.2）、
// 禁自动压缩；rootCAs 仅供单测注入自签证书，生产传 nil 使用系统根证书。
func newUpgradeHTTPClient(dialTimeout, totalTimeout time.Duration, rootCAs *x509.CertPool) *http.Client {
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
	if rootCAs != nil {
		tlsConfig.RootCAs = rootCAs
	}
	transport := &http.Transport{
		Proxy:               nil,
		DialContext:         (&net.Dialer{Timeout: dialTimeout}).DialContext,
		TLSHandshakeTimeout: dialTimeout,
		TLSClientConfig:     tlsConfig,
		DisableCompression:  true,
		DisableKeepAlives:   true,
	}
	return &http.Client{
		Timeout:   totalTimeout,
		Transport: transport,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return errors.New("redirects are not allowed")
		},
	}
}

// download 流式下载到 0600 新文件，返回实际字节数与 SHA-256。
// 超过 maxDownloadBytes、非 200、非 identity 编码、Content-Length 不符、网络/超时都立即中止并删除半成品。
func (m *UpgradeManager) download(ctx context.Context, rawURL, filePath string) (int64, [32]byte, *upgradeError) {
	var empty [32]byte
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Host == "" || !strings.EqualFold(parsed.Scheme, "https") {
		return 0, empty, newUpgradeError(upgradeErrorOriginInvalid)
	}
	client := newUpgradeHTTPClient(m.dialTimeout, m.downloadTimeout, m.tlsRootCAs)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return 0, empty, newUpgradeError(upgradeErrorDownloadFailed)
	}
	request.Header.Set("Accept-Encoding", "identity")
	response, err := client.Do(request)
	if err != nil {
		return 0, empty, classifyDownloadError(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
		return 0, empty, newUpgradeError(upgradeErrorDownloadFailed)
	}
	encoding := strings.ToLower(strings.TrimSpace(response.Header.Get("Content-Encoding")))
	if encoding != "" && encoding != "identity" {
		return 0, empty, newUpgradeError(upgradeErrorDownloadFailed)
	}
	if response.ContentLength > m.maxDownloadBytes {
		return 0, empty, newUpgradeError(upgradeErrorSizeExceeded)
	}
	file, openErr := os.OpenFile(filePath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if openErr != nil {
		return 0, empty, mapWriteError(openErr)
	}
	complete := false
	defer func() {
		_ = file.Close()
		if !complete {
			_ = os.Remove(filePath)
		}
	}()

	hasher := sha256.New()
	buffer := make([]byte, 32*1024)
	var total int64
	for {
		count, readErr := response.Body.Read(buffer)
		if count > 0 {
			total += int64(count)
			if total > m.maxDownloadBytes {
				return 0, empty, newUpgradeError(upgradeErrorSizeExceeded)
			}
			written, writeErr := file.Write(buffer[:count])
			if writeErr != nil {
				return 0, empty, mapWriteError(writeErr)
			}
			if written != count {
				return 0, empty, newUpgradeError(upgradeErrorInternalError)
			}
			_, _ = hasher.Write(buffer[:count])
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return 0, empty, classifyDownloadError(readErr)
		}
	}
	if response.ContentLength >= 0 && total != response.ContentLength {
		return 0, empty, newUpgradeError(upgradeErrorDownloadFailed)
	}
	if err := file.Sync(); err != nil {
		return 0, empty, mapWriteError(err)
	}
	if err := file.Close(); err != nil {
		return 0, empty, newUpgradeError(upgradeErrorInternalError)
	}
	var digest [32]byte
	copy(digest[:], hasher.Sum(nil))
	complete = true
	return total, digest, nil
}

func classifyDownloadError(err error) *upgradeError {
	if errors.Is(err, context.DeadlineExceeded) {
		return newUpgradeError(upgradeErrorTimeout)
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return newUpgradeError(upgradeErrorTimeout)
	}
	return newUpgradeError(upgradeErrorDownloadFailed)
}
