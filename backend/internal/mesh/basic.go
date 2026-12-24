package mesh

import (
	"cmp"
	"context"
	"crypto/sha256"
	"maps"
	"slices"
	"strconv"
	"sync"
	"time"

	"indexmesh/internal/config"
	nz "indexmesh/internal/newznab"
)

type hit struct {
	nz.Release
	source config.Local
}
type batch struct {
	source       config.Local
	lease        context.Context
	items        []nz.Release
	pos, limit   int
	done, failed bool
}
type snapshot struct {
	batches []batch
	seen    map[[32]byte]bool
	hits    []hit
	failed  bool
	bytes   int
	limits  nz.Limits
	next    map[int]bool
}
type history struct {
	key     [32]byte
	gate    chan struct{}
	expires time.Time
	views   []*snapshot
}
type pages struct {
	sync.Mutex
	sets    []*history
	evicted [256][32]byte
	cursor  int
}

func compare(a, b nz.Release) int {
	return cmp.Or(b.Published.Compare(a.Published), cmp.Compare(a.Title, b.Title), cmp.Compare(a.Size, b.Size))
}

func (m *Service) parallel(ctx context.Context, n int, work func(int)) {
	var wg sync.WaitGroup
	for i := range n {
		select {
		case m.slots <- struct{}{}:
			wg.Go(func() { defer func() { <-m.slots }(); work(i) })
		case <-ctx.Done():
			wg.Wait()
			return
		}
	}
	wg.Wait()
}

func (m *Service) capabilities(ctx context.Context, s config.State, sources []config.Local) (nz.Caps, []nz.Caps) {
	results := make([]nz.Caps, len(sources))
	q := nz.Query{Type: "caps", Params: map[string][]string{"t": {"caps"}}}
	m.parallel(ctx, len(sources), func(i int) {
		caps, f := m.prowl.Caps(ctx, s, sources[i].Number, q)
		if f == nil {
			results[i] = caps
		}
	})
	var combined nz.Caps
	for _, caps := range results {
		if caps.Limits.Max > 0 {
			combined.Include(caps)
		}
	}
	return combined, results
}

func (m *Service) fill(ctx context.Context, s config.State, q nz.Query, b *batch) {
	q.Params = maps.Clone(q.Params)
	q.Offset = len(b.items)
	q.Limit = b.limit
	q.Params.Set("offset", strconv.Itoa(q.Offset))
	q.Params.Set("limit", strconv.Itoa(b.limit))
	page, f := m.prowl.Search(ctx, s, b.source.Number, q)
	if f != nil {
		b.failed = ctx.Err() == nil
		return
	}
	b.done = page.RawCount < b.limit
	slices.SortStableFunc(page.Items, compare)
	b.items = append(b.items, page.Items...)
}

// Retain the ordered prefix: another stream may ask for the same offset.
func (m *Service) extend(ctx context.Context, s config.State, q nz.Query, p *snapshot) bool {
	for len(p.hits) < q.Offset+q.Limit {
		var need []*batch
		for i := range p.batches {
			b := &p.batches[i]
			if b.pos == len(b.items) && !b.done && !b.failed {
				need = append(need, b)
			}
		}
		m.parallel(ctx, len(need), func(i int) { m.fill(ctx, s, q, need[i]) })
		for _, b := range need {
			p.failed = p.failed || b.failed
			for _, r := range b.items[b.pos:] {
				p.bytes += 256 + len(r.Link) + len(r.Enclosure) + len(r.Title) + len(r.Categories)*32 + len(r.Attributes)*64
			}
		}
		if ctx.Err() != nil || p.bytes > 8<<20 {
			return false
		}
		var best *batch
		for i := range p.batches {
			b := &p.batches[i]
			if b.pos < len(b.items) && (best == nil || compare(b.items[b.pos], best.items[best.pos]) < 0) {
				best = b
			}
		}
		if best == nil {
			break
		}
		r := best.items[best.pos]
		best.pos++
		if id := r.Identity(); !p.seen[id] {
			p.seen[id] = true
			p.hits = append(p.hits, hit{r, best.source})
		}
	}
	return true
}
func (p *snapshot) page(q nz.Query) []hit {
	return p.hits[min(q.Offset, len(p.hits)):min(q.Offset+q.Limit, len(p.hits))]
}
func (p *snapshot) total() int {
	remaining := map[[32]byte]bool{}
	more := 0
	for _, b := range p.batches {
		if !b.done && !b.failed {
			more = 1
		}
		for _, r := range b.items[b.pos:] {
			if id := r.Identity(); !p.seen[id] {
				remaining[id] = true
			}
		}
	}
	return len(p.hits) + len(remaining) + more
}
func (c *pages) lookup(key [32]byte, offset int) *history {
	c.Lock()
	defer c.Unlock()
	now := time.Now()
	for _, h := range c.sets {
		if h.key == key && now.Before(h.expires) {
			return h
		}
	}
	for len(c.sets) > 0 && (len(c.sets) >= 32 || !now.Before(c.sets[0].expires)) {
		c.evicted[c.cursor] = c.sets[0].key
		c.cursor = (c.cursor + 1) % len(c.evicted)
		c.sets = slices.Delete(c.sets, 0, 1)
	}
	if offset != 0 && slices.Contains(c.evicted[:], key) {
		return nil
	}
	h := &history{key: key, gate: make(chan struct{}, 1), expires: now.Add(10 * time.Minute)}
	c.sets = append(c.sets, h)
	return h
}
func sameHits(a, b []hit) bool {
	return slices.EqualFunc(a, b, func(x, y hit) bool {
		return x.source.ID == y.source.ID && x.Identity() == y.Identity() && x.Published.Equal(y.Published)
	})
}

