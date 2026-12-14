package mesh

import (
	"cmp"
	"container/heap"
	"context"
	"crypto/sha256"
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
	paging   continuations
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
	rank  int
	next  position
	items []newznab.Release
	fail  *newznab.Failure
}

func compareReleases(a, b newznab.Release) int {
	return cmp.Or(b.Published.Compare(a.Published), cmp.Compare(a.Title, b.Title), cmp.Compare(a.Size, b.Size))
}

// Merge the next available item from each source. Sorting the entire fetched
// prefix would move late-arriving newer items onto pages already returned.
type mergeQueue []*batch

func (q mergeQueue) Len() int      { return len(q) }
func (q mergeQueue) Swap(i, j int) { q[i], q[j] = q[j], q[i] }
func (q mergeQueue) Less(i, j int) bool {
	return cmp.Or(compareReleases(q[i].items[0], q[j].items[0]), cmp.Compare(q[i].rank, q[j].rank)) < 0
}
func (q *mergeQueue) Push(x any) { *q = append(*q, x.(*batch)) }
func (q *mergeQueue) Pop() any {
	last := len(*q) - 1
	b := (*q)[last]
	*q = (*q)[:last]
	return b
}

func (q *mergeQueue) take() (newznab.Release, source) {
	b := (*q)[0]
	item := b.items[0]
	b.items = b.items[1:]
	if len(b.items) == 0 {
		heap.Pop(q)
	} else {
		heap.Fix(q, 0)
	}
	return item, b.source
}

func (m *Service) fetch(ctx context.Context, s config.State, origin Origin, q newznab.Query, prev continuation, b *batch) {
	needed := int64(q.Offset-len(prev.seen)) + int64(q.Limit)
	unique := make(map[[sha256.Size]byte]bool)
	items := b.items
	for !b.next.done {
		for _, item := range items {
			id := item.Identity()
			if !prev.seen[id] {
				unique[id] = true
			}
		}
		if int64(len(unique)) >= needed {
			return
		}
		var page newznab.Page
		if b.indexer != 0 {
			page, b.fail = m.prowlarr.Search(ctx, s, b.indexer, q, b.next.offset)
		} else {
			page, b.fail = m.searchPeer(ctx, origin, b.peer, q, b.next.offset)
		}
		if b.fail != nil {
			b.next.done = true
			return
		}
		items = page.Items
		b.advance(page)
		slices.SortStableFunc(items, compareReleases)
		b.items = append(b.items, items...)
	}
}

func (m *Service) gather(ctx context.Context, s config.State, origin Origin, q newznab.Query, prev continuation) (config.State, []*batch, *newznab.Failure) {
	local := origin.key == ""
	caller, ok := s.Peer(origin.key)
	if !local && !ok {
		return s, nil, newznab.Denied
	}
	var wg sync.WaitGroup
	start := func(snapshot config.State, src source) *batch {
		b := &batch{source: src, next: prev.positions[src.key()]}
		b.items, b.next.pending = b.next.pending, nil
		if b.next.done {
			return b
		}
		select {
		case m.slots <- struct{}{}:
			wg.Go(func() {
				defer func() { <-m.slots }()
				m.fetch(ctx, snapshot, origin, q, prev, b)
			})
		case <-ctx.Done():
			b.fail = newznab.Upstream
			b.next.done = true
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
	s := m.store.Get()
	cursor := m.paging.resume(s.Revision, origin, q)
	s, batches, failure := m.gather(ctx, s, origin, q, cursor)

	var queue mergeQueue
	more := false
	for rank, b := range batches {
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
		more = more || !b.next.done
		if len(b.items) > 0 {
			b.rank = rank
			heap.Push(&queue, b)
		}
	}
	var page []newznab.Release
	for len(queue) > 0 && len(page) < q.Limit {
		hit, src := queue.take()
		id := hit.Identity()
		if cursor.seen[id] {
			continue
		}
		cursor.seen[id] = true
		if len(cursor.seen) <= q.Offset {
			continue
		}
		ref := reference{
			caller: origin.key, peer: src.peer.PublicKey, indexer: src.indexer,
			pin: s.Pins[src.indexer], base: s.ProwlarrURL, link: hit.Link,
		}
		hit.Link = m.refs.add(ref)
		page = append(page, hit)
	}
	if len(page) == 0 && failure != nil {
		return nil, 0, failure
	}
	remaining := make(map[[sha256.Size]byte]bool)
	for _, b := range queue {
		for _, item := range b.items {
			if id := item.Identity(); !cursor.seen[id] {
				remaining[id] = true
			}
		}
	}
	total := len(cursor.seen) + len(remaining)
	if more {
		// Signal a continuation without pretending to know the deduplicated total.
		total++
	}
	// A peer may probe once more after a full final page. Don't restart its sources.
	if failure == nil && (total > len(cursor.seen) || len(page) == newznab.MaxLimit) {
		m.paging.save(cursor, batches)
	}
	return page, total, nil
}
