package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"strconv"
	"strings"
	"syscall"
)

const (
	defaultConfigPath      = "/etc/subdeck-agent/config"
	defaultPingTarget      = "223.5.5.5"
	defaultIntervalSeconds = 60
	maxConfigBytes         = 8 * 1024
)

// Config 是采集器运行所需的全部本地配置。只从 600 配置文件读取，不从 argv/env 读取。
type Config struct {
	BaseURL         string
	Token           string
	IntervalSeconds int
	PingTarget      string
}

// LoadConfig 读取并校验配置文件；支持 JSON 与 key=value 两种格式。
// 配置文件必须由 root 所有、权限严格 0600、是普通文件且不是符号链接。
func LoadConfig(path string) (*Config, error) {
	return loadConfig(path, 0)
}

// loadConfig 是 LoadConfig 的内部实现；requiredOwnerUID 仅用于单测注入属主期望，
// 生产入口 LoadConfig 始终要求 root(uid 0)。
func loadConfig(path string, requiredOwnerUID uint32) (*Config, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, errors.New("配置文件不存在或不可读")
	}
	if err := validateConfigFileInfo(info, requiredOwnerUID); err != nil {
		return nil, err
	}
	if info.Size() > maxConfigBytes {
		return nil, errors.New("配置文件过大")
	}
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		if errors.Is(err, syscall.ELOOP) {
			return nil, errors.New("配置文件不安全：不允许符号链接")
		}
		return nil, errors.New("配置文件不可读")
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil {
		return nil, errors.New("配置文件不可读")
	}
	if err := validateConfigFileInfo(opened, requiredOwnerUID); err != nil {
		return nil, err
	}
	if opened.Size() > maxConfigBytes {
		return nil, errors.New("配置文件过大")
	}
	data, err := io.ReadAll(io.LimitReader(file, maxConfigBytes+1))
	if err != nil {
		return nil, errors.New("配置文件不可读")
	}
	if len(data) > maxConfigBytes {
		return nil, errors.New("配置文件过大")
	}
	return ParseConfig(data)
}

func validateConfigFileInfo(info os.FileInfo, requiredOwnerUID uint32) error {
	mode := info.Mode()
	if mode&os.ModeSymlink != 0 {
		return errors.New("配置文件不安全：不允许符号链接")
	}
	if !mode.IsRegular() {
		return errors.New("配置文件必须是普通文件")
	}
	if mode.Perm() != 0o600 || mode&(os.ModeSetuid|os.ModeSetgid|os.ModeSticky) != 0 {
		return errors.New("配置文件权限不安全：必须为 0600")
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Uid != requiredOwnerUID {
		return errors.New("配置文件属主不安全：必须为 root")
	}
	return nil
}

// ParseConfig 解析配置内容（供单测直接注入）。
func ParseConfig(data []byte) (*Config, error) {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" {
		return nil, errors.New("配置为空")
	}
	var cfg Config
	var err error
	if strings.HasPrefix(trimmed, "{") {
		cfg, err = parseJSONConfig([]byte(trimmed))
	} else {
		cfg, err = parseKeyValueConfig(trimmed)
	}
	if err != nil {
		return nil, err
	}
	if err := cfg.validate(); err != nil {
		return nil, err
	}
	return &cfg, nil
}

func parseJSONConfig(data []byte) (Config, error) {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return Config{}, errors.New("配置 JSON 格式无效")
	}
	var cfg Config
	for key, value := range raw {
		switch key {
		case "base", "token", "ping_target":
			var text string
			if err := json.Unmarshal(value, &text); err != nil {
				return Config{}, fmt.Errorf("配置字段 %s 类型无效", key)
			}
			switch key {
			case "base":
				cfg.BaseURL = text
			case "token":
				cfg.Token = text
			default:
				cfg.PingTarget = text
			}
		case "interval":
			text, err := jsonScalar(value)
			if err != nil {
				return Config{}, errors.New("interval 类型无效")
			}
			seconds, err := strconv.Atoi(strings.TrimSpace(text))
			if err != nil {
				return Config{}, errors.New("interval 必须是整数")
			}
			cfg.IntervalSeconds = seconds
		default:
			return Config{}, errors.New("配置包含未知字段")
		}
	}
	return cfg, nil
}

func jsonScalar(value json.RawMessage) (string, error) {
	var text string
	if err := json.Unmarshal(value, &text); err == nil {
		return text, nil
	}
	var number json.Number
	if err := json.Unmarshal(value, &number); err == nil {
		return number.String(), nil
	}
	return "", errors.New("不是标量")
}

