package main

import (
	"context"
	"encoding/binary"
	"math"
	"net"
	"os"
	"time"
)

const (
	probeAttempts   = 3
	probePerTimeout = time.Second
	probeBudget     = 5 * time.Second
	echoPayload     = "subdeck-agent!!!"
)

// ProbeResult 只在探测实际执行时非 nil；LatencyMs 仅在至少一个响应时存在。
type ProbeResult struct {
	LatencyMs     *int64
	PacketLossPct *float64
}

// probeICMP 用默认参数执行一次探测。无权限、解析失败等返回 nil（两个字段都省略）。
func probeICMP(target string) *ProbeResult {
	return probeICMPWith(target, probeAttempts, probePerTimeout, probeBudget, time.Now)
}

func probeICMPWith(
	target string,
	attempts int,
	perTimeout time.Duration,
	budget time.Duration,
	now func() time.Time,
) *ProbeResult {
	if target == "" || attempts <= 0 || perTimeout <= 0 || budget <= 0 {
		return nil
	}
	start := now()
	deadline := start.Add(budget)
	// DNS 解析也纳入总预算，避免域名解析挂起拖住采集周期。
	resolveContext, cancel := context.WithDeadline(context.Background(), time.Now().Add(budget))
	defer cancel()
	resolved, err := net.DefaultResolver.LookupIPAddr(resolveContext, target)
	if err != nil {
		return nil
	}
	addr := pickProbeAddress(resolved)
	if addr == nil {
		return nil
	}
	ipv4 := addr.IP.To4() != nil
	network := "ip6:ipv6-icmp"
	if ipv4 {
		network = "ip4:icmp"
	}
	conn, err := net.DialIP(network, nil, addr)
	if err != nil {
		return nil
	}
	defer conn.Close()

	id := uint16(os.Getpid() & 0xffff)
	sent := 0
	received := 0
	var totalRTT time.Duration
	for index := 0; index < attempts; index++ {
		if !now().Before(deadline) {
			break
		}
		attemptDeadline := now().Add(perTimeout)
		if attemptDeadline.After(deadline) {
			attemptDeadline = deadline
		}
		if err := conn.SetDeadline(attemptDeadline); err != nil {
			break
		}
		packet, err := buildEchoRequest(ipv4, id, uint16(index+1), conn, addr)
		if err != nil {
			break
		}
		sentAt := now()
		if _, err := conn.Write(packet); err != nil {
			break
		}
		sent++
		if rtt, ok := awaitEchoReply(conn, ipv4, id, uint16(index+1), sentAt); ok {
			received++
			totalRTT += rtt
		}
	}
	return summarizeProbe(sent, received, totalRTT)
}

func pickProbeAddress(addresses []net.IPAddr) *net.IPAddr {
	for index := range addresses {
		if addresses[index].IP != nil && addresses[index].IP.To4() != nil {
			return &addresses[index]
		}
	}
	for index := range addresses {
		if addresses[index].IP != nil && addresses[index].IP.To16() != nil {
			return &addresses[index]
		}
	}
	return nil
}

func buildEchoRequest(ipv4 bool, id, seq uint16, conn *net.IPConn, dst *net.IPAddr) ([]byte, error) {
	packet := make([]byte, 8+len(echoPayload))
	messageType := byte(8)
	if !ipv4 {
		messageType = 128
	}
	packet[0] = messageType
	packet[1] = 0
	binary.BigEndian.PutUint16(packet[4:6], id)
	binary.BigEndian.PutUint16(packet[6:8], seq)
	copy(packet[8:], echoPayload)
	if ipv4 {
		binary.BigEndian.PutUint16(packet[2:4], checksum(packet))
		return packet, nil
	}
	src := localAddress(conn, dst)
	if src == nil {
		return nil, errNoSourceAddress
	}
	binary.BigEndian.PutUint16(packet[2:4], icmpv6Checksum(src, dst.IP, packet))
	return packet, nil
}

var errNoSourceAddress = &probeError{"no source address"}

