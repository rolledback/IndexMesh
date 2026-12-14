package mesh

import (
	"cmp"
	"context"
	"log"
	"net/http"
	"slices"
	"sync"
	"time"

	"indexmesh/internal/config"
	"indexmesh/internal/newznab"
	"indexmesh/internal/prowlarr"
)

type Service struct {
	store    *config.Store
	prowlarr *prowlarr.Client
	peers    *http.Client
	id       string
	slots    chan struct{}
	timeout  time.Duration
	refs     references
}

func New(store *config.Store, prowl *prowlarr.Client, peers *http.Client, timeout, lifetime time.Duration) *Service {
	return &Service{
		store: store, prowlarr: prowl, peers: peers, id: config.HexKey(store.Get().PublicKey),
		slots: make(chan struct{}, 8), timeout: timeout,
		refs: references{byID: map[string]reference{}, lifetime: lifetime},
	}
}

type source struct {
	indexer int
	peer    config.Peer
}

type batch struct {
	source
	items []newznab.Release
	fail  *newznab.Failure
}

func (m *Service) gather(ctx context.Context, origin Origin, q newznab.Query) (config.State, []*batch, *newznab.Failure) {
	s := m.store.Get()
	local := origin.key == ""
	caller, ok := s.Peer(origin.key)
	if !local && !ok {
		return s, nil, newznab.Denied
	}
	var wg sync.WaitGroup
	start := func(snapshot config.State, src source) *batch {
		b := &batch{source: src}
		select {
		case m.slots <- struct{}{}:
			wg.Go(func() {
				defer func() { <-m.slots }()
				if b.indexer != 0 {
					b.items, b.fail = m.prowlarr.Search(ctx, snapshot, b.indexer, q.Params)
				} else {
					b.items, b.fail = m.searchPeer(ctx, origin, b.peer, q.Params)
				}
			})
		case <-ctx.Done():
			b.fail = newznab.Upstream
		}
		return b
	}

	// Downstream peers do not depend on local Prowlarr discovery.
	var downstream, owned []*batch
	visited := false
	for _, p := range s.Peers {
		if !p.Enabled || (!local && !slices.Contains(caller.Forward, p.PublicKey)) {
			continue
		}
		if origin.visited[config.HexKey(p.PublicKey)] {
			visited = true
			continue
		}
		downstream = append(downstream, start(s, source{peer: p}))
	}
	var failure *newznab.Failure
	if len(caller.Indexers) != 0 {
		err := m.prowlarr.Refresh(ctx)
		s = m.store.Get()
		caller, ok = s.Peer(origin.key)
		if !ok {
			wg.Wait()
			return s, nil, newznab.Denied
		}
		if err != nil {
			log.Print("search: Prowlarr discovery failed")
			failure = newznab.Upstream
		} else {
			for _, id := range caller.Indexers {
				owned = append(owned, start(s, source{indexer: id}))
			}
		}
	}
	wg.Wait()
	batches := append(owned, downstream...)
	if len(batches) == 0 && failure == nil {
		switch {
		case local:
			failure = newznab.Unavailable
		case visited:
			failure = newznab.Loop
		default:
			failure = newznab.Denied
		}
	}
	return s, batches, failure
}

func (m *Service) Search(ctx context.Context, origin Origin, q newznab.Query) ([]newznab.Release, int, *newznab.Failure) {
	// Reserve time at each hop for the caller to receive partial results.
	ctx, cancel := context.WithTimeout(ctx, m.timeout-m.timeout/maxHops*time.Duration(origin.hops))
	defer cancel()
	s, batches, failure := m.gather(ctx, origin, q)

	type match struct {
		newznab.Release
		source
	}
	var matches []match
	for _, b := range batches {
		if b.fail != nil {
			if b.indexer != 0 {
				log.Printf("search: Prowlarr indexer %d failed: %s", b.indexer, b.fail.Diagnostic())
			} else {
				log.Printf("search: peer %.12s failed: %s", config.HexKey(b.peer.PublicKey), b.fail.Diagnostic())
			}
			if len(batches) == 1 && failure == nil {
				failure = b.fail
			} else {
				failure = newznab.Upstream
			}
		}
		for _, r := range b.items {
			matches = append(matches, match{r, b.source})
		}
	}
	if len(matches) == 0 && failure != nil {
		return nil, 0, failure
	}
	slices.SortStableFunc(matches, func(a, b match) int {
		return cmp.Or(b.Published.Compare(a.Published), cmp.Compare(a.Title, b.Title), cmp.Compare(a.Size, b.Size))
	})
	type identity struct {
		title string
		size  int64
	}
	seen := map[identity]bool{}
	var page []newznab.Release
	for _, hit := range matches {
		key := identity{hit.Title, hit.Size}
		if seen[key] {
			continue
		}
		seen[key] = true
		if len(seen) <= q.Offset || len(page) >= q.Limit {
			continue
		}
		ref := reference{
			caller: origin.key, peer: hit.peer.PublicKey, indexer: hit.indexer,
			pin: s.Pins[hit.indexer], base: s.ProwlarrURL, link: hit.Link,
		}
		hit.Link = m.refs.add(ref)
		page = append(page, hit.Release)
	}
	return page, len(seen), nil
}
