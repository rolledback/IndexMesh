package mesh

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"net/url"
	"strings"

	"indexmesh/internal/config"
	"indexmesh/internal/newznab"
)

const maxHops = 16

var (
	ErrPeerTimeout      = errors.New("connection timed out")
	ErrPeerDenied       = errors.New("access denied by peer")
	ErrPeerConnection   = errors.New("could not connect to peer")
	ErrPeerCapabilities = errors.New("invalid capabilities response from peer")
)

// The zero value is the local, key-authenticated Prowlarr listener.
type Origin struct {
	key     string
	via     string
	hops    int
	visited map[string]bool
}

func Incoming(s config.State, remote string, via []string) (Origin, *newznab.Failure) {
	addr, err := netip.ParseAddrPort(remote)
	if err != nil {
		return Origin{}, newznab.Denied
	}
	var origin Origin
	for _, p := range s.Peers {
		if p.Enabled && p.TunnelAddress == addr.Addr().Unmap().String() {
			origin.key = p.PublicKey
			break
		}
	}
	if origin.key == "" {
		return Origin{}, newznab.Denied
	}
	origin.visited = map[string]bool{config.HexKey(origin.key): true}
	origin.via = strings.Join(via, ", ")
	if origin.via != "" {
		entries := strings.Split(origin.via, ",")
		origin.hops = len(entries)
		if origin.hops >= maxHops {
			return Origin{}, newznab.Loop
		}
		for _, item := range entries {
			fields := strings.Fields(item)
			if len(fields) < 2 {
				return Origin{}, newznab.Invalid
			}
			origin.visited[strings.ToLower(fields[1])] = true
		}
		if origin.visited[config.HexKey(s.PublicKey)] {
			return Origin{}, newznab.Loop
		}
		origin.via += ", "
	}
	return origin, nil
}

func endpoint(p config.Peer) string {
	return fmt.Sprintf("http://%s:%d%s", p.TunnelAddress, p.AppPort, newznab.PeerPath)
}

func (m *Service) TestPeer(ctx context.Context, publicKey string) error {
	peer, ok := m.store.Get().Peer(publicKey)
	if !ok {
		return errors.New("select a saved, enabled peer")
	}
	ctx, cancel := context.WithTimeout(ctx, m.timeout)
	defer cancel()
	resp, fail := m.forward(ctx, Origin{}, peer, url.Values{"t": {"caps"}})
	if fail == nil {
		defer resp.Body.Close()
		if newznab.ValidCapabilities(resp.Body) {
			return nil
		}
	}
	switch {
	case ctx.Err() == context.DeadlineExceeded:
		return ErrPeerTimeout
	case fail == newznab.Denied:
		return ErrPeerDenied
	case fail != nil:
		return ErrPeerConnection
	default:
		return ErrPeerCapabilities
	}
}

func (m *Service) forward(ctx context.Context, origin Origin, peer config.Peer, query url.Values) (*http.Response, *newznab.Failure) {
	if origin.visited[config.HexKey(peer.PublicKey)] {
		return nil, newznab.Loop
	}
	req, err := http.NewRequestWithContext(ctx, "GET", endpoint(peer)+"?"+query.Encode(), nil)
	if err != nil {
		return nil, newznab.Upstream
	}
	req.Header.Set("Via", origin.via+"1.1 "+m.id)
	resp, err := m.peers.Do(req)
	if err != nil {
		return nil, newznab.Upstream
	}
	if resp.StatusCode == 200 {
		return resp, nil
	}
	resp.Body.Close()
	switch resp.StatusCode {
	case 403:
		return nil, newznab.Denied
	case 404:
		return nil, newznab.NotFound
	case 508:
		return nil, newznab.Loop
	default:
		return nil, newznab.Upstream
	}
}

func (m *Service) searchPeer(ctx context.Context, origin Origin, p config.Peer, q url.Values) ([]newznab.Release, *newznab.Failure) {
	resp, fail := m.forward(ctx, origin, p, q)
	if fail != nil {
		return nil, fail
	}
	defer resp.Body.Close()
	items, fail := newznab.ReadFeed(resp.Body)
	for i, item := range items {
		u, err := url.Parse(item.Link)
		if err != nil || u.Scheme+"://"+u.Host+u.Path != endpoint(p) || u.User != nil {
			return nil, newznab.Upstream
		}
		params, err := url.ParseQuery(u.RawQuery)
		get, invalid := newznab.Parse(params)
		if err != nil || invalid != nil || get.Type != "get" || len(params) != 2 {
			return nil, newznab.Upstream
		}
		// Only the opaque ID survives. The next request always uses the configured tunnel endpoint.
		items[i].Link = get.ID
	}
	return items, fail
}
