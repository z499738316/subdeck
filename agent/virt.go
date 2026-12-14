package main

import (
	"os"
	"strings"
)

// detectVirt 识别虚拟化类型；枚举固定为 kvm/lxc/docker/physical/unknown。
// 容器优先于宿主虚拟化；无法读取任何证据时返回 unknown。
func detectVirt(root, procRoot, sysRoot string) string {
	if pathExists(under(root, "/.dockerenv")) {
		return "docker"
	}
	cgroup, cgroupOK := readSmallFile(filepathJoin(procRoot, "1/cgroup"))
	if cgroupOK {
		lower := strings.ToLower(cgroup)
		if strings.Contains(lower, "docker") {
			return "docker"
		}
		if strings.Contains(lower, "lxc") {
			return "lxc"
		}
	}
	cpuinfo, cpuOK := readSmallFile(filepathJoin(procRoot, "cpuinfo"))
	vendor, vendorOK := readSmallFile(filepathJoin(sysRoot, "class/dmi/id/sys_vendor"))
	product, productOK := readSmallFile(filepathJoin(sysRoot, "class/dmi/id/product_name"))
	dmi := strings.ToLower(vendor + " " + product)
	if strings.Contains(dmi, "kvm") || strings.Contains(dmi, "qemu") {
		return "kvm"
	}
	if cpuOK && hasHypervisorFlag(cpuinfo) {
		return "kvm"
	}
	if cgroupOK || cpuOK || vendorOK || productOK {
		return "physical"
	}
	return "unknown"
}

func hasHypervisorFlag(cpuinfo string) bool {
	for _, line := range strings.Split(cpuinfo, "\n") {
		trimmed := strings.TrimSpace(line)
		if !strings.HasPrefix(trimmed, "flags") && !strings.HasPrefix(trimmed, "Features") {
			continue
		}
		for _, field := range strings.Fields(trimmed) {
			if field == "hypervisor" {
				return true
			}
		}
	}
	return false
}

func readSmallFile(path string) (string, bool) {
	info, err := os.Stat(path)
	if err != nil || info.Size() > 1024*1024 {
		return "", false
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", false
	}
	return string(data), true
}

func filepathJoin(base, rel string) string {
	if base == "" {
		return "/" + rel
	}
	return strings.TrimRight(base, "/") + "/" + rel
}
