package mesh

import (
	"cmp"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"indexmesh/internal/config"
	nz "indexmesh/internal/newznab"
	"indexmesh/internal/prowlarr"
)

// Exchange opens one authenticated request to a configured public key.
type Transport interface {
	Exchange(context.Context, string, url.Values) (*http.Response, error)
	DownloadURL(url.Values) string
	DownloadParams(string) url.Values
}
type Service struct {
	store             *config.Store
	prowl             *prowlarr.Client
	peers             Transport
	timeout, lifetime time.Duration
	slots             chan struct{}
	pages             pages
	mu                sync.Mutex
	refs              map[string]reference
	order             []string
}
type reference struct {
	grant   config.Grant
	lease   context.Context
	expires time.Time
	value   string
}

func New(store *config.Store, prowl *prowlarr.Client, t Transport, timeout, lifetime time.Duration) *Service {
	return &Service{store: store, prowl: prowl, peers: t, timeout: timeout, lifetime: lifetime, slots: make(chan struct{}, 8), refs: map[string]reference{}}
}
func (m *Service) issue(s config.State, g config.Grant, value string) string {
	id := rand.Text()
	if g.Receive {
		mac := hmac.New(sha256.New, []byte(s.IndexMeshKey))
		mac.Write([]byte(id + g.Peer + g.Source))
		id = base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for len(m.order) > 0 && (len(m.order) >= 8192 || time.Now().After(m.refs[m.order[0]].expires)) {
		delete(m.refs, m.order[0])
		m.order = m.order[1:]
	}
	m.order = append(m.order, id)
	m.refs[id] = reference{g, s.Access(g), time.Now().Add(m.lifetime), value}
	return id
}
func (m *Service) resolve(s config.State, id, key, mode, source string, receive bool) (reference, *nz.Failure) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.refs[id]
	if !ok || time.Now().After(r.expires) {
		return r, nz.NotFound
	}
	g := r.grant
	if g.Peer != key || g.Mode != mode || g.Receive != receive || (mode == "Extended" || receive) && g.Source != source || s.Access(g) != r.lease || r.lease.Err() != nil {
		return r, nz.Denied
	}
	return r, nil
}
func (m *Service) deadline(r *http.Request, q nz.Query) (context.Context, context.CancelFunc) {
	d := m.timeout
	if q.Type == "get" {
		d = 5 * time.Minute
	}
	return context.WithTimeout(r.Context(), d)
}
func request(w http.ResponseWriter, r *http.Request, path string) (url.Values, *nz.Failure) {
	if strings.SplitN(r.RequestURI, "?", 2)[0] != path {
		w.WriteHeader(404)
		return nil, nil
	}
	if r.Method != "GET" {
		w.Header().Set("Allow", "GET")
		w.WriteHeader(405)
		return nil, nil
	}
	if r.ContentLength != 0 || len(r.TransferEncoding) > 0 {
		return nil, nz.Invalid
	}
	values, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return nil, nz.Invalid
	}
	return values, nil
}
func (m *Service) Peer(key string, w http.ResponseWriter, r *http.Request) {
	values, f := request(w, r, "/api")
	if f == nil && values != nil {
		var q nz.Query
		if q, f = nz.Parse(values); f == nil {
			f = m.provide(key, w, r, q)
		}
	}
	if f != nil {
		f.Write(w)
	}
}
func (m *Service) provide(key string, w http.ResponseWriter, r *http.Request, q nz.Query) *nz.Failure {
	ctx, cancel := m.deadline(r, q)
	defer cancel()
	mode := "Basic"
	if q.Indexer != "" || q.Type == "indexers" {
		mode = "Extended"
	}
	p, ok := m.store.Get().Peer(key)
	if !ok || p.To != mode || q.Indexer != "" && !slices.Contains(p.Shared, q.Indexer) {
		return nz.Denied
	}
	if len(p.Shared) > 0 {
		if err := m.prowl.Refresh(ctx); err != nil {
			return nz.Upstream
		}
	}
	s := m.store.Get()
	p, ok = s.Peer(key)
	if !ok || p.To != mode {
		return nz.Denied
	}
	var sources []config.Local
	var catalog nz.Catalog
	for _, l := range s.Local {
		if slices.Contains(p.Shared, l.ID) && (q.Indexer == "" || l.ID == q.Indexer) {
			sources = append(sources, l)
			catalog.Sources = append(catalog.Sources, l.Source)
		}
	}
	if q.Type == "indexers" {
		nz.WriteXML(w, catalog)
		return nil
	}
	if len(sources) == 0 {
		return nz.Denied
	}
	if q.Type == "get" {
		ref, f := m.resolve(s, q.ID, key, mode, q.Indexer, false)
		if f != nil {
			return f
		}
		stop := context.AfterFunc(ref.lease, cancel)
		defer stop()
		for _, src := range sources {
			if src.ID == ref.grant.Source {
				body, f := m.prowl.Download(ctx, s, src.Number, ref.value)
				if f != nil {
					return f
				}
				return transfer(ctx, w, body)
			}
		}
		return nz.Denied
	}
	for _, l := range sources {
		stop := context.AfterFunc(s.Access(config.Grant{Peer: key, Mode: mode, Source: l.ID}), cancel)
		defer stop()
	}
	if q.Type == "caps" {
		if mode == "Basic" {
			caps, _ := m.capabilities(ctx, s, sources)
			if caps.Limits.Max == 0 || ctx.Err() != nil {
				return nz.Upstream
			}
			nz.WriteXML(w, caps)
			return nil
		}
		caps, f := m.prowl.Caps(ctx, s, sources[0].Number, q)
		if f != nil {
			return f
		}
		nz.WriteXML(w, caps)
		return nil
	}
	var items []hit
	var total int
	if mode == "Basic" {
		var f *nz.Failure
		items, total, f = m.basic(ctx, s, p, q, sources)
		if f != nil {
			return f
		}
	} else {
		page, f := m.prowl.Search(ctx, s, sources[0].Number, q)
		if f != nil {
			return f
		}
		total = estimate(page, q)
		for _, r := range page.Items {
			items = append(items, hit{r, sources[0]})
		}
	}
	if ctx.Err() != nil {
		return nz.Upstream
	}
	var releases []nz.Release
	for _, h := range items {
		id := m.issue(s, config.Grant{Peer: key, Mode: mode, Source: h.source.ID}, h.Link)
		h.Link = m.peers.DownloadURL(download(id, q.Indexer))
		releases = append(releases, h.Release)
	}
	nz.WriteFeed(w, releases, q.Offset, total)
	return nil
}
func estimate(page nz.Page, q nz.Query) int {
	if page.Total != nil {
		return *page.Total
	}
	n := q.Offset + len(page.Items)
	if len(page.Items) == q.Limit {
		n++
	}
	return n
}
func download(id, source string) url.Values {
	v := url.Values{"t": {"get"}, "id": {id}}
	if source != "" {
		v.Set("indexer", source)
	}
	return v
}
func (m *Service) token(link, source string) string {
	v := m.peers.DownloadParams(link)
	q, f := nz.Parse(v)
	if f != nil || q.Type != "get" || q.Indexer != source {
		return ""
	}
	return q.ID
}
func transfer(ctx context.Context, w http.ResponseWriter, body io.ReadCloser) *nz.Failure {
	defer body.Close()
	if ctx.Err() != nil {
		return nz.Upstream
	}
	w.Header().Set("Content-Type", "application/x-nzb")
	// Close a stalled reader even when the overall transfer budget remains.
	controller := http.NewResponseController(w)
	abort := func() { controller.SetWriteDeadline(time.Now()); body.Close() }
	stop := context.AfterFunc(ctx, abort)
	defer stop()
	idle := time.AfterFunc(time.Minute, abort)
	defer idle.Stop()
	if _, err := io.Copy(progress{w, idle}, body); err != nil || ctx.Err() != nil {
		panic(http.ErrAbortHandler)
	}
	return nil
}

