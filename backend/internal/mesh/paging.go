package mesh

import (
	"crypto/sha256"
	"fmt"
	"slices"
	"strconv"
	"sync"
	"time"

	"indexmesh/internal/newznab"
)

const (
	maxSourcePages   = 32
	maxContinuations = 32
	maxPagingBytes   = 16 << 20
)

type position struct {
	offset, pages int
	done          bool
	previous      [sha256.Size]byte
	pending       []newznab.Release
}

func (b *batch) advance(page newznab.Page) {
	p := &b.next
	p.offset += page.RawCount
	p.pages++
	// Only an individual Prowlarr indexer can supply an authoritative total.
	p.done = page.RawCount != newznab.MaxLimit || p.pages >= maxSourcePages ||
		b.indexer != 0 && page.Total != nil && p.offset >= *page.Total
	if !p.done && page.Total == nil {
		// Some indexers ignore offset. Compare identities, not the rotating download tokens.
		hash := sha256.New()
		for _, item := range page.Items {
			id := item.Identity()
			hash.Write(id[:])
		}
		digest := [sha256.Size]byte(hash.Sum(nil))
		p.done = p.previous == digest
		p.previous = digest
	}
}

func (s source) key() string {
	if s.indexer != 0 {
		return strconv.Itoa(s.indexer)
	}
	return s.peer.PublicKey
}

// A new offset-zero request can reset a relay's snapshot. Keep the unconsumed
// part of each source's response so a continuation never has to make that request.
type continuation struct {
	key       [sha256.Size]byte
	expires   time.Time
	bytes     int
	seen      map[[sha256.Size]byte]bool
	positions map[string]position
}

type continuations struct {
	sync.Mutex
	recent []continuation
}

func (c *continuations) resume(revision string, origin Origin, q newznab.Query) continuation {
	key := sha256.Sum256([]byte(fmt.Sprintf("%s\n%s\n%s\n%s", revision, origin.key, origin.via, q.Params.Encode())))
	c.Lock()
	defer c.Unlock()
	for i, entry := range c.recent {
		if entry.key == key {
			// Transfer sole ownership of the maps to this request.
			c.recent = slices.Delete(c.recent, i, i+1)
			if q.Offset == len(entry.seen) && time.Now().Before(entry.expires) {
				return entry
			}
			break
		}
	}
	return continuation{
		key: key, expires: time.Now().Add(10 * time.Minute),
		seen: make(map[[sha256.Size]byte]bool), positions: make(map[string]position),
	}
}

func estimatedBytes(item newznab.Release) int {
	size := 128 + len(item.Title) + len(item.Link)
	for _, category := range item.Categories {
		size += 16 + len(category)
	}
	for _, attr := range item.Attributes {
		size += 32 + len(attr.Name) + len(attr.Value)
	}
	return size
}

func (c *continuations) save(entry continuation, batches []*batch) {
	entry.bytes = len(entry.seen) * sha256.Size
	for _, b := range batches {
		pos := b.next
		for _, item := range b.items {
			entry.bytes += estimatedBytes(item)
			if entry.bytes > maxPagingBytes {
				return
			}
		}
		// Even a duplicate can precede a newer item on the next source page.
		// Discard it at merge time, just as a cold request would.
		pos.pending = slices.Clone(b.items)
		entry.positions[b.key()] = pos
	}
	c.Lock()
	defer c.Unlock()
	now := time.Now()
	c.recent = slices.DeleteFunc(c.recent, func(old continuation) bool {
		return old.key == entry.key || !now.Before(old.expires)
	})
	budget := maxPagingBytes - entry.bytes
	for i := len(c.recent) - 1; i >= 0; i-- {
		budget -= c.recent[i].bytes
		if budget < 0 || len(c.recent)-i >= maxContinuations {
			c.recent = slices.Delete(c.recent, 0, i+1)
			break
		}
	}
	c.recent = append(c.recent, entry)
}
