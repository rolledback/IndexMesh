package transport

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"io"
	"math/big"
	randv2 "math/rand/v2"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	yamux "github.com/libp2p/go-yamux/v5"
)

const protocol = "indexmesh/2"
const messageLimit = 64 << 10

var mismatch = errors.New("peer identity or protocol mismatch")
var offline = errors.New("peer unavailable")

type binaryConn struct{ net.Conn }

func socket(ctx context.Context, ws *websocket.Conn) net.Conn {
	raw := binaryConn{websocket.NetConn(ctx, ws, websocket.MessageBinary)}
	ws.SetReadLimit(messageLimit)
	return raw
}
func (c binaryConn) Write(data []byte) (int, error) {
	total := 0
	for len(data) > 0 {
		n, err := c.Conn.Write(data[:min(len(data), messageLimit)])
		total += n
		if err != nil {
			return total, err
		}
		data = data[n:]
	}
	return total, nil
}

type connection struct {
	endpoint string
	ctx      context.Context
	cancel   context.CancelFunc
	session  *yamux.Session
	latency  int64
	stopped  bool
	outgoing chan struct{}
	ready    chan struct{}
}
type Network struct {
	Profile
	path    string
	mu      sync.Mutex
	peers   map[string]*connection
	ctx     context.Context
	key     ed25519.PrivateKey
	outer   *http.Client
	pending chan struct{}
	Handle  func(string, http.ResponseWriter, *http.Request)
}

