package prowlarr

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"indexmesh/internal/config"
	"indexmesh/internal/newznab"
)

var ErrDiscovery = errors.New("cannot load Prowlarr indexers; check the base URL and connection")
var ErrCredentials = errors.New("Prowlarr rejected the API key")

type Client struct {
	store     *config.Store
	http      *http.Client
	downloads *http.Client
}

func New(store *config.Store, timeout time.Duration) *Client {
	return &Client{store, newznab.Client(&http.Transport{MaxConnsPerHost: 8, IdleConnTimeout: 30 * time.Second}, timeout), newznab.Client(&http.Transport{MaxConnsPerHost: 8, IdleConnTimeout: 30 * time.Second, ResponseHeaderTimeout: 60 * time.Second}, 5*time.Minute)}
}

func get(ctx context.Context, client *http.Client, target, key string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	if key != "" {
		req.Header.Set("X-Api-Key", key)
	}
	return client.Do(req)
}

type definition struct {
	ID             int
	Name, Protocol string
	Enable         *bool
	Implementation string
	DefinitionName string
	Added          string
	IndexerURLs    []string
	Fields         []struct {
		Name  string
		Value json.RawMessage
	}
}

var meshPath = regexp.MustCompile(`(?i)/indexmesh(?:/[^/]+)?/api/?$`)

func (d definition) source(localKey string) (*config.Local, error) {
	if !*d.Enable || !strings.EqualFold(d.Protocol, "usenet") {
		return nil, nil
	}
	var base, apiPath, key string
	for _, field := range d.Fields {
		var value *string
		switch strings.ToLower(field.Name) {
		case "baseurl":
			value = &base
		case "apipath":
			value = &apiPath
		case "apikey":
			value = &key
		default:
			continue
		}
		if len(field.Value) != 0 && json.Unmarshal(field.Value, value) != nil {
			return nil, ErrDiscovery
		}
	}
	if base == "" && len(d.IndexerURLs) > 0 {
		base = d.IndexerURLs[0]
	}
	u, err := url.Parse(base)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || key == localKey {
		return nil, nil
	}
	if apiPath == "" {
		apiPath = "/api"
	}
	route := path.Join("/", u.Path, apiPath)
	decoded, err := url.PathUnescape(apiPath)
	if err != nil {
		return nil, ErrDiscovery
	}
	if meshPath.MatchString(path.Join("/", u.Path, decoded)) || meshPath.MatchString(u.Path) {
		return nil, nil
	}
	// Bind an ID to its provider, not the editable name or any credentials.
	pin := sha256.Sum256([]byte(strings.Join([]string{d.Implementation, d.DefinitionName, d.Added, u.Scheme, u.Host, route}, "\x00")))
	return &config.Local{Number: d.ID, Source: config.Source{Name: d.Name}, Pin: fmt.Sprintf("%x", pin)}, nil
}

