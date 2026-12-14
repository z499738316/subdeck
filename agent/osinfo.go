package main

import (
	"os"
	"path/filepath"
	"strings"
)

type osKind int

const (
	osKindUnknown osKind = iota
	osKindDebian
	osKindUbuntu
	osKindCentOS
	osKindOpenWrt
	osKindDSM
)

// OSInfo 是上报用的系统名称与版本；无法识别时 Name 为 unknown。
type OSInfo struct {
	Kind    osKind
	Name    string
	Version string
}

func detectOS(root string) OSInfo {
	if info, ok := detectOpenWrt(root); ok {
		return info
	}
	if info, ok := detectDSM(root); ok {
		return info
	}
	if info, ok := detectOSRelease(root); ok {
		return info
	}
	return OSInfo{Kind: osKindUnknown, Name: "unknown"}
}

func detectOpenWrt(root string) (OSInfo, bool) {
	releasePath := under(root, "/etc/openwrt_release")
	if !pathExists(releasePath) && !pathExists(under(root, "/etc/openwrt_version")) {
		return OSInfo{}, false
	}
	values := readKeyValueFile(releasePath)
	version := firstNonEmpty(values["DISTRIB_RELEASE"], values["DISTRIB_VERSION"])
	if version == "" {
		if data, err := os.ReadFile(under(root, "/etc/openwrt_version")); err == nil {
			version = strings.TrimSpace(string(data))
		}
	}
	return OSInfo{Kind: osKindOpenWrt, Name: "OpenWrt", Version: version}, true
}

func detectDSM(root string) (OSInfo, bool) {
	if !pathExists(under(root, "/etc/synoinfo.conf")) {
		return OSInfo{}, false
	}
	values := readKeyValueFile(under(root, "/etc.defaults/VERSION"))
	if len(values) == 0 {
		values = readKeyValueFile(under(root, "/etc/VERSION"))
	}
	version := firstNonEmpty(
		values["productversion"],
		joinVersion(values["majorversion"], values["minorversion"], values["micro"]),
		joinVersion(values["major"], values["minor"], values["micro"]),
	)
	return OSInfo{Kind: osKindDSM, Name: "Synology DSM", Version: version}, true
}

func detectOSRelease(root string) (OSInfo, bool) {
	values := readKeyValueFile(under(root, "/etc/os-release"))
	if len(values) == 0 {
		values = readKeyValueFile(under(root, "/usr/lib/os-release"))
	}
	if len(values) == 0 {
		return OSInfo{}, false
	}
	id := strings.ToLower(strings.TrimSpace(values["ID"]))
	switch id {
	case "debian":
		return OSInfo{Kind: osKindDebian, Name: "Debian", Version: osReleaseVersion(values)}, true
	case "ubuntu":
		return OSInfo{Kind: osKindUbuntu, Name: "Ubuntu", Version: osReleaseVersion(values)}, true
	case "centos":
		return OSInfo{Kind: osKindCentOS, Name: "CentOS", Version: osReleaseVersion(values)}, true
	}
	name := strings.TrimSpace(values["NAME"])
	if name == "" {
		name = strings.TrimSpace(values["ID"])
	}
	if name == "" {
		return OSInfo{Kind: osKindUnknown, Name: "unknown"}, true
	}
	return OSInfo{Kind: osKindUnknown, Name: name, Version: osReleaseVersion(values)}, true
}

func osReleaseVersion(values map[string]string) string {
	return firstNonEmpty(values["VERSION_ID"], values["VERSION"])
}

func joinVersion(parts ...string) string {
	var joined []string
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			joined = append(joined, part)
		}
	}
	return strings.Join(joined, ".")
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

// readKeyValueFile 按数据解析 KEY=value 文件（os-release/openwrt_release/VERSION），
// 不 source、不执行任何内容；忽略无法识别的行。
func readKeyValueFile(path string) map[string]string {
	values := map[string]string{}
	data, err := os.ReadFile(path)
	if err != nil {
		return values
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		index := strings.IndexByte(line, '=')
		if index <= 0 {
			continue
		}
		key := strings.TrimSpace(line[:index])
		value := strings.TrimSpace(line[index+1:])
		value = unquoteValue(value)
		if key != "" {
			values[key] = value
		}
	}
	return values
}

func unquoteValue(value string) string {
	if len(value) >= 2 {
		if (value[0] == '"' && value[len(value)-1] == '"') ||
			(value[0] == '\'' && value[len(value)-1] == '\'') {
			return value[1 : len(value)-1]
		}
	}
	return value
}

func under(root, absolute string) string {
	if root == "" {
		return absolute
	}
	return filepath.Join(root, absolute)
}

func archName(goarch string) string {
	switch goarch {
	case "amd64":
		return "x86_64"
	case "arm64":
		return "aarch64"
	default:
		return goarch
	}
}
