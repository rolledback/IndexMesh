// Bridge one loopback TCP port to one userspace WireGuard endpoint, in either direction.
package main

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/netip"
	"os"
	"os/signal"
	"syscall"
	"time"

	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun"
	"golang.zx2c4.com/wireguard/tun/netstack"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	ip := flag.String("ip", "", "local tunnel address")
	udp := flag.Int("udp", 0, "local WireGuard port")
	remote := flag.String("peer", "", "remote tunnel address")
	endpoint := flag.Int("endpoint", 0, "remote WireGuard port on loopback")
	public := flag.String("key", "", "remote WireGuard public key")
	tcp := flag.Int("tcp", 0, "application port inside the tunnel")
	local := flag.Int("local", 0, "loopback TCP port")
	inbound := flag.Bool("inbound", false, "listen inside the tunnel instead of on loopback")
	flag.Parse()

	key, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return err
	}
	peer, err := base64.StdEncoding.DecodeString(*public)
	if err != nil || len(peer) != 32 {
		return errors.New("invalid peer key")
	}
	addr := netip.MustParseAddr(*ip)
	target := netip.MustParseAddr(*remote)
	nic, stack, err := netstack.CreateNetTUN([]netip.Addr{addr}, nil, 1420)
	if err != nil {
		return err
	}
	// Keep the queued EventUp from racing the configured bind.
	var initial tun.Event
	select {
	case initial = <-nic.Events():
	default:
	}
	if initial != tun.EventUp {
		nic.Close()
		return fmt.Errorf("expected initial WireGuard EventUp, got event %d", initial)
	}
	dev := device.NewDevice(nic, conn.NewDefaultBind(), device.NewLogger(device.LogLevelSilent, ""))
	defer dev.Close()
	if err := dev.IpcSet(fmt.Sprintf("private_key=%x\nlisten_port=%d\npublic_key=%x\nallowed_ip=%s/32\nendpoint=127.0.0.1:%d\n",
		key.Bytes(), *udp, peer, target, *endpoint)); err != nil {
		return errors.New("cannot configure test tunnel")
	}
	if err := dev.Up(); err != nil {
		return err
	}
	loopback := fmt.Sprintf("127.0.0.1:%d", *local)
	var listener net.Listener
	dial, dest := stack.DialContext, netip.AddrPortFrom(target, uint16(*tcp)).String()
	if *inbound {
		listener, err = stack.ListenTCPAddrPort(netip.AddrPortFrom(addr, uint16(*tcp)))
		dial, dest = (&net.Dialer{}).DialContext, loopback
	} else {
		listener, err = net.Listen("tcp", loopback)
	}
	if err != nil {
		return err
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	context.AfterFunc(ctx, func() { listener.Close() })
	fmt.Println(base64.StdEncoding.EncodeToString(key.PublicKey().Bytes()))
	for {
		src, err := listener.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		go func() {
			defer src.Close()
			timeout, stop := context.WithTimeout(ctx, 10*time.Second)
			defer stop()
			dst, err := dial(timeout, "tcp", dest)
			if err != nil {
				log.Print(err)
				return
			}
			defer dst.Close()
			go func() {
				io.Copy(dst, src)
				dst.Close()
			}()
			io.Copy(src, dst)
		}()
	}
}