// Compare what was fetched, not how much each caller has consumed. Keep
// the deeper view if the other has not yet requested its next source page.
func sameBatch(a, b batch) bool {
	if len(a.items) > len(b.items) {
		a, b = b, a
	}
	if a.lease != b.lease || a.limit != b.limit || a.failed != b.failed || a.done && (!b.done || len(a.items) != len(b.items)) {
		return false
	}
	return slices.EqualFunc(a.items, b.items[:len(a.items)], func(x, y nz.Release) bool { return x.Identity() == y.Identity() && x.Published.Equal(y.Published) })
}
func (h *history) remember(p *snapshot) bool {
	h.views = slices.DeleteFunc(h.views, func(old *snapshot) bool {
		return len(old.next) == 0 || slices.ContainsFunc(old.batches, func(b batch) bool { return b.lease.Err() != nil })
	})
	used := p.bytes
	for i, old := range h.views {
		if slices.EqualFunc(old.batches, p.batches, sameBatch) {
			if len(old.hits) > len(p.hits) {
				old, p = p, old
			}
			maps.Copy(p.next, old.next)
			h.views = slices.Delete(h.views, i, i+1)
			h.views = append(h.views, p)
			return true
		}
		used += old.bytes
	}
	if used > 8<<20 {
		return false
	}
	h.views = append(h.views, p)
	return true
}
func (m *Service) basic(ctx context.Context, s config.State, p config.Peer, q nz.Query, sources []config.Local) ([]hit, int, *nz.Failure) {
	params := maps.Clone(q.Params)
	params.Del("offset")
	params.Del("limit")
	key := sha256.Sum256([]byte(p.Key + params.Encode()))
	h := m.pages.lookup(key, q.Offset)
	if h == nil {
		return nil, 0, nz.Upstream
	}
	select {
	case h.gate <- struct{}{}:
		defer func() { <-h.gate }()
	case <-ctx.Done():
		return nil, 0, nz.Upstream
	}
	access := func(l config.Local) context.Context {
		return s.Access(config.Grant{Peer: p.Key, Mode: p.To, Source: l.ID})
	}
	fresh := q.Offset == 0 || len(h.views) == 0
	var candidates []*snapshot
	if fresh {
		caps, results := m.capabilities(ctx, s, sources)
		if caps.Limits.Max == 0 {
			return nil, 0, nz.Upstream
		}
		v := &snapshot{seen: map[[32]byte]bool{}, next: map[int]bool{}, limits: caps.Limits}
		for i, src := range sources {
			limit := results[i].Limits.Max
			v.batches = append(v.batches, batch{source: src, lease: access(src), limit: limit, failed: limit == 0})
			v.failed = v.failed || limit == 0
		}
		candidates = []*snapshot{v}
	} else {
		for _, v := range h.views {
			if v.next[q.Offset] {
				candidates = append(candidates, v)
			}
		}
		if len(candidates) == 0 {
			candidates = append(candidates, h.views[len(h.views)-1])
		}
	}
	var items []hit
	for i, v := range candidates {
		if !slices.EqualFunc(v.batches, sources, func(b batch, l config.Local) bool { return b.lease == access(l) }) {
			return nil, 0, nz.Upstream
		}
		if !q.Params.Has("limit") {
			q.Limit = v.limits.Default
		}
		q.Limit = min(q.Limit, v.limits.Max)
		if !m.extend(ctx, s, q, v) {
			return nil, 0, nz.Upstream
		}
		page := v.page(q)
		if v.failed && (len(page) == 0 || fresh && q.Offset != 0) || i > 0 && !sameHits(items, page) {
			return nil, 0, nz.Upstream
		}
		items = page
	}
	for _, v := range candidates {
		if len(items) == q.Limit {
			v.next[q.Offset+len(items)] = true
		}
	}
	last := candidates[len(candidates)-1]
	if fresh && !h.remember(last) {
		return nil, 0, nz.Upstream
	}
	return slices.Clone(items), last.total(), nil
}
