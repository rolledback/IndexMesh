package mesh

import (
	"context"
	"crypto/rand"
	"io"
	"net/url"
	"slices"
	"sync"
	"time"

	"indexmesh/internal/config"
	"indexmesh/internal/newznab"
)

type reference struct {
	caller, peer string
	indexer      int
	base, pin    string
	link         string
	expires      time.Time
}

type references struct {
	sync.Mutex
	byID     map[string]reference
	order    []string
	lifetime time.Duration
}

func (r *references) add(entry reference) string {
	r.Lock()
	defer r.Unlock()
	now := time.Now()
	for len(r.order) > 0 && (len(r.order) >= 8192 || !now.Before(r.byID[r.order[0]].expires)) {
		delete(r.byID, r.order[0])
		r.order = r.order[1:]
	}
	id := rand.Text()
	entry.expires = now.Add(r.lifetime)
	r.byID[id] = entry
	r.order = append(r.order, id)
	return id
}

func (r *references) get(id string) (reference, bool) {
	r.Lock()
	defer r.Unlock()
	ref, ok := r.byID[id]
	return ref, ok && time.Now().Before(ref.expires)
}

func (r reference) shared(s config.State) bool {
	p, ok := s.Peer(r.caller)
	if r.peer != "" {
		_, enabled := s.Peer(r.peer)
		return enabled && (r.caller == "" || ok && slices.Contains(p.Forward, r.peer))
	}
	return ok && slices.Contains(p.Indexers, r.indexer) && s.ProwlarrURL == r.base && s.Pins[r.indexer] == r.pin
}

func (m *Service) Download(ctx context.Context, origin Origin, id string) (io.ReadCloser, *newznab.Failure) {
	ref, ok := m.refs.get(id)
	if !ok {
		return nil, newznab.NotFound
	}
	s := m.store.Get()
	if ref.caller != origin.key || !ref.shared(s) {
		return nil, newznab.Denied
	}
	if ref.peer != "" {
		p, _ := s.Peer(ref.peer)
		resp, fail := m.forward(ctx, origin, p, url.Values{"t": {"get"}, "id": {ref.link}})
		if fail != nil {
			return nil, fail
		}
		return newznab.Download(resp)
	}
	if err := m.prowlarr.Refresh(ctx); err != nil {
		return nil, newznab.Upstream
	}
	s = m.store.Get()
	if !ref.shared(s) {
		return nil, newznab.Denied
	}
	return m.prowlarr.Download(ctx, s, ref.indexer, ref.link)
}
