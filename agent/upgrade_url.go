package main

import (
	"net"
	"net/url"
	"strconv"
	"strings"
)

const maxUpgradeURLLength = 2048

// validateUpgradeURL 校验服务端下发的升级地址：
// HTTPS、与配置基地址同源、基地址路径只允许空或 /deck、路径为
// <basePath>/api/v1/host/agent/<version>/<arch>（兼容旧无 v1 路径；服务端 4.1 起只下发 v1）。
func validateUpgradeURL(baseURL, rawURL, version, arch string) *upgradeError {
	originInvalid := newUpgradeError(upgradeErrorOriginInvalid)
	if _, ok := parseAgentVersion(version); !ok {
		return newUpgradeError(upgradeErrorVersionMismatch)
	}
	if arch != "linux-amd64" && arch != "linux-arm64" {
		return newUpgradeError(upgradeErrorArchMismatch)
	}
	if baseURL == "" || len(baseURL) > maxUpgradeURLLength || hasControlOrSpace(baseURL) ||
		strings.Contains(baseURL, "\\") || strings.ContainsAny(baseURL, "?#") {
		return originInvalid
	}
	base, err := url.Parse(baseURL)
	if err != nil || base.Host == "" || base.Opaque != "" || base.User != nil {
		return originInvalid
	}
	if !strings.EqualFold(base.Scheme, "https") {
		return originInvalid
	}
	if base.RawQuery != "" || base.ForceQuery || base.Fragment != "" || base.RawFragment != "" {
		return originInvalid
	}
	if base.RawPath != "" || strings.Contains(base.Path, "%") || strings.Contains(base.Path, "\\") || strings.Contains(base.Path, "..") {
		return originInvalid
	}
	basePath := base.Path
	if basePath == "/" {
		basePath = ""
	} else if strings.HasSuffix(basePath, "/") {
		basePath = strings.TrimSuffix(basePath, "/")
	}
	if basePath != "" && basePath != "/deck" {
		return originInvalid
	}
	baseOrigin, ok := normalizedOrigin(base)
	if !ok {
		return originInvalid
	}

	if rawURL == "" || len(rawURL) > maxUpgradeURLLength || hasControlOrSpace(rawURL) ||
		strings.Contains(rawURL, "\\") || strings.ContainsAny(rawURL, "?#") {
		return originInvalid
	}
	if strings.Contains(strings.ToLower(rawURL), "%2e") {
		return originInvalid
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Host == "" || parsed.Opaque != "" || parsed.User != nil {
		return originInvalid
	}
	if !strings.EqualFold(parsed.Scheme, "https") {
		return originInvalid
	}
	if parsed.RawQuery != "" || parsed.ForceQuery || parsed.Fragment != "" || parsed.RawFragment != "" {
		return originInvalid
	}
	// 升级路径固定为 ASCII 明文；任何百分号转义（含 %2e）都拒绝，避免编码歧义。
	if parsed.RawPath != "" || strings.Contains(parsed.Path, "%") || strings.Contains(parsed.Path, "\\") || strings.Contains(parsed.Path, "..") {
		return originInvalid
	}
	parsedOrigin, ok := normalizedOrigin(parsed)
	if !ok || parsedOrigin != baseOrigin {
		return originInvalid
	}
	expectedV1 := basePath + "/api/v1/host/agent/" + version + "/" + arch
	expectedLegacy := basePath + "/api/host/agent/" + version + "/" + arch
	if parsed.Path != expectedV1 && parsed.Path != expectedLegacy {
		return originInvalid
	}
	return nil
}

// normalizedOrigin 归一 scheme=https 的 host+port：hostname 小写、去尾点、IPv6 规范化；
// 端口缺省为 443，显式 443 与缺省等价。
func normalizedOrigin(value *url.URL) (string, bool) {
	hostname := value.Hostname()
	if hostname == "" || strings.Contains(hostname, "%") || strings.HasSuffix(value.Host, ":") {
		return "", false
	}
	host := strings.ToLower(hostname)
	if strings.Contains(host, ":") {
		ip := net.ParseIP(host)
		if ip == nil {
			return "", false
		}
		host = ip.String()
	} else {
		host = strings.TrimRight(host, ".")
		if host == "" || strings.Contains(host, "..") {
			return "", false
		}
		for _, r := range host {
			valid := r == '.' || r == '-' || r == '_' ||
				(r >= '0' && r <= '9') || (r >= 'a' && r <= 'z')
			if !valid {
				return "", false
			}
		}
	}
	port := value.Port()
	if port == "" {
		port = "443"
	} else {
		for _, r := range port {
			if r < '0' || r > '9' {
				return "", false
			}
		}
		number, err := strconv.Atoi(port)
		if err != nil || number < 1 || number > 65535 {
			return "", false
		}
		port = strconv.Itoa(number)
	}
	return host + ":" + port, true
}
