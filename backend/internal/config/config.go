package config

import (
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

type Settings struct {
	TunnelAddress string `json:"tunnelAddress"`
	WireGuardPort int    `json:"wireguardPort"`
	AppPort       int    `json:"appPort"`
	Reachable     bool   `json:"reachable"`
	ProwlarrURL   string `json:"prowlarrUrl"`
	Peers         []Peer `json:"peers"`
}

type Connection struct {
	PublicKey     string `json:"publicKey"`
	TunnelAddress string `json:"tunnelAddress"`
	AppPort       int    `json:"appPort"`
	Reachable     bool   `json:"reachable"`
	Host          string `json:"host"`
	WireGuardPort int    `json:"wireguardPort"`
	Enabled       bool   `json:"enabled"`
}

type Peer struct {
	Connection
	Name     string   `json:"name"`
	Indexers []int    `json:"indexers"`
	Forward  []string `json:"forward"`
}

type Indexer struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
	Pin  string `json:"-"`
}

type Secrets struct {
	PrivateKey   string `json:"privateKey"`
	IndexMeshKey string `json:"indexMeshKey"`
	ProwlarrKey  string `json:"prowlarrKey"`
	ProwlarrFor  string `json:"prowlarrFor"`
}

type State struct {
	Settings
	Pins           map[int]string `json:"sourcePins"`
	SettingsOpened bool           `json:"settingsOpened,omitempty"`
	Secrets        `json:"-"`
	PublicKey      string    `json:"-"`
	Revision       string    `json:"-"`
	Indexers       []Indexer `json:"-"`
}

func fresh() State {
	var key [32]byte
	rand.Read(key[:])
	key[0] &= 248
	key[31] = key[31]&127 | 64
	var ip [4]byte
	rand.Read(ip[:])
	ip[0] = 10
	return State{
		Settings: Settings{
			TunnelAddress: netip.AddrFrom4(ip).String(), WireGuardPort: 51820, AppPort: 9698,
			Peers: []Peer{},
		},
		Secrets: Secrets{PrivateKey: base64.StdEncoding.EncodeToString(key[:]), IndexMeshKey: rand.Text()},
		Pins:    map[int]string{},
	}
}

func HexKey(key string) string {
	raw, _ := base64.StdEncoding.DecodeString(key) // Keys are validated before use.
	return hex.EncodeToString(raw)
}

func (s State) Peer(key string) (Peer, bool) {
	for _, p := range s.Peers {
		if p.PublicKey == key && p.Enabled {
			return p, true
		}
	}
	return Peer{}, false
}

func (s State) Connections() []Connection {
	var result []Connection
	for _, p := range s.Peers {
		if p.Enabled {
			result = append(result, p.Connection)
		}
	}
	return result
}

func validPort(port int) bool { return port > 0 && port <= 65535 }

func validTunnel(addr string) bool {
	ip, err := netip.ParseAddr(addr)
	return err == nil && ip.Is4() && ip.IsPrivate()
}

func validSecret(value string) bool {
	return len(value) > 0 && len(value) <= 512 && !strings.ContainsFunc(value, func(r rune) bool { return r < 33 || r > 126 })
}

func (s *State) validate() error {
	if s.Peers == nil || s.Pins == nil {
		return errors.New("incomplete settings.json; restore a valid configuration")
	}
	raw, decodeErr := base64.StdEncoding.DecodeString(s.PrivateKey)
	key, err := ecdh.X25519().NewPrivateKey(raw)
	if decodeErr != nil || err != nil || raw[0]&7 != 0 || raw[31]&192 != 64 {
		return errors.New("invalid WireGuard private key in secrets.json")
	}
	s.PublicKey = base64.StdEncoding.EncodeToString(key.PublicKey().Bytes())
	if !validSecret(s.IndexMeshKey) || len(s.IndexMeshKey) < 26 || s.IndexMeshKey == s.ProwlarrKey {
		return errors.New("use distinct, valid IndexMesh and Prowlarr keys")
	}
	if s.ProwlarrFor != s.ProwlarrURL || (s.ProwlarrURL == "") != (s.ProwlarrKey == "") {
		return errors.New("Prowlarr address and key must be configured together")
	}
	if s.ProwlarrURL != "" {
		u, err := url.Parse(s.ProwlarrURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || strings.HasSuffix(u.Host, ":") ||
			u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || !validSecret(s.ProwlarrKey) {
			return errors.New("enter a valid HTTP or HTTPS Prowlarr base URL without credentials or query, and a valid key")
		}
		if u.Port() != "" {
			if port, err := strconv.Atoi(u.Port()); err != nil || !validPort(port) {
				return errors.New("the Prowlarr URL needs a valid port (1-65535)")
			}
		}
	}
	if !validTunnel(s.TunnelAddress) || !validPort(s.WireGuardPort) || !validPort(s.AppPort) {
		return errors.New("use a private IPv4 tunnel address and valid listening ports (1-65535)")
	}
	keys := map[string]bool{s.PublicKey: true}
	ips := map[string]bool{s.TunnelAddress: true}
	for i, p := range s.Peers {
		invalid := func(reason string) error { return fmt.Errorf("peer %d: %s", i+1, reason) }
		if strings.TrimSpace(p.Name) == "" {
			return invalid("provide a name")
		}
		b, err := base64.StdEncoding.DecodeString(p.PublicKey)
		pub, keyErr := ecdh.X25519().NewPublicKey(b)
		if err != nil || keyErr != nil || b[31]&128 != 0 || base64.StdEncoding.EncodeToString(b) != p.PublicKey || keys[p.PublicKey] {
			return invalid("provide a unique WireGuard public key, not your own")
		}
		if _, err := key.ECDH(pub); err != nil {
			return invalid("invalid WireGuard public key")
		}
		if !validTunnel(p.TunnelAddress) || ips[p.TunnelAddress] || !validPort(p.AppPort) {
			return invalid("use a unique private IPv4 tunnel address and a valid application port")
		}
		if !s.Reachable && !p.Reachable {
			return invalid("at least one side must have a reachable WireGuard endpoint")
		}
		if p.Reachable && (!validPort(p.WireGuardPort) || p.Host == "" || strings.ContainsAny(p.Host, "/@?#[] \t\r\n")) {
			return invalid("provide the reachable WireGuard host and port")
		}
		keys[p.PublicKey], ips[p.TunnelAddress] = true, true
	}
	for _, p := range s.Peers {
		for _, k := range p.Forward {
			if !keys[k] || k == s.PublicKey || k == p.PublicKey {
				return errors.New("forwarding must name a different, configured peer")
			}
		}
		for _, id := range p.Indexers {
			if id <= 0 || s.ProwlarrURL == "" || s.Pins[id] == "" {
				return errors.New("refresh Prowlarr and select only available indexers")
			}
		}
		if hasDuplicates(p.Indexers) || hasDuplicates(p.Forward) {
			return errors.New("remove duplicate sharing grants")
		}
	}
	return nil
}

func hasDuplicates[T comparable](items []T) bool {
	for i, item := range items {
		if slices.Contains(items[:i], item) {
			return true
		}
	}
	return false
}