type progress struct {
	io.Writer
	idle *time.Timer
}

func (p progress) Write(data []byte) (int, error) {
	n, err := p.Writer.Write(data)
	if n > 0 {
		p.idle.Reset(time.Minute)
	}
	return n, err
}
func (m *Service) exchange(ctx context.Context, key string, v url.Values) (*http.Response, *nz.Failure) {
	resp, err := m.peers.Exchange(ctx, key, v)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || ctx.Err() != nil {
			return nil, nz.Upstream
		}
		return nil, nz.Unavailable
	}
	if resp.StatusCode == 200 {
		return resp, nil
	}
	defer resp.Body.Close()
	var e struct {
		XMLName xml.Name `xml:"error"`
		Code    int      `xml:"code,attr"`
	}
	if xml.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&e) == nil {
		for _, f := range []*nz.Failure{nz.Denied, nz.NotFound, nz.Unavailable, nz.Invalid, nz.Missing, nz.Unsupported} {
			if f.Status == resp.StatusCode && f.Code == e.Code {
				return nil, f
			}
		}
	}
	return nil, nz.Upstream
}
func (m *Service) Catalog(ctx context.Context, key string) ([]config.Source, error) {
	ctx, cancel := context.WithTimeout(ctx, m.timeout)
	defer cancel()
	resp, f := m.exchange(ctx, key, url.Values{"t": {"indexers"}})
	if f != nil {
		return nil, errors.New(f.Description)
	}
	defer resp.Body.Close()
	catalog := nz.Catalog{Sources: []config.Source{}}
	if !nz.ReadXML(resp.Body, 1<<20, &catalog) {
		return nil, errors.New("invalid peer catalog")
	}
	seen := map[string]bool{}
	for i, src := range catalog.Sources {
		id := strings.ToLower(src.ID)
		if !config.ValidID(id) || seen[id] || strings.TrimSpace(src.Name) == "" {
			return nil, errors.New("invalid peer catalog")
		}
		seen[id] = true
		catalog.Sources[i].ID = id
	}
	return catalog.Sources, nil
}
func (m *Service) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s := m.store.Get()
	for _, b := range s.Bindings {
		if r.URL.Path != b.Path() || !s.Wanted(b) {
			continue
		}
		v, f := request(w, r, b.Path())
		if f == nil && v != nil {
			f = m.consume(w, r, s, b, v)
		}
		if f != nil {
			f.Write(w)
		}
		return
	}
	w.WriteHeader(404)
}
func (m *Service) consume(w http.ResponseWriter, r *http.Request, s config.State, b config.Binding, v url.Values) *nz.Failure {
	p, _ := s.Peer(b.Peer)
	grant := config.Grant{Peer: b.Peer, Mode: p.From, Source: b.Source, Receive: true}
	if v.Has("indexer") || v.Get("t") == "indexers" || len(v["apikey"]) > 1 || v.Has("o") && (v.Get("o") != "xml" || len(v["o"]) > 1) {
		return nz.Invalid
	}
	if v.Get("t") != "get" || v.Has("apikey") {
		if subtle.ConstantTimeCompare([]byte(v.Get("apikey")), []byte(s.IndexMeshKey)) != 1 {
			return nz.Credentials
		}
	}
	v.Del("apikey")
	v.Del("o")
	if p.From == "Extended" {
		v.Set("indexer", b.Source)
	}
	q, f := nz.Parse(v)
	if f != nil {
		return f
	}
	ctx, cancel := m.deadline(r, q)
	defer cancel()
	stop := context.AfterFunc(s.Access(grant), cancel)
	defer stop()
	if q.Type == "get" {
		ref, f := m.resolve(s, q.ID, b.Peer, p.From, b.Source, true)
		if f != nil {
			return f
		}
		v = download(ref.value, q.Indexer)
	}
	resp, f := m.exchange(ctx, p.Key, v)
	if f != nil {
		return f
	}
	defer resp.Body.Close()
	switch q.Type {
	case "caps":
		caps, f := nz.ReadCaps(resp.Body)
		if f != nil {
			return f
		}
		nz.WriteXML(w, caps)
	case "get":
		body, f := nz.Download(resp)
		if f != nil {
			return f
		}
		return transfer(ctx, w, body)
	default:
		page, f := nz.ReadFeed(resp.Body, q.Offset)
		if f != nil || page.RawCount > q.Limit {
			return nz.Upstream
		}
		for i, r := range page.Items {
			id := m.token(r.Link, q.Indexer)
			if id == "" || m.token(r.Enclosure, q.Indexer) != id {
				return nz.Upstream
			}
			page.Items[i].Link = cmp.Or(b.ActiveBase, s.Base) + b.Path() + "?" + download(m.issue(s, grant, id), "").Encode()
		}
		nz.WriteFeed(w, page.Items, q.Offset, estimate(page, q))
	}
	return nil
}
