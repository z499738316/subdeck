package main

import (
	"encoding/binary"
	"net"
	"testing"
	"time"
)

func TestChecksumRoundTrip(t *testing.T) {
	packet := make([]byte, 16)
	packet[0] = 8
	binary.BigEndian.PutUint16(packet[4:6], 0x1234)
	binary.BigEndian.PutUint16(packet[6:8], 1)
	copy(packet[8:], "payload!")
	binary.BigEndian.PutUint16(packet[2:4], checksum(packet))
	if got := checksum(packet); got != 0 {
		t.Fatalf("checksum round trip = %#x", got)
	}
}

func TestICMPv6ChecksumRoundTrip(t *testing.T) {
	src := net.ParseIP("2001:db8::1").To16()
	dst := net.ParseIP("2001:db8::2").To16()
	message := make([]byte, 16)
	message[0] = 128
	binary.BigEndian.PutUint16(message[4:6], 7)
	binary.BigEndian.PutUint16(message[6:8], 2)
	copy(message[8:], "payload!")
	binary.BigEndian.PutUint16(message[2:4], icmpv6Checksum(src, dst, message))
	if got := icmpv6Checksum(src, dst, message); got != 0 {
		t.Fatalf("checksum round trip = %#x", got)
	}
}

func ipv4Reply(id, seq uint16) []byte {
	header := make([]byte, 20)
	header[0] = 0x45
	icmp := make([]byte, 8)
	icmp[0] = 0
	binary.BigEndian.PutUint16(icmp[4:6], id)
	binary.BigEndian.PutUint16(icmp[6:8], seq)
	return append(header, icmp...)
}

func ipv6Reply(id, seq uint16) []byte {
	header := make([]byte, 40)
	header[0] = 0x60
	header[6] = 58
	icmp := make([]byte, 8)
	icmp[0] = 129
	binary.BigEndian.PutUint16(icmp[4:6], id)
	binary.BigEndian.PutUint16(icmp[6:8], seq)
	return append(header, icmp...)
}

func TestMatchesEchoReply(t *testing.T) {
	if !matchesEchoReply(ipv4Reply(0x1234, 1), true, 0x1234, 1) {
		t.Fatal("ipv4 reply not matched")
	}
	if matchesEchoReply(ipv4Reply(0x1234, 1), true, 0x1234, 2) {
		t.Fatal("wrong seq matched")
	}
	if matchesEchoReply(ipv4Reply(0x1235, 1), true, 0x1234, 1) {
		t.Fatal("wrong id matched")
	}
	ipv6 := ipv6Reply(0x1234, 1)
	if !matchesEchoReply(ipv6, false, 0x1234, 1) {
		t.Fatal("ipv6 reply not matched")
	}
	if matchesEchoReply(ipv6[:40], false, 0x1234, 1) {
		t.Fatal("truncated ipv6 matched")
	}
}

func TestSummarizeProbe(t *testing.T) {
	result := summarizeProbe(3, 3, 30*time.Millisecond)
	if result == nil || result.LatencyMs == nil || *result.LatencyMs != 10 {
		t.Fatalf("3/3 result = %#v", result)
	}
	if result.PacketLossPct == nil || *result.PacketLossPct != 0 {
		t.Fatalf("3/3 loss = %#v", result.PacketLossPct)
	}

	result = summarizeProbe(3, 2, 20*time.Millisecond)
	if result == nil || result.LatencyMs == nil || *result.LatencyMs != 10 {
		t.Fatalf("2/3 result = %#v", result)
	}
	if result.PacketLossPct == nil || *result.PacketLossPct != 33.3 {
		t.Fatalf("2/3 loss = %v", result.PacketLossPct)
	}

	result = summarizeProbe(3, 0, 0)
	if result == nil || result.LatencyMs != nil {
		t.Fatalf("0/3 result = %#v", result)
	}
	if result.PacketLossPct == nil || *result.PacketLossPct != 100 {
		t.Fatalf("0/3 loss = %v", result.PacketLossPct)
	}

	if summarizeProbe(0, 0, 0) != nil {
		t.Fatal("sent 0 should return nil")
	}
}

func TestPickProbeAddress(t *testing.T) {
	addresses := []net.IPAddr{
		{IP: net.ParseIP("2001:db8::1")},
		{IP: net.ParseIP("192.0.2.1")},
	}
	if got := pickProbeAddress(addresses); got == nil || got.IP.String() != "192.0.2.1" {
		t.Fatalf("ipv4 preference failed: %#v", got)
	}
	v6 := []net.IPAddr{{IP: net.ParseIP("2001:db8::1")}}
	if got := pickProbeAddress(v6); got == nil || got.IP.To4() != nil {
		t.Fatalf("ipv6 fallback failed: %#v", got)
	}
	if got := pickProbeAddress(nil); got != nil {
		t.Fatalf("empty should be nil: %#v", got)
	}
}

func TestProbeICMPWithoutTarget(t *testing.T) {
	if probeICMPWith("", 3, time.Second, 5*time.Second, time.Now) != nil {
		t.Fatal("empty target should be omitted")
	}
	if probeICMPWith("223.5.5.5", 0, time.Second, 5*time.Second, time.Now) != nil {
		t.Fatal("zero attempts should be omitted")
	}
}
