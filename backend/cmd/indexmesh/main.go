package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"indexmesh/internal/config"
	"indexmesh/internal/handlers"
	"indexmesh/internal/mesh"
	"indexmesh/internal/newznab"
	"indexmesh/internal/prowlarr"
	"indexmesh/internal/wireguard"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	configDir := flag.String("config", "config", "persistent directory")
	staticDir := flag.String("static", "frontend", "settings website directory")
	admin := flag.String("listen", "127.0.0.1:8080", "trusted administration address")
	healthcheck := flag.Bool("healthcheck", false, "check the local administration listener and exit")
	apiAddr := flag.String("newznab", "127.0.0.1:9697", "local Prowlarr listener")
	udp := flag.Int("wireguard-port", 0, "override saved WireGuard UDP port (initially 51820)")
	app := flag.Int("app-port", 0, "override saved peer application port (initially 9698)")
	address := flag.String("tunnel", "", "override saved private IPv4 tunnel address")
	timeout := flag.Duration("timeout", 15*time.Second, "upstream HTTP timeout")
	lifetime := flag.Duration("download-ttl", 30*time.Minute, "download reference lifetime")
	flag.Parse()
	if *healthcheck {
		client := http.Client{Timeout: 4 * time.Second}
		resp, err := client.Get("http://" + *admin + "/health")
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return errors.New("health check failed: " + resp.Status)
		}
		return nil
	}
	if *timeout <= 0 || *lifetime <= 0 {
		return errors.New("timeout and download lifetime must be positive")
	}
	adminHost := strings.TrimSpace(os.Getenv("INDEXMESH_ADMIN_HOST"))
	if net.ParseIP(adminHost) == nil && strings.ContainsAny(adminHost, " \t\r\n:/\\?#@,[]*") {
		return errors.New("INDEXMESH_ADMIN_HOST must be one hostname or IP address without a scheme or port")
	}

	store, err := config.Open(*configDir, *staticDir)
	if err != nil {
		return err
	}
	cfg, err := store.Startup(*udp, *app, *address)
	if err != nil {
		return err
	}
	tunnel, err := wireguard.Open(cfg.TunnelAddress, cfg.WireGuardPort, cfg.AppPort, cfg.PrivateKey)
	if err != nil {
		return err
	}
	defer tunnel.Close()
	if err := tunnel.Configure(cfg.Reachable, cfg.Connections()); err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	local, err := net.Listen("tcp", *apiAddr)
	if err != nil {
		return err
	}
	defer local.Close()
	website, err := net.Listen("tcp", *admin)
	if err != nil {
		return err
	}
	defer website.Close()
	if err := store.SaveStartup(cfg); err != nil {
		return err
	}
	_, port, _ := net.SplitHostPort(local.Addr().String())
	prowl := prowlarr.New(store, *timeout)
	peers := newznab.Client(&http.Transport{
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			ctx, cancel := context.WithTimeout(ctx, *timeout)
			defer cancel()
			return tunnel.DialContext(ctx, network, addr)
		},
	}, *timeout)
	api := handlers.API{Store: store, Mesh: mesh.New(store, prowl, peers, *timeout, *lifetime)}
	settings := handlers.Admin{
		Store: store, Mesh: api.Mesh, Prowlarr: prowl, Configure: tunnel.Configure,
		StaticDir: *staticDir, NewznabPort: port, AllowedHost: adminHost,
	}
	log.Printf("settings: http://%s; Newznab: http://%s/indexmesh/api; WireGuard: UDP %d", website.Addr(), local.Addr(), cfg.WireGuardPort)
	return serve(ctx, map[net.Listener]http.Handler{
		website:         settings.Handler(),
		local:           api.Local(),
		tunnel.Listener: api.Peer(),
	})
}

func serve(ctx context.Context, endpoints map[net.Listener]http.Handler) error {
	errs := make(chan error, len(endpoints))
	var servers []*http.Server
	for listener, handler := range endpoints {
		server := &http.Server{
			Handler: handler, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 30 * time.Second,
			BaseContext: func(net.Listener) context.Context { return ctx },
		}
		servers = append(servers, server)
		go func() { errs <- server.Serve(listener) }()
	}
	var result error
	select {
	case result = <-errs:
	case <-ctx.Done():
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, server := range servers {
		result = errors.Join(result, server.Shutdown(shutdown))
	}
	return result
}
