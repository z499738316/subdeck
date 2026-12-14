package main

import (
	"net"
	"strings"
	"testing"
)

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
