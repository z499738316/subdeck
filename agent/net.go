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

// primaryIPv4 返回首个非回环 IPv4；优先全局/私有地址，其次 link-local。
func primaryIPv4() string {
	interfaces, err := net.Interfaces()
	if err != nil {
		return ""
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
	return pickPrimaryIPv4(items)
}

func pickPrimaryIPv4(items []ifaceAddrs) string {
	var fallback string
	for _, item := range items {
		if !item.Up || item.Loopback {
			continue
		}
		for _, ip := range item.Addrs {
			v4 := ip.To4()
			if v4 == nil || v4.IsLoopback() || v4.IsUnspecified() {
				continue
			}
			text := v4.String()
			if !v4.IsLinkLocalUnicast() {
				return text
			}
			if fallback == "" {
				fallback = text
			}
		}
	}
	return fallback
}
