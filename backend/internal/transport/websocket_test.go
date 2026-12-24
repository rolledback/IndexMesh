package transport

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestBidirectionalStreams(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	a := New(ctx, make([]byte, 32), nil)
	server := httptest.NewTLSServer(a)
	defer server.Close()
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	seed := make([]byte, 32)
	rand.Read(seed)
	b := New(ctx, seed, roots)
	key := func(n *Network) string { return base64.StdEncoding.EncodeToString(n.key.Public().(ed25519.PublicKey)) }
	payload := bytes.Repeat([]byte("indexmesh"), 256<<10)
	started, stopped := make(chan struct{}), make(chan struct{})
	handle := func(want string) func(string, http.ResponseWriter, *http.Request) {
		return func(k string, w http.ResponseWriter, r *http.Request) {
			if k != want || r.Host != "peer.invalid" || r.RequestURI != "/api?"+r.URL.Query().Encode() {
				t.Error("wrong authenticated peer or origin")
			}
			if r.URL.Query().Has("wait") {
				close(started)
				<-r.Context().Done()
				close(stopped)
				return
			}
			w.Write(payload)
		}
	}
	a.Handle = handle(key(b))
	b.Handle = handle(key(a))
	a.Configure("", map[string]string{key(b): ""})
	b.Configure("", map[string]string{key(a): "wss" + strings.TrimPrefix(server.URL, "https") + "/indexmesh"})
	for a.Latency()[key(b)] == 0 || b.Latency()[key(a)] == 0 {
		select {
		case <-ctx.Done():
			t.Fatal("not connected")
		case <-time.After(time.Millisecond * 10):
		}
	}
	query, abort := context.WithCancel(ctx)
	defer abort()
	done := make(chan error, 1)
	go func() { _, err := b.Exchange(query, key(a), url.Values{"wait": {"1"}}); done <- err }()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("request did not start")
	}
	for _, pair := range [][2]*Network{{a, b}, {b, a}} {
		resp, err := pair[0].Exchange(ctx, key(pair[1]), url.Values{"t": {"caps"}})
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		if err != nil || !bytes.Equal(data, payload) {
			t.Fatalf("large exchange: %v (%d bytes)", err, len(data))
		}
	}
	abort()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("canceled exchange succeeded")
		}
	case <-time.After(time.Second):
		t.Fatal("blocked read")
	}
	select {
	case <-stopped:
	case <-time.After(time.Second):
		t.Fatal("upstream not canceled")
	}
	if _, err := a.Ping(key(b)); err != nil {
		t.Fatal(err)
	}
	a.Configure("", nil)
	if _, err := a.Ping(key(b)); err == nil {
		t.Fatal("revoked peer still connected")
	}
}

func TestBinaryProfile(t *testing.T) {
	// Read the whole message independently of whether its prefix is valid TLS.
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.CloseNow()
		conn := socket(r.Context(), ws)
		if _, err := io.Copy(io.Discard, conn); err == nil {
			t.Error("accepted invalid message")
		}
	}))
	defer server.Close()
	endpoint := "wss" + strings.TrimPrefix(server.URL, "https") + "/indexmesh"
	for _, tc := range []struct {
		kind websocket.MessageType
		size int
	}{{websocket.MessageText, 20}, {websocket.MessageBinary, messageLimit + 1}} {
		ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
		ws, _, err := websocket.Dial(ctx, endpoint, &websocket.DialOptions{HTTPClient: server.Client()})
		if err != nil {
			t.Fatal(err)
		}
		if err = ws.Write(ctx, tc.kind, make([]byte, tc.size)); err == nil {
			_, _, err = ws.Read(ctx)
		}
		ws.CloseNow()
		if err == nil || ctx.Err() != nil {
			t.Fatalf("expected prompt rejection, got %v", err)
		}
		cancel()
	}
}

func TestInnerCertificateProfile(t *testing.T) {
	n := New(t.Context(), make([]byte, 32), nil)
	cert, err := n.certificate()
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(cert.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	good := tls.ConnectionState{NegotiatedProtocol: protocol, Version: tls.VersionTLS13, PeerCertificates: []*x509.Certificate{leaf}}
	if _, err := identity(good); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*tls.ConnectionState){
		func(s *tls.ConnectionState) { s.NegotiatedProtocol = "http/1.1" },
		func(s *tls.ConnectionState) { s.DidResume = true },
		func(s *tls.ConnectionState) { s.Version = tls.VersionTLS12 },
		func(s *tls.ConnectionState) { s.PeerCertificates = nil },
		func(s *tls.ConnectionState) { s.PeerCertificates[0].NotAfter = time.Now().Add(-time.Hour) },
		func(s *tls.ConnectionState) {
			s.PeerCertificates[0].ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
		},
		func(s *tls.ConnectionState) { s.PeerCertificates[0].Signature = nil },
	} {
		state := good
		copy := *leaf
		state.PeerCertificates = []*x509.Certificate{&copy}
		change(&state)
		if _, err := identity(state); err == nil {
			t.Error("accepted invalid inner TLS state")
		}
	}
}