func New(ctx context.Context, seed []byte, roots *x509.CertPool) *Network {
	protocols := new(http.Protocols)
	protocols.SetHTTP1(true)
	return &Network{ctx: ctx, key: ed25519.NewKeyFromSeed(seed), peers: map[string]*connection{}, pending: make(chan struct{}, 32),
		outer: &http.Client{Transport: &http.Transport{Protocols: protocols, TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}
func (n *Network) Configure(endpoint string, targets map[string]string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.path = endpointPath(endpoint)
	for key, c := range n.peers {
		if endpoint, ok := targets[key]; !ok || endpoint != c.endpoint {
			delete(n.peers, key)
			c.cancel()
		}
	}
	for key, target := range targets {
		if n.peers[key] != nil {
			continue
		}
		ctx, cancel := context.WithCancel(n.ctx)
		c := &connection{endpoint: target, ctx: ctx, cancel: cancel, outgoing: make(chan struct{}, 16), ready: make(chan struct{})}
		n.peers[key] = c
		if target != "" {
			go n.dial(key, c)
		}
	}
}
func (n *Network) dial(key string, c *connection) {
	delay := time.Second
	target := c.endpoint
	if !strings.Contains(strings.TrimPrefix(target, "wss://"), "/") {
		target += "/indexmesh"
	}
	for c.ctx.Err() == nil {
		select {
		case n.pending <- struct{}{}:
		case <-c.ctx.Done():
			return
		}
		start := time.Now()
		ctx, cancel := context.WithTimeout(c.ctx, 30*time.Second)
		ws, resp, err := websocket.Dial(ctx, target, &websocket.DialOptions{HTTPClient: n.outer})
		cancel()
		if err == nil {
			err = n.run(ws, key, c)
		} else {
			<-n.pending
			if resp != nil {
				resp.Body.Close()
			}
		}
		if errors.Is(err, mismatch) {
			n.mu.Lock()
			c.stopped = true
			n.mu.Unlock()
			return
		}
		if time.Since(start) > time.Minute {
			delay = time.Second
		}
		select {
		case <-c.ctx.Done():
			return
		case <-time.After(randv2.N(delay)):
		}
		delay = min(2*delay, time.Minute)
	}
}
func (n *Network) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	n.mu.Lock()
	path := n.path
	n.mu.Unlock()
	if r.RequestURI != path || r.Method != "GET" || r.Proto != "HTTP/1.1" || r.Header.Get("Origin") != "" {
		http.NotFound(w, r)
		return
	}
	select {
	case n.pending <- struct{}{}:
	default:
		w.WriteHeader(503)
		return
	}
	ws, err := websocket.Accept(w, r, nil)
	if err != nil {
		<-n.pending
		return
	}
	n.run(ws, "", nil)
}

func (n *Network) certificate() (*tls.Certificate, error) {
	now := time.Now()
	cert := &x509.Certificate{SerialNumber: big.NewInt(now.UnixNano()), NotBefore: now.Add(-time.Hour), NotAfter: now.Add(24 * time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth, x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, n.key.Public(), n.key)
	return &tls.Certificate{Certificate: [][]byte{der}, PrivateKey: n.key}, err
}
func identity(state tls.ConnectionState) (string, error) {
	if len(state.PeerCertificates) != 1 || state.NegotiatedProtocol != protocol || state.Version != tls.VersionTLS13 || state.DidResume {
		return "", mismatch
	}
	cert := state.PeerCertificates[0]
	key, ok := cert.PublicKey.(ed25519.PublicKey)
	if !ok || !bytes.Equal(cert.RawSubject, cert.RawIssuer) || cert.CheckSignature(cert.SignatureAlgorithm, cert.RawTBSCertificate, cert.Signature) != nil || cert.KeyUsage != 0 && cert.KeyUsage&x509.KeyUsageDigitalSignature == 0 {
		return "", mismatch
	}
	pool := x509.NewCertPool()
	pool.AddCert(cert)
	for _, usage := range []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth} {
		if _, err := cert.Verify(x509.VerifyOptions{Roots: pool, KeyUsages: []x509.ExtKeyUsage{usage}}); err != nil {
			return "", mismatch
		}
	}
	return base64.StdEncoding.EncodeToString(key), nil
}

func (n *Network) handshake(ws *websocket.Conn, key string, c *connection) (*tls.Conn, string, *connection, error) {
	defer func() { <-n.pending }()
	ctx := n.ctx
	if c != nil {
		ctx = c.ctx
	}
	raw := socket(ctx, ws)
	cert, err := n.certificate()
	if err != nil {
		return nil, "", nil, err
	}
	cfg := &tls.Config{MinVersion: tls.VersionTLS13, MaxVersion: tls.VersionTLS13, NextProtos: []string{protocol}, SessionTicketsDisabled: true, Certificates: []tls.Certificate{*cert}}
	var authErr error
	cfg.VerifyConnection = func(state tls.ConnectionState) error {
		id, err := identity(state)
		n.mu.Lock()
		defer n.mu.Unlock()
		if err != nil || c != nil && key != id || c == nil && (n.peers[id] == nil || n.peers[id].endpoint != "") {
			authErr = mismatch
			return authErr
		}
		if c == nil {
			key, c = id, n.peers[id]
		}
		return nil
	}
	var conn *tls.Conn
	if c != nil {
		// The inner endpoint is authenticated by its pinned self-signed key, not DNS.
		cfg.InsecureSkipVerify = true
		conn = tls.Client(raw, cfg)
	} else {
		cfg.ClientAuth = tls.RequireAnyClientCert
		conn = tls.Server(raw, cfg)
	}
	setup, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := conn.HandshakeContext(setup); err != nil {
		if authErr != nil || strings.Contains(err.Error(), "application protocol") || strings.Contains(err.Error(), "protocol version") {
			return nil, "", nil, mismatch
		}
		return nil, "", nil, err
	}
	return conn, key, c, nil
}
func (n *Network) run(ws *websocket.Conn, expected string, dialer *connection) error {
	defer ws.CloseNow()
	conn, key, c, err := n.handshake(ws, expected, dialer)
	if err != nil {
		return err
	}
	stop := context.AfterFunc(c.ctx, func() { ws.CloseNow() })
	defer stop()
	cfg := yamux.DefaultConfig()
	cfg.MaxIncomingStreams = 16
	cfg.AcceptBacklog = 16
	cfg.MaxStreamWindowSize = 512 << 10
	cfg.LogOutput = io.Discard
	cfg.EnableKeepAlive = false
	cfg.ConnectionWriteTimeout = 15 * time.Second
	start := yamux.Server
	if dialer != nil {
		start = yamux.Client
	}
	session, err := start(conn, cfg, nil)
	if err != nil {
		return err
	}
	defer session.Close()
	sessionCtx, endSession := context.WithCancel(c.ctx)
	defer endSession()
	n.mu.Lock()
	if n.peers[key] != c || c.ctx.Err() != nil {
		n.mu.Unlock()
		return offline
	}
	old := c.session
	c.session = session
	c.latency = 0
	n.mu.Unlock()
	if old != nil {
		go old.Close()
	}
	defer func() {
		n.mu.Lock()
		defer n.mu.Unlock()
		if c.session == session {
			c.session = nil
			c.latency = 0
			select {
			case <-c.ready:
				c.ready = make(chan struct{})
			default:
			}
		}
	}()
	go func() {
		tick := time.NewTicker(25 * time.Second)
		defer tick.Stop()
		for {
			if _, err := n.measure(c, session); err != nil {
				session.Close()
				return
			}
			select {
			case <-session.CloseChan():
				return
			case <-tick.C:
			}
		}
	}()
	for {
		stream, err := session.AcceptStream()
		if err != nil {
			return err
		}
		go n.serve(sessionCtx, key, stream)
	}
}
func (n *Network) measure(c *connection, s *yamux.Session) (int64, error) {
	d, err := s.Ping()
	if err != nil {
		return 0, offline
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if c.session != s {
		return 0, offline
	}
	c.latency = max(1, d.Milliseconds())
	select {
	case <-c.ready:
	default:
		close(c.ready)
	}
	return c.latency, nil
}
func (n *Network) Wait(ctx context.Context, key string) error {
	n.mu.Lock()
	c := n.peers[key]
	if c == nil {
		n.mu.Unlock()
		return offline
	}
	ready := c.ready
	n.mu.Unlock()
	select {
	case <-ready:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-c.ctx.Done():
		return offline
	}
}
func (n *Network) Latency() map[string]int64 {
	n.mu.Lock()
	defer n.mu.Unlock()
	out := map[string]int64{}
	for key, c := range n.peers {
		out[key] = c.latency
	}
	return out
}
func (n *Network) lookup(key string) (*connection, *yamux.Session, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	c := n.peers[key]
	if c != nil && c.stopped {
		return nil, nil, mismatch
	}
	if c == nil || c.session == nil {
		return nil, nil, offline
	}
	return c, c.session, nil
}
func (n *Network) Ping(key string) (int64, error) {
	c, s, err := n.lookup(key)
	if err != nil {
		return 0, err
	}
	return n.measure(c, s)
}