func parseKeyValueConfig(data string) (Config, error) {
	var cfg Config
	for _, line := range strings.Split(data, "\n") {
		line = strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		index := strings.IndexByte(line, '=')
		if index <= 0 {
			return Config{}, errors.New("配置行格式无效")
		}
		key := strings.TrimSpace(line[:index])
		value := strings.TrimSpace(line[index+1:])
		switch key {
		case "base":
			cfg.BaseURL = value
		case "token":
			cfg.Token = value
		case "interval":
			seconds, err := strconv.Atoi(value)
			if err != nil {
				return Config{}, errors.New("interval 必须是整数")
			}
			cfg.IntervalSeconds = seconds
		case "ping_target":
			cfg.PingTarget = value
		default:
			return Config{}, errors.New("配置包含未知字段")
		}
	}
	return cfg, nil
}

func (c *Config) validate() error {
	if err := validateBaseURL(c.BaseURL); err != nil {
		return err
	}
	if err := validateToken(c.Token); err != nil {
		return err
	}
	if c.IntervalSeconds == 0 {
		c.IntervalSeconds = defaultIntervalSeconds
	}
	if c.IntervalSeconds < 1 || c.IntervalSeconds > 3600 {
		return errors.New("interval 必须在 1-3600 秒之间")
	}
	if c.PingTarget == "" {
		c.PingTarget = defaultPingTarget
	}
	if err := validatePingTarget(c.PingTarget); err != nil {
		return err
	}
	c.BaseURL = strings.TrimRight(c.BaseURL, "/")
	return nil
}

// Interval 返回上报周期。
func (c *Config) Interval() int {
	if c.IntervalSeconds <= 0 {
		return defaultIntervalSeconds
	}
	return c.IntervalSeconds
}

func validateBaseURL(value string) error {
	if value == "" {
		return errors.New("base 缺失")
	}
	if len(value) > 2048 {
		return errors.New("base 过长")
	}
	if hasControlOrSpace(value) {
		return errors.New("base 含空白或控制字符")
	}
	if strings.Contains(value, "..") {
		return errors.New("base 含非法路径")
	}
	parsed, err := url.Parse(value)
	if err != nil {
		return errors.New("base 不是合法 URL")
	}
	if parsed.Scheme != "https" {
		return errors.New("base 只支持 https")
	}
	if parsed.Host == "" || parsed.User != nil {
		return errors.New("base 缺少 host 或含 userinfo")
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return errors.New("base 不允许 query/fragment")
	}
	if parsed.Opaque != "" {
		return errors.New("base 格式无效")
	}
	return nil
}

// validateToken 只做本地的 shell/头部安全校验；token 的格式合法性由安装脚本与服务端负责。
// 这里刻意不匹配前缀正则：配置由 root 600 文件提供，且二进制不应内置探测型 token 字符串。
func validateToken(value string) error {
	if value == "" {
		return errors.New("token 缺失")
	}
	if len(value) > 256 {
		return errors.New("token 过长")
	}
	if hasControlOrSpace(value) {
		return errors.New("token 含空白或控制字符")
	}
	for _, r := range value {
		if r == '"' || r == '\'' || r == '\\' {
			return errors.New("token 含非法字符")
		}
	}
	return nil
}

func validatePingTarget(value string) error {
	if value == "" {
		return errors.New("ping_target 缺失")
	}
	if len(value) > 255 || hasControlOrSpace(value) {
		return errors.New("ping_target 无效")
	}
	if strings.Contains(value, "://") {
		return errors.New("ping_target 不能是 URL")
	}
	if strings.ContainsAny(value, "/?#@\\\"'") {
		return errors.New("ping_target 含非法字符")
	}
	if strings.Contains(value, ":") {
		if !looksLikeIPv6(value) {
			return errors.New("ping_target 端口/格式无效")
		}
		return nil
	}
	for _, r := range value {
		ok := r == '.' || r == '-' ||
			(r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')
		if !ok {
			return errors.New("ping_target 含非法字符")
		}
	}
	return nil
}

func looksLikeIPv6(value string) bool {
	if strings.Count(value, "::") > 1 {
		return false
	}
	if strings.Contains(value, ":::") {
		return false
	}
	if strings.HasPrefix(value, ":") && !strings.HasPrefix(value, "::") {
		return false
	}
	if strings.HasSuffix(value, ":") && !strings.HasSuffix(value, "::") {
		return false
	}
	for _, r := range value {
		ok := r == ':' || r == '.' ||
			(r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F')
		if !ok {
			return false
		}
	}
	return true
}

func hasControlOrSpace(value string) bool {
	for _, r := range value {
		if r <= 0x20 || r == 0x7f {
			return true
		}
	}
	return false
}
