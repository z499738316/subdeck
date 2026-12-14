package main

import (
	"strconv"
	"strings"
)

// agentVersion 是严格 x.y.z 的三段数值版本。
type agentVersion struct {
	major int64
	minor int64
	patch int64
}

// parseAgentVersion 只接受严格 x.y.z：三段十进制、无前导零（0 本身除外）、不溢出。
func parseAgentVersion(value string) (agentVersion, bool) {
	if value == "" || len(value) > 64 {
		return agentVersion{}, false
	}
	parts := strings.Split(value, ".")
	if len(parts) != 3 {
		return agentVersion{}, false
	}
	var numbers [3]int64
	for index, part := range parts {
		if part == "" {
			return agentVersion{}, false
		}
		if len(part) > 1 && part[0] == '0' {
			return agentVersion{}, false
		}
		for _, r := range part {
			if r < '0' || r > '9' {
				return agentVersion{}, false
			}
		}
		number, err := strconv.Atoi(part)
		if err != nil {
			return agentVersion{}, false
		}
		numbers[index] = int64(number)
	}
	return agentVersion{major: numbers[0], minor: numbers[1], patch: numbers[2]}, true
}

// compareAgentVersions 返回 -1/0/1。
func compareAgentVersions(left, right agentVersion) int {
	if left.major != right.major {
		if left.major < right.major {
			return -1
		}
		return 1
	}
	if left.minor != right.minor {
		if left.minor < right.minor {
			return -1
		}
		return 1
	}
	if left.patch != right.patch {
		if left.patch < right.patch {
			return -1
		}
		return 1
	}
	return 0
}

// sameVersionString 按数值比较两个版本；任一侧非法时退化为字符串比较。
func sameVersionString(left, right string) bool {
	leftVersion, leftOK := parseAgentVersion(left)
	rightVersion, rightOK := parseAgentVersion(right)
	if leftOK && rightOK {
		return compareAgentVersions(leftVersion, rightVersion) == 0
	}
	return left == right
}
