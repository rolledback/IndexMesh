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
	ErrPeerSearch       = errors.New("peer search failed")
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

func peerHost(p config.Peer) string {
	return fmt.Sprintf("%s:%d", p.TunnelAddress, p.AppPort)
}

func peerDownloadID(p config.Peer, link string) (string, error) {
	u, err := url.Parse(link)
	if err != nil || u.Scheme != "http" || u.User != nil || u.Fragment != "" || u.Path != newznab.PeerPath {
		return "", errors.New("invalid peer download URL")
	}
	implicitHTTP := p.AppPort == 80 && u.Host == p.TunnelAddress
	if !implicitHTTP && u.Host != peerHost(p) {
		return "", errors.New("download endpoint does not match the configured peer")
	}
	params, err := url.ParseQuery(u.RawQuery)
	if err != nil || params.Get("t") != "get" || len(params) != 2 {
		return "", errors.New("expected t=get and one valid download ID")
	}
	get, invalid := newznab.Parse(params)
	if invalid != nil {
		return "", fmt.Errorf("invalid download reference: %s", invalid.Diagnostic())
	}
	// Only the opaque ID survives. The next request always uses the configured tunnel endpoint.
	return get.ID, nil
}

func (m *Service) TestPeer(ctx context.Context, publicKey string, search bool) (int, error) {
	peer, ok := m.store.Get().Peer(publicKey)
	if !ok {
		return 0, errors.New("select a saved, enabled peer")
	}
	ctx, cancel := context.WithTimeout(ctx, m.timeout)
	defer cancel()
	var fail *newznab.Failure
	if search {
		select {
		case m.slots <- struct{}{}:
			defer func() { <-m.slots }()
		case <-ctx.Done():
			return 0, ErrPeerTimeout
		}
		params := newznab.SearchParams("search")
		params.Set("extended", "1")
		var page newznab.Page
		page, fail = m.searchPeer(ctx, Origin{}, peer, newznab.Query{Params: params}, 0)
		if fail == nil {
			return len(page.Items), nil
		}
	} else {
		var resp *http.Response
		resp, fail = m.forward(ctx, Origin{}, peer, url.Values{"t": {"caps"}})
		if fail == nil {
			defer resp.Body.Close()
			if newznab.ValidCapabilities(resp.Body) {
				return 0, nil
			}
		}
	}
	switch {
	case ctx.Err() == context.DeadlineExceeded:
		return 0, ErrPeerTimeout
	case fail == newznab.Denied:
		return 0, ErrPeerDenied
	case search:
		return 0, fmt.Errorf("%w: %s", ErrPeerSearch, fail.Diagnostic())
	case fail == nil:
		return 0, ErrPeerCapabilities
	default:
		return 0, ErrPeerConnection
	}
}

func (m *Service) forward(ctx context.Context, origin Origin, peer config.Peer, query url.Values) (*http.Response, *newznab.Failure) {
	if origin.visited[config.HexKey(peer.PublicKey)] {
		return nil, newznab.Loop
	}
	target := "http://" + peerHost(peer) + newznab.PeerPath + "?" + query.Encode()
	req, err := http.NewRequestWithContext(ctx, "GET", target, nil)
	if err != nil {
		return nil, newznab.Upstream
	}
	req.Header.Set("Via", origin.via+"1.1 "+m.id)
	resp, err := m.peers.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, newznab.Upstream.WithDetail("peer request timed out")
		}
		return nil, newznab.Upstream.WithDetail("peer connection failed")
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
		return nil, newznab.Upstream.WithDetail(fmt.Sprintf("peer returned HTTP %d", resp.StatusCode))
	}
}

func (m *Service) searchPeer(ctx context.Context, origin Origin, p config.Peer, q newznab.Query, offset int) (newznab.Page, *newznab.Failure) {
	resp, fail := m.forward(ctx, origin, p, q.PageParams(offset))
	if fail != nil {
		return newznab.Page{}, fail
	}
	defer resp.Body.Close()
	page, fail := newznab.ReadFeed(resp.Body, offset)
	if fail != nil {
		return newznab.Page{}, fail
	}
	for i, item := range page.Items {
		id, err := peerDownloadID(p, item.Link)
		if err != nil {
			return newznab.Page{}, newznab.Upstream.WithDetail(fmt.Sprintf("result %d: %s", i+1, err))
		}
		page.Items[i].Link = id
	}
	return page, nil
}
