package main

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func routeTable(lines ...string) string {
	header := "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT"
	return strings.Join(append([]string{header}, lines...), "\n") + "\n"
}

const defaultRouteEth0 = "eth0\t00000000\t0102A8C0\t0003\t0\t0\t0\t00000000\t0\t0\t0"

func TestPickPrimaryIPv4(t *testing.T) {
	linkLocal := net.IPv4(169, 254, 1, 1)
	items := []ifaceAddrs{
		{Name: "lo", Up: true, Loopback: true, Addrs: []net.IP{net.ParseIP("127.0.0.1")}},
		{Name: "down0", Up: false, Addrs: []net.IP{net.ParseIP("192.0.2.2")}},
		{Name: "zero0", Up: true, Addrs: []net.IP{net.ParseIP("0.0.0.0")}},
		{Name: "eth1", Up: true, Addrs: []net.IP{linkLocal}},
		{Name: "eth0", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.10")}},
	}
	if got := pickPrimaryIPv4(items); got != "192.0.2.10" {
		t.Fatalf("got %q", got)
	}
}

func TestPickPrimaryIPv4LinkLocalFallback(t *testing.T) {
	linkLocal := net.IPv4(169, 254, 1, 1)
	items := []ifaceAddrs{
		{Name: "eth0", Up: true, Addrs: []net.IP{linkLocal}},
	}
	if got := pickPrimaryIPv4(items); got != linkLocal.String() {
		t.Fatalf("got %q", got)
	}
}

func TestPickPrimaryIPv4None(t *testing.T) {
	items := []ifaceAddrs{
		{Name: "lo", Up: true, Loopback: true, Addrs: []net.IP{net.ParseIP("127.0.0.1")}},
	}
	if got := pickPrimaryIPv4(items); got != "" {
		t.Fatalf("got %q", got)
	}
}

func TestReadNetDevSkipsMalformedLines(t *testing.T) {
	input := "garbage\neth0: 1 2 3\neth1: 10 0 0 0 0 0 0 0 20 0 0 0 0 0 0 0\n"
	rx, tx, err := readNetDev(strings.NewReader(input))
	if err != nil {
		t.Fatal(err)
	}
	if rx != 10 || tx != 20 {
		t.Fatalf("rx=%d tx=%d", rx, tx)
	}
}

func TestParseDefaultRouteInterfaces(t *testing.T) {
	input := routeTable(
		"docker0\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0",
		"eth1\t00000000\t00000000\t0002\t0\t0\t0\t00000000\t0\t0\t0",
		"eth2\tZZZZ\t00000000\t0003\t0\t0\t0\t00000000\t0\t0\t0",
		"eth3\t00000000\t00000000\tGGGG\t0\t0\t0\t00000000\t0\t0\t0",
		"eth4\t00000000\t00000000\t0003\t0\t0\t0\tFFFFFFFF\t0\t0\t0",
		"bad/name\t00000000\t00000000\t0003\t0\t0\t0\t00000000\t0\t0\t0",
		"garbage",
		defaultRouteEth0,
	)
	names := parseDefaultRouteInterfaces(strings.NewReader(input))
	if len(names) != 1 || names[0] != "eth0" {
		t.Fatalf("default routes = %v", names)
	}

	multiple := parseDefaultRouteInterfaces(strings.NewReader(routeTable(
		"wg0\t00000000\t00000000\t0003\t0\t0\t0\t00000000\t0\t0\t0",
		defaultRouteEth0,
	)))
	if len(multiple) != 2 || multiple[0] != "wg0" || multiple[1] != "eth0" {
		t.Fatalf("multiple default routes = %v", multiple)
	}
	if got := parseDefaultRouteInterfaces(strings.NewReader("not a route table\n\x00\xff\n")); len(got) != 0 {
		t.Fatalf("malformed routes = %v", got)
	}
}

func TestPickPrimaryIPv4WithRoutePrefersDefaultInterface(t *testing.T) {
	items := []ifaceAddrs{
		{Name: "lo", Up: true, Loopback: true, Addrs: []net.IP{net.ParseIP("127.0.0.1")}},
		{Name: "docker0", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.51")}},
		{Name: "veth1234", Up: true, Addrs: []net.IP{net.IPv4(169, 254, 10, 1)}},
		{Name: "eth0", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.10")}},
		{Name: "eth1", Up: true, Addrs: []net.IP{net.ParseIP("198.51.100.20")}},
	}
	if got := pickPrimaryIPv4WithRoute(items, []string{"eth1"}); got != "198.51.100.20" {
		t.Fatalf("default eth1: got %q", got)
	}
	if got := pickPrimaryIPv4WithRoute(items, []string{"eth0"}); got != "192.0.2.10" {
		t.Fatalf("default eth0 beats virtual first: got %q", got)
	}
	if got := pickPrimaryIPv4WithRoute(items, []string{"missing", "eth0"}); got != "192.0.2.10" {
		t.Fatalf("fallback default iface: got %q", got)
	}
}

func TestPickPrimaryIPv4FallbackSkipsVirtualInterfaces(t *testing.T) {
	virtuals := []ifaceAddrs{
		{Name: "docker0", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.51")}},
		{Name: "veth1", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.52")}},
		{Name: "br-abc", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.53")}},
		{Name: "virbr0", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.54")}},
		{Name: "cni0", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.55")}},
		{Name: "flannel.1", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.56")}},
		{Name: "tun0", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.57")}},
		{Name: "tap0", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.58")}},
	}
	items := append(append([]ifaceAddrs{}, virtuals...),
		ifaceAddrs{Name: "eth0", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.10")}},
	)
	if got := pickPrimaryIPv4(items); got != "192.0.2.10" {
		t.Fatalf("fallback: got %q", got)
	}
	if got := pickPrimaryIPv4WithRoute(items, nil); got != "192.0.2.10" {
		t.Fatalf("no route fallback: got %q", got)
	}
	if got := pickPrimaryIPv4(virtuals); got != "" {
		t.Fatalf("virtual only: got %q", got)
	}
	virtualLinkLocal := []ifaceAddrs{
		{Name: "docker0", Up: true, Addrs: []net.IP{net.IPv4(169, 254, 9, 9)}},
	}
	if got := pickPrimaryIPv4(virtualLinkLocal); got != "" {
		t.Fatalf("virtual link-local only: got %q", got)
	}
}

func TestPickPrimaryIPv4FallbackLinkLocal(t *testing.T) {
	linkLocal := net.IPv4(169, 254, 1, 1)
	items := []ifaceAddrs{
		{Name: "docker0", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.51")}},
		{Name: "eth0", Up: true, Addrs: []net.IP{linkLocal}},
	}
	if got := pickPrimaryIPv4(items); got != linkLocal.String() {
		t.Fatalf("fallback link-local: got %q", got)
	}
	preferGlobal := []ifaceAddrs{
		{Name: "docker0", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.51")}},
		{Name: "eth0", Up: true, Addrs: []net.IP{linkLocal}},
		{Name: "eth1", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.10")}},
	}
	if got := pickPrimaryIPv4(preferGlobal); got != "192.0.2.10" {
		t.Fatalf("prefer global: got %q", got)
	}
}

func TestPrimaryIPv4FromRouteFile(t *testing.T) {
	if defaultRoutePath != "/proc/net/route" {
		t.Fatalf("defaultRoutePath = %q", defaultRoutePath)
	}
	items := []ifaceAddrs{
		{Name: "docker0", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.51")}},
		{Name: "eth0", Up: true, Addrs: []net.IP{net.ParseIP("192.0.2.10")}},
		{Name: "eth1", Up: true, Addrs: []net.IP{net.ParseIP("198.51.100.20")}},
	}
	routePath := filepath.Join(t.TempDir(), "route")
	defaultEth1 := "eth1\t00000000\t0102A8C0\t0003\t0\t0\t0\t00000000\t0\t0\t0"
	if err := os.WriteFile(routePath, []byte(routeTable(defaultEth1)), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := primaryIPv4From(routePath, items); got != "198.51.100.20" {
		t.Fatalf("route file: got %q", got)
	}
	missing := filepath.Join(t.TempDir(), "missing-route")
	if got := primaryIPv4From(missing, items); got != "192.0.2.10" {
		t.Fatalf("missing route fallback: got %q", got)
	}
	malformed := filepath.Join(t.TempDir(), "malformed-route")
	if err := os.WriteFile(malformed, []byte("garbage\neth0 00000000\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := primaryIPv4From(malformed, items); got != "192.0.2.10" {
		t.Fatalf("malformed route fallback: got %q", got)
	}
}