func (c *Client) Discover(ctx context.Context, s *config.State) error {
	if s.URL == "" {
		return errors.New("configure Prowlarr before refreshing")
	}
	resp, err := get(ctx, c.http, s.URL+"/api/v1/indexer", s.ProwlarrKey)
	if err != nil {
		return ErrDiscovery
	}
	defer resp.Body.Close()
	if resp.StatusCode == 401 || resp.StatusCode == 403 {
		return ErrCredentials
	}
	if resp.StatusCode != 200 {
		return ErrDiscovery
	}
	var registry []definition
	const max = 8 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, max+1))
	if err != nil || len(data) > max || json.Unmarshal(data, &registry) != nil || registry == nil {
		return ErrDiscovery
	}
	seen := map[int]bool{}
	list := []config.Local{}
	for _, d := range registry {
		if seen[d.ID] || d.ID <= 0 || d.Name == "" || d.Protocol == "" || d.Enable == nil {
			return ErrDiscovery
		}
		seen[d.ID] = true
		src, err := d.source(s.IndexMeshKey)
		if err != nil {
			return err
		}
		if src != nil {
			for _, old := range s.Local {
				if old.Number == src.Number && old.Pin == src.Pin {
					src.ID = old.ID
				}
			}
			if src.ID == "" {
				src.ID = uuid.NewString()
			}
			list = append(list, *src)
		}
	}
	slices.SortFunc(list, func(a, b config.Local) int { return a.Number - b.Number })
	s.Local = list
	s.Peers = slices.Clone(s.Peers)
	for i, p := range s.Peers {
		s.Peers[i].Shared = slices.DeleteFunc(slices.Clone(p.Shared), func(id string) bool {
			return !slices.ContainsFunc(list, func(l config.Local) bool { return l.ID == id })
		})
	}
	return nil
}
func (c *Client) Refresh(ctx context.Context) error {
	s := c.store.Get()
	if err := c.Discover(ctx, &s); err != nil {
		return err
	}
	// A simultaneous import can finish while this peer's registry read is
	// in flight. An unchanged discovery has nothing to commit or overwrite.
	current := c.store.Get()
	if current.URL == s.URL && current.ProwlarrKey == s.ProwlarrKey && slices.Equal(current.Local, s.Local) {
		return nil
	}
	return c.store.Save(s)
}
func (c *Client) query(ctx context.Context, s config.State, id int, q newznab.Query) (*http.Response, *newznab.Failure) {
	params := maps.Clone(q.Params)
	params.Del("indexer")
	target := fmt.Sprintf("%s/%d/api?%s", s.URL, id, params.Encode())
	resp, err := get(ctx, c.http, target, s.ProwlarrKey)
	if err != nil {
		return nil, newznab.Upstream
	}
	if resp.StatusCode != 200 {
		resp.Body.Close()
		return nil, newznab.Upstream
	}
	return resp, nil
}
func (c *Client) Caps(ctx context.Context, s config.State, id int, q newznab.Query) (newznab.Caps, *newznab.Failure) {
	resp, f := c.query(ctx, s, id, q)
	if f != nil {
		return newznab.Caps{}, f
	}
	defer resp.Body.Close()
	return newznab.ReadCaps(resp.Body)
}
func (c *Client) Search(ctx context.Context, s config.State, id int, q newznab.Query) (newznab.Page, *newznab.Failure) {
	resp, f := c.query(ctx, s, id, q)
	if f != nil {
		return newznab.Page{}, f
	}
	defer resp.Body.Close()
	page, failure := newznab.ReadFeed(resp.Body, q.Offset)
	if page.RawCount > q.Limit {
		return newznab.Page{}, newznab.Upstream
	}
	for _, r := range page.Items {
		if len(r.Link) > 16<<10 || !ownerLink(s.URL, id, r.Link) || r.Link != r.Enclosure || strings.Contains(r.Title, s.ProwlarrKey) || strings.Contains(r.Title, s.IndexMeshKey) {
			return newznab.Page{}, newznab.Upstream
		}
	}
	return page, failure
}

func ownerLink(base string, id int, link string) bool {
	owner, err := url.Parse(base)
	if err != nil {
		return false
	}
	u, err := url.Parse(link)
	if err != nil || u.User != nil || strings.Contains(link, "#") || u.Scheme != owner.Scheme || !strings.EqualFold(u.Host, owner.Host) || u.RawPath != "" {
		return false
	}
	return u.Path == fmt.Sprintf("%s/%d/download", owner.Path, id) ||
		u.Path == fmt.Sprintf("%s/api/v1/indexer/%d/download", owner.Path, id)
}

func (c *Client) Download(ctx context.Context, s config.State, id int, link string) (io.ReadCloser, *newznab.Failure) {
	if !ownerLink(s.URL, id, link) {
		return nil, newznab.Denied
	}
	resp, err := get(ctx, c.downloads, link, s.ProwlarrKey)
	if err != nil {
		return nil, newznab.Upstream
	}
	for redirects := 0; resp.StatusCode >= 300 && resp.StatusCode < 400; redirects++ {
		location, err := resp.Location()
		resp.Body.Close()
		if err != nil || redirects >= 4 || (location.Scheme != "http" && location.Scheme != "https") ||
			location.User != nil || strings.Contains(location.String(), s.ProwlarrKey) || strings.Contains(location.String(), s.IndexMeshKey) {
			return nil, newznab.Upstream
		}
		// A fresh request also prevents Referer or custom authentication headers crossing origins.
		resp, err = get(ctx, c.downloads, location.String(), "")
		if err != nil {
			return nil, newznab.Upstream
		}
	}
	return newznab.Download(resp)
}
