package netutil

import (
	"fmt"
	"net"
	"net/url"
	"sort"
	"strings"
)

// Endpoint describes a detected IPv4 endpoint (LAN or Tailscale).
type Endpoint struct {
	Interface string `json:"interface"`
	IP        string `json:"ip"`
	URL       string `json:"url"`
	Kind      string `json:"kind"` // "lan" or "tailscale"
	Priority  int    `json:"-"`
}

var virtualAdapterTokens = []string{
	"wintun", "clash", "mihomo", "meta", "sing-box", "singbox",
	"tailscale", "zerotier", "wireguard", "nordlynx", "proton",
	"vethernet", "hyper-v", "vmware", "vmnet", "virtualbox", "vbox",
	"docker", "wsl", "bluetooth", "teredo", "isatap", "loopback",
	"hamachi", "radmin", "tap-windows", "openvpn", "utun", "tun", "tap",
}

// IsVirtualInterfaceName returns true when an interface name belongs to a VPN/TUN/VM adapter.
func IsVirtualInterfaceName(name string) bool {
	lower := strings.ToLower(strings.TrimSpace(name))
	if lower == "" {
		return true
	}
	if lower == "uu" || lower == "leigod" || strings.HasPrefix(lower, "uu ") || strings.HasPrefix(lower, "uu-") || strings.Contains(lower, "uu加速器") {
		return true
	}
	for _, tok := range virtualAdapterTokens {
		if tok == "tun" || tok == "tap" {
			if lower == tok || strings.HasPrefix(lower, tok+"0") || strings.HasPrefix(lower, tok+"1") ||
				strings.Contains(lower, " "+tok) || strings.Contains(lower, "-"+tok) || strings.Contains(lower, "_"+tok) {
				return true
			}
			continue
		}
		if strings.Contains(lower, tok) {
			return true
		}
	}
	return false
}

// IsTailscaleIP returns true for IPv4 addresses in the CGNAT Tailscale range 100.64.0.0/10.
func IsTailscaleIP(ip net.IP) bool {
	ip4 := ip.To4()
	if ip4 == nil {
		return false
	}
	return ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127
}

// IsFilteredVPNOrLinkLocalIP rejects loopback, APIPA, Fake-IP (198.18/15), and non-IPv4 addresses.
func IsFilteredVPNOrLinkLocalIP(ip net.IP) bool {
	ip4 := ip.To4()
	if ip4 == nil {
		return true
	}
	if ip4.IsLoopback() || ip4.IsLinkLocalUnicast() || ip4.IsLinkLocalMulticast() || ip4.IsMulticast() || ip4.IsUnspecified() {
		return true
	}
	if ip4[0] == 198 && (ip4[1] == 18 || ip4[1] == 19) {
		return true
	}
	return false
}

// DetectPhysicalLANAddresses enumerates real physical IPv4 LAN endpoints while excluding VPN/VM adapters.
func DetectPhysicalLANAddresses(port int) []Endpoint {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var results []Endpoint
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 || iface.Flags&net.FlagPointToPoint != 0 {
			continue
		}
		if IsVirtualInterfaceName(iface.Name) {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ip := extractIP(a)
			if IsFilteredVPNOrLinkLocalIP(ip) || IsTailscaleIP(ip) {
				continue
			}
			ip4 := ip.To4()
			prio := ipPriority(ip4, iface.Name)
			if prio == 0 {
				continue
			}
			results = append(results, Endpoint{
				Interface: iface.Name,
				IP:        ip4.String(),
				URL:       fmt.Sprintf("http://%s:%d", ip4.String(), port),
				Kind:      "lan",
				Priority:  prio,
			})
		}
	}
	sort.Slice(results, func(i, j int) bool {
		if results[i].Priority != results[j].Priority {
			return results[i].Priority > results[j].Priority
		}
		return results[i].IP < results[j].IP
	})
	return results
}

// DetectTailscaleAddresses enumerates active Tailscale IPv4 addresses (100.64.0.0/10).
func DetectTailscaleAddresses(port int) []Endpoint {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var results []Endpoint
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ip := extractIP(a)
			if !IsTailscaleIP(ip) {
				continue
			}
			ip4 := ip.To4()
			prio := 100
			if strings.Contains(strings.ToLower(iface.Name), "tailscale") {
				prio += 50
			}
			results = append(results, Endpoint{
				Interface: iface.Name,
				IP:        ip4.String(),
				URL:       fmt.Sprintf("http://%s:%d", ip4.String(), port),
				Kind:      "tailscale",
				Priority:  prio,
			})
		}
	}
	sort.Slice(results, func(i, j int) bool {
		if results[i].Priority != results[j].Priority {
			return results[i].Priority > results[j].Priority
		}
		return results[i].IP < results[j].IP
	})
	return results
}

// BuildPairingURI builds a compact QR payload:
// myplayer://pair?l=<lanHostPort>&s=<tailscaleHostPort>&t=<token>
func BuildPairingURI(lanHostPort, tsHostPort, token string) string {
	q := url.Values{}
	if strings.TrimSpace(lanHostPort) != "" {
		q.Set("l", strings.TrimSpace(lanHostPort))
	}
	if strings.TrimSpace(tsHostPort) != "" {
		q.Set("s", strings.TrimSpace(tsHostPort))
	}
	if strings.TrimSpace(token) != "" {
		q.Set("t", strings.TrimSpace(token))
	}
	return "myplayer://pair?" + q.Encode()
}

// IsLoopbackRemote returns true when RemoteAddr originates from localhost (127.0.0.1 / ::1).
func IsLoopbackRemote(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	ip := net.ParseIP(strings.Trim(host, "[]"))
	return ip != nil && ip.IsLoopback()
}

func extractIP(a net.Addr) net.IP {
	switch v := a.(type) {
	case *net.IPNet:
		return v.IP
	case *net.IPAddr:
		return v.IP
	default:
		return nil
	}
}

func ipPriority(ip4 net.IP, ifaceName string) int {
	if ip4 == nil {
		return 0
	}
	base := 0
	switch {
	case ip4[0] == 192 && ip4[1] == 168:
		base = 300
	case ip4[0] == 10:
		base = 200
	case ip4[0] == 172 && ip4[1] >= 16 && ip4[1] <= 31:
		base = 150
	default:
		return 0
	}
	lower := strings.ToLower(ifaceName)
	if strings.Contains(lower, "wi-fi") || strings.Contains(lower, "wifi") ||
		strings.Contains(lower, "wlan") || strings.Contains(lower, "ethernet") || strings.Contains(lower, "以太网") {
		base += 50
	}
	return base
}
