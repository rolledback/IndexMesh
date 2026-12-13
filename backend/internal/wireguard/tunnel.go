package wireguard

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strings"
	"time"

	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun"
	"golang.zx2c4.com/wireguard/tun/netstack"

	"indexmesh/internal/config"
)

type Tunnel struct {
	net.Listener
	DialContext func(context.Context, string, string) (net.Conn, error)
	device      *device.Device
	peers       map[string]peer
}

type peer struct {
	address, host string
	port, keep    int
}

func Open(address string, port, appPort int, privateKey string) (*Tunnel, error) {
	ip := netip.MustParseAddr(address)
	nic, stack, err := netstack.CreateNetTUN([]netip.Addr{ip}, nil, 1420)
	if err != nil {
		return nil, err
	}
	// CreateNetTUN queues EventUp before returning. Consume it before NewDevice starts
	// its event reader: only the explicit Up after IpcSet may bind the UDP port.
	var initial tun.Event
	select {
	case initial = <-nic.Events():
	default:
	}
	if initial != tun.EventUp {
		nic.Close()
		return nil, fmt.Errorf("expected initial WireGuard EventUp, got event %d", initial)
	}
	d := device.NewDevice(nic, conn.NewDefaultBind(), device.NewLogger(device.LogLevelSilent, ""))
	if err := d.IpcSet(fmt.Sprintf("private_key=%s\nlisten_port=%d\n", config.HexKey(privateKey), port)); err != nil {
		d.Close()
		return nil, fmt.Errorf("cannot configure WireGuard on UDP port %d", port)
	}
	if err := d.Up(); err != nil {
		d.Close()
		return nil, fmt.Errorf("starting WireGuard on UDP port %d: %w", port, err)
	}
	l, err := stack.ListenTCPAddrPort(netip.AddrPortFrom(ip, uint16(appPort)))
	if err != nil {
		d.Close()
		return nil, err
	}
	return &Tunnel{Listener: l, DialContext: stack.DialContext, device: d}, nil
}

func (t *Tunnel) Close() {
	t.Listener.Close()
	t.device.Close()
}

// Resolve changes before touching the device. Leave other peers' sessions and learned endpoints alone.
func (t *Tunnel) Configure(reachable bool, peers []config.Connection) error {
	next := make(map[string]peer)
	var add, remove strings.Builder
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, p := range peers {
		key := config.HexKey(p.PublicKey)
		spec := peer{address: p.TunnelAddress}
		if p.Reachable {
			spec.host, spec.port = p.Host, p.WireGuardPort
			if !reachable {
				spec.keep = 25
			}
		}
		next[key] = spec
		if t.peers[key] == spec {
			continue
		}
		fmt.Fprintf(&add, "public_key=%s\nallowed_ip=%s/32\npersistent_keepalive_interval=%d\n", key, spec.address, spec.keep)
		if p.Reachable {
			ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", p.Host)
			if err != nil || len(ips) == 0 {
				return errors.New("cannot resolve a peer's WireGuard host; check the host name and DNS")
			}
			fmt.Fprintf(&add, "endpoint=%s\n", netip.AddrPortFrom(ips[0].Unmap(), uint16(spec.port)))
		}
	}
	for key, old := range t.peers {
		if next[key] != old {
			fmt.Fprintf(&remove, "public_key=%s\nremove=true\n", key)
		}
	}
	if remove.Len()+add.Len() > 0 {
		if err := t.device.IpcSet(remove.String() + add.String()); err != nil {
			return errors.New("cannot apply WireGuard peer configuration")
		}
	}
	t.peers = next
	return nil
}
