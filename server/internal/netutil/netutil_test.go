package netutil

import (
	"net"
	"testing"

	"myplayer-server/internal/qr"
)

func TestVirtualInterfaceFilter(t *testing.T) {
	virtual := []string{"Clash", "Meta", "Wintun Userspace Tunnel", "VMware Network Adapter VMnet8", "vEthernet (WSL)", "Tailscale", "UU", "tun0"}
	for _, name := range virtual {
		if !IsVirtualInterfaceName(name) {
			t.Errorf("expected %q to be classified as virtual", name)
		}
	}
	physical := []string{"WLAN", "Wi-Fi", "以太网", "Ethernet", "en0"}
	for _, name := range physical {
		if IsVirtualInterfaceName(name) {
			t.Errorf("expected %q to be classified as physical", name)
		}
	}
}

func TestTailscaleAndFilteredIPs(t *testing.T) {
	if !IsTailscaleIP(net.ParseIP("100.78.105.103")) {
		t.Fatal("expected 100.78.105.103 to be Tailscale IP")
	}
	if IsTailscaleIP(net.ParseIP("100.128.0.1")) || IsTailscaleIP(net.ParseIP("192.168.0.101")) {
		t.Fatal("unexpected Tailscale IP match")
	}
	if !IsFilteredVPNOrLinkLocalIP(net.ParseIP("198.18.0.1")) {
		t.Fatal("expected Clash Fake-IP 198.18.0.1 to be filtered")
	}
	if IsFilteredVPNOrLinkLocalIP(net.ParseIP("192.168.0.101")) {
		t.Fatal("expected 192.168.0.101 to pass filter")
	}
}

func TestPairingURIAndQR(t *testing.T) {
	uri := BuildPairingURI("255.255.255.255:65535", "100.127.255.254:65535", "mp-AAAAA-BBBBB-CCCCC-DDDDD")
	svg, err := qr.GenerateSVG(uri)
	if err != nil {
		t.Fatalf("QR generation failed for max-length pairing URI (%d bytes): %v", len(uri), err)
	}
	if len(svg) < 100 {
		t.Fatalf("unexpected short SVG: %d bytes", len(svg))
	}
}

func TestLoopbackRemote(t *testing.T) {
	if !IsLoopbackRemote("127.0.0.1:54321") || !IsLoopbackRemote("[::1]:54321") {
		t.Fatal("expected loopback remotes to match")
	}
	if IsLoopbackRemote("192.168.0.105:54321") || IsLoopbackRemote("100.78.105.200:54321") {
		t.Fatal("expected non-loopback remotes to be rejected")
	}
}
