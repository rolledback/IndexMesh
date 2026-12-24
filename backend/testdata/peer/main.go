// A test peer with no IndexMesh imports. Vitest supplies independent request
// lines on stdin and serves the reverse direction from a loopback HTTP fixture.
package main

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/coder/websocket"
	yamux "github.com/libp2p/go-yamux/v5"
)

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func main() {
	endpoint, pin, ca, fixture := os.Args[1], os.Args[2], os.Args[3], os.Args[4]
	for _, raw := range []string{endpoint, fixture} {
		u, err := url.Parse(raw)
		must(err)
		if u.Hostname() != "127.0.0.1" {
			log.Fatal("fixture requires loopback")
		}
	}
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	must(err)
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour), ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth}}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, pub, key)
	must(err)
	fmt.Println(base64.StdEncoding.EncodeToString(pub))
	input := bufio.NewScanner(os.Stdin)
	if !input.Scan() {
		return
	}
	roots := x509.NewCertPool()
	pem, err := os.ReadFile(ca)
	must(err)
	if !roots.AppendCertsFromPEM(pem) {
		log.Fatal("invalid test root")
	}
	client := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots}}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, endpoint, &websocket.DialOptions{HTTPClient: client})
	must(err)
	defer ws.CloseNow()
	socket := websocket.NetConn(ctx, ws, websocket.MessageBinary)
	ws.SetReadLimit(65536)
	inner := tls.Client(socket, &tls.Config{
		MinVersion: tls.VersionTLS13, NextProtos: []string{"indexmesh/2"},
		Certificates:       []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}},
		InsecureSkipVerify: true, // self-signed certificate authenticated by the supplied public key
		VerifyConnection: func(state tls.ConnectionState) error {
			if len(state.PeerCertificates) != 1 || state.NegotiatedProtocol != "indexmesh/2" {
				return errors.New("unexpected TLS profile")
			}
			cert := state.PeerCertificates[0]
			key, ok := cert.PublicKey.(ed25519.PublicKey)
			if !ok || base64.StdEncoding.EncodeToString(key) != pin || time.Now().Before(cert.NotBefore) || time.Now().After(cert.NotAfter) {
				return errors.New("invalid server identity")
			}
			return cert.CheckSignature(cert.SignatureAlgorithm, cert.RawTBSCertificate, cert.Signature)
		},
	})
	must(inner.HandshakeContext(ctx))
	session, err := yamux.Client(inner, nil, nil)
	must(err)
	defer session.Close()
	go func() {
		for {
			stream, err := session.AcceptStream()
			if err != nil {
				return
			}
			func() {
				defer stream.Close()
				req, err := http.ReadRequest(bufio.NewReader(stream))
				must(err)
				if req.Method != "GET" || req.Host != "peer.invalid" || req.URL.EscapedPath() != "/api" || req.Body != http.NoBody || req.Proto != "HTTP/1.1" {
					log.Fatal("invalid request on reverse stream")
				}
				resp, err := client.Get(fixture + "/api?" + req.URL.RawQuery)
				must(err)
				defer resp.Body.Close()
				resp.Write(stream)
			}()
		}
	}()
	fmt.Println("ready")
	for input.Scan() {
		var req struct{ Request, Body string }
		must(json.Unmarshal(input.Bytes(), &req))
		method, _, _ := strings.Cut(req.Request, " ")
		stream, err := session.OpenStream(ctx)
		must(err)
		must(stream.SetDeadline(time.Now().Add(5 * time.Second)))
		_, err = fmt.Fprintf(stream, "%s HTTP/1.1\r\nHost: peer.invalid\r\nContent-Length: %d\r\n\r\n%s", req.Request, len(req.Body), req.Body)
		must(err)
		reader := bufio.NewReader(stream)
		resp, err := http.ReadResponse(reader, &http.Request{Method: method})
		must(err)
		data, err := io.ReadAll(resp.Body)
		must(err)
		resp.Body.Close()
		// ReadResponse hides any illegal HEAD payload. Inspect the wire to FIN.
		if method == http.MethodHead {
			data, err = io.ReadAll(reader)
			must(err)
		}
		stream.Close()
		must(json.NewEncoder(os.Stdout).Encode(map[string]any{"status": resp.StatusCode, "body": string(data), "allow": resp.Header.Get("Allow")}))
	}
	must(input.Err())
}
