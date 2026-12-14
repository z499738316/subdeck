package main

import (
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

const testAgentVersion = "9.9.9"

// TestMain 让测试二进制也能充当「新版本采集器」：被 exec 时只处理 --version，
// 可用工作目录中的标记文件模拟多行输出、输出超限和挂起。
func TestMain(m *testing.M) {
	if len(os.Args) == 2 && os.Args[1] == "--version" {
		runVersionHelper()
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func runVersionHelper() {
	if _, err := os.Stat(".hang-version"); err == nil {
		time.Sleep(5 * time.Second)
	}
	if _, err := os.Stat(".multiline-version"); err == nil {
		fmt.Println(testAgentVersion)
		fmt.Println("extra")
		return
	}
	if _, err := os.Stat(".flood-version"); err == nil {
		fmt.Print(strings.Repeat("x", 4096))
		return
	}
	if _, err := os.Stat(".env-version"); err == nil {
		if token := os.Getenv("SUBDECK_AGENT_TOKEN"); token != "" {
			fmt.Println(token)
			return
		}
	}
	fmt.Println(testAgentVersion)
}

func copyTestBinary(t *testing.T) []byte {
	t.Helper()
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(executable)
	if err != nil {
		t.Fatal(err)
	}
	if int64(len(data)) > upgradeMaxDownloadBytes {
		t.Fatalf("test binary too large: %d", len(data))
	}
	return data
}