type probeError struct{ text string }

func (e *probeError) Error() string { return e.text }

func localAddress(conn *net.IPConn, dst *net.IPAddr) net.IP {
	if addr, ok := conn.LocalAddr().(*net.IPAddr); ok && addr != nil && addr.IP != nil {
		if v6 := addr.IP.To16(); v6 != nil {
			return v6
		}
	}
	probe, err := net.Dial("udp6", net.JoinHostPort(dst.IP.String(), "9"))
	if err != nil {
		return nil
	}
	defer probe.Close()
	if addr, ok := probe.LocalAddr().(*net.UDPAddr); ok && addr.IP != nil {
		return addr.IP.To16()
	}
	return nil
}

func awaitEchoReply(conn *net.IPConn, ipv4 bool, id, seq uint16, sentAt time.Time) (time.Duration, bool) {
	buffer := make([]byte, 2048)
	for {
		count, err := conn.Read(buffer)
		if err != nil {
			return 0, false
		}
		if matchesEchoReply(buffer[:count], ipv4, id, seq) {
			return time.Since(sentAt), true
		}
	}
}

func matchesEchoReply(packet []byte, ipv4 bool, id, seq uint16) bool {
	payload := packet
	if ipv4 {
		if len(payload) >= 20 && payload[0]>>4 == 4 {
			headerLength := int(payload[0]&0x0f) * 4
			if headerLength < 20 || len(payload) < headerLength+8 {
				return false
			}
			payload = payload[headerLength:]
		}
	} else if len(payload) >= 40 && payload[0]>>4 == 6 && payload[6] == 58 {
		payload = payload[40:]
	}
	if len(payload) < 8 {
		return false
	}
	expectedType := byte(0)
	if !ipv4 {
		expectedType = 129
	}
	if payload[0] != expectedType || payload[1] != 0 {
		return false
	}
	if binary.BigEndian.Uint16(payload[4:6]) != id {
		return false
	}
	if binary.BigEndian.Uint16(payload[6:8]) != seq {
		return false
	}
	return true
}

func summarizeProbe(sent, received int, totalRTT time.Duration) *ProbeResult {
	if sent <= 0 {
		return nil
	}
	if received < 0 {
		received = 0
	}
	if received > sent {
		received = sent
	}
	loss := float64(sent-received) / float64(sent) * 100
	loss = math.Round(loss*10) / 10
	result := &ProbeResult{PacketLossPct: &loss}
	if received == 0 {
		return result
	}
	average := totalRTT / time.Duration(received)
	milliseconds := int64(math.Round(float64(average) / float64(time.Millisecond)))
	if milliseconds < 0 {
		milliseconds = 0
	}
	if milliseconds > 60000 {
		milliseconds = 60000
	}
	result.LatencyMs = &milliseconds
	return result
}

func checksum(data []byte) uint16 {
	var sum uint32
	for index := 0; index+1 < len(data); index += 2 {
		sum += uint32(binary.BigEndian.Uint16(data[index : index+2]))
	}
	if len(data)%2 == 1 {
		sum += uint32(data[len(data)-1]) << 8
	}
	return finishChecksum(sum)
}

func icmpv6Checksum(src, dst net.IP, message []byte) uint16 {
	var sum uint32
	addBytes := func(data []byte) {
		for index := 0; index+1 < len(data); index += 2 {
			sum += uint32(binary.BigEndian.Uint16(data[index : index+2]))
		}
		if len(data)%2 == 1 {
			sum += uint32(data[len(data)-1]) << 8
		}
	}
	addBytes(src.To16())
	addBytes(dst.To16())
	length := uint32(len(message))
	sum += length >> 16
	sum += length & 0xffff
	sum += 58
	addBytes(message)
	return finishChecksum(sum)
}

func finishChecksum(sum uint32) uint16 {
	for sum>>16 != 0 {
		sum = (sum & 0xffff) + (sum >> 16)
	}
	return ^uint16(sum)
}
