package main

import (
	"context"
	"crypto/x509"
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
	"indexmesh/internal/prowlarr"
	"indexmesh/internal/transport"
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
	peer := flag.String("peer", "127.0.0.1:9698", "WebSocket listener behind HTTPS proxy")
	ca := flag.String("ca", "", "PEM trust bundle for outbound WebSockets instead of system roots")
	timeout := flag.Duration("timeout", 30*time.Second, "query timeout")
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

	var roots *x509.CertPool
	if *ca != "" {
		pem, err := os.ReadFile(*ca)
		if err != nil {
			return err
		}
		roots = x509.NewCertPool()
		if !roots.AppendCertsFromPEM(pem) {
			return errors.New("invalid WebSocket CA bundle")
		}
	}
	socket, err := net.Listen("tcp", *peer)
	if err != nil {
		return err
	}
	defer socket.Close()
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
	store, err := config.Open(*configDir, *staticDir, transport.Profile{})
	if err != nil {
		return err
	}
	prowl := prowlarr.New(store, *timeout*3/4)
	peers := transport.New(ctx, store.Get().Seed, roots)
	api := mesh.New(store, prowl, peers, *timeout, *lifetime)
	peers.Handle = api.Peer
	settings := handlers.Admin{
		Store: store, Mesh: api, Prowlarr: prowl, Network: peers,
		StaticDir: *staticDir, AllowedHost: adminHost,
	}
	log.Printf("settings: http://%s; Newznab: http://%s; peer: http://%s", website.Addr(), local.Addr(), socket.Addr())
	return serve(ctx, map[net.Listener]http.Handler{
		website: settings.Handler(),
		local:   api,
		socket:  peers,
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
