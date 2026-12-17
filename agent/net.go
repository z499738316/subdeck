package main

import (
	"bufio"
	"errors"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
)

type ifaceAddrs struct {
	Name     string
	Up       bool
	Loopback bool
	Addrs    []net.IP
}

func readNetDevFile(path string) (uint64, uint64, error) {
	file, err := os.Open(path)
	if err != nil {
		return 0, 0, errors.New("网络统计不可读")
	}
	defer file.Close()
	return readNetDev(file)
}

// readNetDev 汇总除 lo 外的全部接口累计字节；解析失败的行直接跳过。
func readNetDev(reader io.Reader) (uint64, uint64, error) {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	var rxTotal, txTotal uint64
	found := false
	for scanner.Scan() {
		line := scanner.Text()
		colon := strings.IndexByte(line, ':')
		if colon <= 0 {
			continue
		}
		name := strings.TrimSpace(line[:colon])
		if name == "" || name == "lo" {
			continue
		}
		fields := strings.Fields(line[colon+1:])
		if len(fields) < 9 {
			continue
		}
		rx, err := strconv.ParseUint(fields[0], 10, 64)
		if err != nil {
			continue
		}
		tx, err := strconv.ParseUint(fields[8], 10, 64)
		if err != nil {
			continue
		}
		rxTotal += rx
		txTotal += tx
		found = true
	}
	if !found {
		return 0, 0, errors.New("网络统计缺失")
	}
	return rxTotal, txTotal, nil
}

// defaultRoutePath 是 Linux 默认路由表；解析失败时回退到安全的网卡选择。
const defaultRoutePath = "/proc/net/route"

var virtualInterfacePrefixes = []string{
	"docker", "veth", "br-", "virbr", "cni", "flannel", "tun", "tap",
}

func isVirtualInterface(name string) bool {
	for _, prefix := range virtualInterfacePrefixes {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

// parseDefaultRouteInterfaces 解析 /proc/net/route，返回默认路由（Destination=00000000、
// Flags 含 UP/0x1、掩码为 0）的接口名；畸形行直接跳过，不 panic。
func parseDefaultRouteInterfaces(reader io.Reader) []string {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	var names []string
	seen := make(map[string]bool)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 4 {
			continue
		}
		name := fields[0]
		if !validInterfaceName(name) || seen[name] {
			continue
		}
		destination, err := strconv.ParseUint(fields[1], 16, 32)
		if err != nil || destination != 0 {
			continue
		}
		flags, err := strconv.ParseUint(fields[3], 16, 32)
		if err != nil || flags&0x1 == 0 {
			continue
		}
		if len(fields) > 7 {
			mask, err := strconv.ParseUint(fields[7], 16, 32)
			if err != nil || mask != 0 {
				continue
			}
		}
		seen[name] = true
		names = append(names, name)
	}
	return names
}

func validInterfaceName(name string) bool {
	if name == "" || name == "Iface" || len(name) > 64 {
		return false
	}
	for _, r := range name {
		ok := r == '.' || r == '_' || r == '-' || r == ':' || r == '@' ||
			(r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')
		if !ok {
			return false
		}
	}
	return true
}

func readDefaultRouteInterfaces(path string) []string {
	file, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer file.Close()
	return parseDefaultRouteInterfaces(file)
}

// readInterfaceAddrs 读取当前主机的网卡与地址列表。
func readInterfaceAddrs() ([]ifaceAddrs, error) {
	interfaces, err := net.Interfaces()
	if err != nil {
		return nil, err
	}
	items := make([]ifaceAddrs, 0, len(interfaces))
	for _, iface := range interfaces {
		item := ifaceAddrs{
			Name:     iface.Name,
			Up:       iface.Flags&net.FlagUp != 0,
			Loopback: iface.Flags&net.FlagLoopback != 0,
		}
		addrs, err := iface.Addrs()
		if err != nil {
			items = append(items, item)
			continue
		}
		for _, addr := range addrs {
			var ip net.IP
			switch value := addr.(type) {
			case *net.IPNet:
				ip = value.IP
			case *net.IPAddr:
				ip = value.IP
			}
			if ip != nil {
				item.Addrs = append(item.Addrs, ip)
			}
		}
		items = append(items, item)
	}
	return items, nil
}

// primaryIPv4 优先使用默认路由接口的 IPv4；无法确定时回退到跳过虚拟网卡的选择。
func primaryIPv4() string {
	items, err := readInterfaceAddrs()
	if err != nil {
		return ""
	}
	return primaryIPv4From(defaultRoutePath, items)
}

// primaryIPv4From 从指定路由表文件与网卡列表计算主机 IPv4，便于用夹具验证接线。
func primaryIPv4From(routePath string, items []ifaceAddrs) string {
	return pickPrimaryIPv4WithRoute(items, readDefaultRouteInterfaces(routePath))
}

func pickPrimaryIPv4(items []ifaceAddrs) string {
	return pickPrimaryIPv4WithRoute(items, nil)
}

// pickPrimaryIPv4WithRoute 先按默认路由接口顺序选择全局 IPv4（非回环/非链路本地/非未指定）；
// 无默认路由或默认路由接口无可用全局地址时，按确定性顺序跳过已知虚拟接口前缀回退，
// 优先非链路本地 IPv4，链接本地作为最后兜底。
func pickPrimaryIPv4WithRoute(items []ifaceAddrs, defaultIfaces []string) string {
	defaultLinkLocal := ""
	for _, name := range defaultIfaces {
		item, ok := findInterface(items, name)
		if !ok || !item.Up || item.Loopback {
			continue
		}
		global, linkLocal := ipv4Candidates(item)
		if global != "" {
			return global
		}
		if defaultLinkLocal == "" && !isVirtualInterface(item.Name) {
			defaultLinkLocal = linkLocal
		}
	}
	fallbackLinkLocal := ""
	for _, item := range items {
		if !item.Up || item.Loopback || isVirtualInterface(item.Name) {
			continue
		}
		global, linkLocal := ipv4Candidates(item)
		if global != "" {
			return global
		}
		if fallbackLinkLocal == "" {
			fallbackLinkLocal = linkLocal
		}
	}
	if defaultLinkLocal != "" {
		return defaultLinkLocal
	}
	return fallbackLinkLocal
}

func findInterface(items []ifaceAddrs, name string) (ifaceAddrs, bool) {
	for _, item := range items {
		if item.Name == name {
			return item, true
		}
	}
	return ifaceAddrs{}, false
}

func ipv4Candidates(item ifaceAddrs) (string, string) {
	linkLocal := ""
	for _, ip := range item.Addrs {
		v4 := ip.To4()
		if v4 == nil || v4.IsLoopback() || v4.IsUnspecified() {
			continue
		}
		text := v4.String()
		if !v4.IsLinkLocalUnicast() {
			return text, linkLocal
		}
		if linkLocal == "" {
			linkLocal = text
		}
	}
	return "", linkLocal
}
