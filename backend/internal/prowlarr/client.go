package prowlarr

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strings"
	"time"

	"indexmesh/internal/config"
	"indexmesh/internal/newznab"
)

var ErrDiscovery = errors.New("cannot load Prowlarr indexers; check the base URL and connection")
var ErrCredentials = errors.New("Prowlarr rejected the API key")

type Client struct {
	store *config.Store
	http  *http.Client
}

func New(store *config.Store, timeout time.Duration) *Client {
	return &Client{store, newznab.Client(&http.Transport{MaxConnsPerHost: 8, IdleConnTimeout: 30 * time.Second}, timeout)}
}

func (c *Client) get(ctx context.Context, target, key string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	if key != "" {
		req.Header.Set("X-Api-Key", key)
	}
	return c.http.Do(req)
}

type definition struct {
	ID             int
	Name, Protocol string
	Enable         bool
	Implementation string
	DefinitionName string
	IndexerURLs    []string
	Fields         []struct {
		Name  string
		Value json.RawMessage
	}
}

func (d definition) source(localKey string) (*config.Indexer, error) {
	if !d.Enable || !strings.EqualFold(d.Protocol, "usenet") || d.ID <= 0 || d.Name == "" {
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
	if strings.HasSuffix(strings.ToLower(route), newznab.LocalPath) {
		return nil, nil
	}
	// Bind an ID to its provider, not the editable name or any credentials.
	pin := sha256.Sum256([]byte(strings.Join([]string{d.Implementation, d.DefinitionName, u.Scheme, u.Host, route}, "\x00")))
	return &config.Indexer{ID: d.ID, Name: d.Name, Pin: fmt.Sprintf("%x", pin)}, nil
}

func (c *Client) Refresh(ctx context.Context) error {
	s := c.store.Get()
	if s.ProwlarrURL == "" {
		return errors.New("configure Prowlarr before refreshing")
	}
	resp, err := c.get(ctx, s.ProwlarrURL+"/api/v1/indexer", s.ProwlarrKey)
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
	list := []config.Indexer{}
	for _, d := range registry {
		if seen[d.ID] {
			return ErrDiscovery
		}
		seen[d.ID] = true
		src, err := d.source(s.IndexMeshKey)
		if err != nil {
			return err
		}
		if src != nil {
			list = append(list, *src)
		}
	}
	slices.SortFunc(list, func(a, b config.Indexer) int { return a.ID - b.ID })
	return c.store.Reconcile(s, list)
}

func (c *Client) Search(ctx context.Context, s config.State, id int, q newznab.Query, offset int) (newznab.Page, *newznab.Failure) {
	target := fmt.Sprintf("%s/%d/api?%s", s.ProwlarrURL, id, q.PageParams(offset).Encode())
	resp, err := c.get(ctx, target, s.ProwlarrKey)
	if err != nil {
		return newznab.Page{}, newznab.Upstream.WithDetail("Prowlarr search request failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return newznab.Page{}, newznab.Upstream.WithDetail(fmt.Sprintf("Prowlarr returned HTTP %d", resp.StatusCode))
	}
	page, failure := newznab.ReadFeed(resp.Body, offset)
	// Unlike merged peer estimates, explicit per-indexer counts must agree with the page.
	if page.Total != nil {
		n := page.RawCount
		if n == 0 && *page.Total > offset || n > 0 && *page.Total < offset+n {
			return newznab.Page{}, newznab.Upstream.WithDetail("inconsistent search page metadata")
		}
	}
	for i, r := range page.Items {
		if !ownerLink(s.ProwlarrURL, id, r.Link) || strings.Contains(r.Title, s.ProwlarrKey) || strings.Contains(r.Title, s.IndexMeshKey) {
			return newznab.Page{}, newznab.Upstream.WithDetail(fmt.Sprintf("result %d: invalid Prowlarr download link or title", i+1))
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
	if err != nil || u.User != nil || u.Fragment != "" || u.Scheme != owner.Scheme || !strings.EqualFold(u.Host, owner.Host) {
		return false
	}
	return u.Path == fmt.Sprintf("%s/%d/download", owner.Path, id) ||
		u.Path == fmt.Sprintf("%s/api/v1/indexer/%d/download", owner.Path, id)
}

func (c *Client) Download(ctx context.Context, s config.State, id int, link string) (io.ReadCloser, *newznab.Failure) {
	if !ownerLink(s.ProwlarrURL, id, link) {
		return nil, newznab.Denied
	}
	resp, err := c.get(ctx, link, s.ProwlarrKey)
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
		resp, err = c.get(ctx, location.String(), "")
		if err != nil {
			return nil, newznab.Upstream
		}
	}
	return newznab.Download(resp)
}
