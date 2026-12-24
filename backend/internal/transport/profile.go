package transport

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"net/url"
	"strconv"
	"strings"
)

type Profile struct{}

func (Profile) Generate() []byte {
	seed := make([]byte, ed25519.SeedSize)
	rand.Read(seed)
	return seed
}
func (Profile) PublicKey(seed []byte) string {
	if len(seed) != ed25519.SeedSize {
		return ""
	}
	return base64.StdEncoding.EncodeToString(ed25519.NewKeyFromSeed(seed).Public().(ed25519.PublicKey))
}
func (Profile) ValidKey(key string) bool {
	raw, err := base64.StdEncoding.DecodeString(key)
	return err == nil && len(raw) == ed25519.PublicKeySize && base64.StdEncoding.EncodeToString(raw) == key
}
func (Profile) ValidEndpoint(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "wss" || u.Hostname() == "" || u.User != nil || strings.ContainsAny(raw, "?#\\ \t\n") || strings.HasSuffix(u.Host, ":") {
		return false
	}
	if u.Port() == "" {
		return true
	}
	port, err := strconv.ParseUint(u.Port(), 10, 16)
	return err == nil && port > 0
}
func endpointPath(endpoint string) string {
	u, err := url.Parse(endpoint)
	if err != nil || u.Path == "" {
		return "/indexmesh"
	}
	return u.EscapedPath()
}
func (Profile) DownloadURL(params url.Values) string {
	return "https://peer.invalid/api?" + params.Encode()
}
func (Profile) DownloadParams(raw string) url.Values {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || (!strings.EqualFold(u.Host, "peer.invalid") && !strings.EqualFold(u.Host, "peer.invalid:443")) || u.User != nil || strings.Contains(raw, "#") || u.EscapedPath() != "/api" {
		return nil
	}
	v, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return nil
	}
	return v
}
