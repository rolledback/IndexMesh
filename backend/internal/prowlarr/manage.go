package prowlarr

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"

	"indexmesh/internal/config"
)

var ErrSync = errors.New("settings saved; Prowlarr sync failed. Check callback URL and peer results, then retry sync in Prowlarr settings")

type resource map[string]json.RawMessage

func (r resource) set(field string, value any) { r[field], _ = json.Marshal(value) }
func (r resource) text(field string) string    { var s string; json.Unmarshal(r[field], &s); return s }
func (r resource) number(field string) int     { var n int; json.Unmarshal(r[field], &n); return n }
func (r resource) fields() []resource          { var f []resource; json.Unmarshal(r["fields"], &f); return f }
func (r resource) field(name string) string {
	for _, f := range r.fields() {
		if f.text("name") == name {
			return f.text("value")
		}
	}
	return ""
}
func (c *Client) api(ctx context.Context, s config.State, method, path string, input, output any) error {
	var body bytes.Buffer
	if input != nil {
		if err := json.NewEncoder(&body).Encode(input); err != nil {
			return ErrSync
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, s.URL+"/api/v1/"+path, &body)
	if err != nil {
		return ErrSync
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Api-Key", s.ProwlarrKey)
	resp, err := c.http.Do(req)
	if err != nil {
		return ErrSync
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return ErrSync
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil || output != nil && json.Unmarshal(data, output) != nil {
		return ErrSync
	}
	return nil
}
func (c *Client) template(ctx context.Context, s config.State) (resource, error) {
	var schema, profiles []resource
	if c.api(ctx, s, "GET", "indexer/schema", nil, &schema) != nil || c.api(ctx, s, "GET", "appprofile", nil, &profiles) != nil || len(profiles) == 0 || profiles[0].number("id") <= 0 {
		return nil, ErrSync
	}
	for _, r := range schema {
		if r.text("implementation") != "Newznab" || r.text("name") != "Generic Newznab" || r.text("configContract") != "NewznabSettings" {
			continue
		}
		delete(r, "presets")
		delete(r, "id")
		r.set("appProfileId", profiles[0].number("id"))
		return r, nil
	}
	return nil, ErrSync
}
func (c *Client) tags(ctx context.Context, s config.State, labels string) ([]int, error) {
	ids := []int{}
	if labels == "" {
		return ids, nil
	}
	var tags []resource
	if c.api(ctx, s, "GET", "tag", nil, &tags) != nil {
		return nil, ErrSync
	}
	for _, label := range strings.Split(labels, ",") {
		label = strings.ToLower(strings.TrimSpace(label))
		var id int
		for _, t := range tags {
			if strings.EqualFold(t.text("label"), label) {
				id = t.number("id")
			}
		}
		if id == 0 {
			var created resource
			if c.api(ctx, s, "POST", "tag", map[string]string{"label": label}, &created) != nil || created.number("id") <= 0 || !strings.EqualFold(created.text("label"), label) {
				return nil, ErrSync
			}
			id = created.number("id")
			tags = append(tags, created)
		}
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids, nil
}
func (c *Client) upsert(ctx context.Context, s config.State, b config.Binding, r resource) error {
	p, _ := s.Peer(b.Peer)
	o := p.Options[b.Source]
	name := o.Name
	if name == "" {
		for _, f := range s.Feeds(p) {
			if f.ID == b.Source {
				name = f.Name + " (IndexMesh - " + p.Name + ")"
			}
		}
	}
	priority := cmp.Or(o.Priority, s.Priority)
	tags, err := c.tags(ctx, s, o.Tags)
	if err != nil {
		return err
	}
	id := r.number("id")
	method, path := "POST", "indexer"
	if r == nil {
		r, err = c.template(ctx, s)
		if err != nil {
			return err
		}
	} else {
		if id <= 0 {
			return ErrSync
		}
		method, path = "PUT", fmt.Sprintf("indexer/%d", id)
	}
	var oldTags []int
	json.Unmarshal(r["tags"], &oldTags)
	slices.Sort(oldTags)
	fields := r.fields()
	values := map[string]string{"baseUrl": s.Base, "apiPath": b.Path(), "apiKey": s.IndexMeshKey}
	changed := id == 0 || r.text("name") != name || r.number("priority") != priority || string(r["enable"]) != "true" || string(r["redirect"]) != "true" || !slices.Equal(oldTags, tags)
	for _, f := range fields {
		k := f.text("name")
		if v, ok := values[k]; ok {
			old := f.text("value")
			if old != v && (k != "apiKey" || old != "" && strings.Trim(old, "*") != "") {
				changed = true
			}
			f.set("value", v)
			delete(values, k)
		}
	}
	if len(values) > 0 {
		return ErrSync
	}
	if !changed {
		return nil
	}
	r.set("fields", fields)
	r.set("enable", true)
	r.set("redirect", true)
	r.set("priority", priority)
	r.set("name", name)
	r.set("tags", tags)
	// Enabled creates and updates run Prowlarr's own test (including callbacks).
	var saved resource
	if c.api(ctx, s, method, path, r, &saved) != nil || saved.number("id") <= 0 || id != 0 && saved.number("id") != id ||
		saved.field("apiPath") != b.Path() || strings.TrimRight(saved.field("baseUrl"), "/") != s.Base ||
		saved.text("name") != name || saved.number("priority") != priority || string(saved["enable"]) != "true" {
		return ErrSync
	}
	var written []int
	if json.Unmarshal(saved["tags"], &written) != nil {
		return ErrSync
	}
	slices.Sort(written)
	if !slices.Equal(written, tags) {
		return ErrSync
	}
	return nil
}

// Persist intent before entering Prowlarr. A lost response is reconciled by the
// random route on the next attempt, never by a mutable name or recycled ID.
func (c *Client) Sync(ctx context.Context) error {
	s := c.store.Get()
	if len(s.Bindings) == 0 {
		return nil
	}
	var entries []resource
	if c.api(ctx, s, "GET", "indexer", nil, &entries) != nil || entries == nil {
		return ErrSync
	}
	owned := map[string]resource{}
	seen := map[int]bool{}
	for _, r := range entries {
		id := r.number("id")
		if id <= 0 || seen[id] || r.text("implementation") == "" {
			return ErrSync
		}
		seen[id] = true
		if path := r.field("apiPath"); r.text("implementation") == "Newznab" && meshPath.MatchString(path) {
			if owned[path] != nil {
				for _, b := range s.Bindings {
					if b.Path() == path {
						return ErrSync
					}
				}
			}
			owned[path] = r
		}
	}
	s.Bindings = slices.Clone(s.Bindings)
	var pending bool
	for i, b := range s.Bindings {
		if s.Wanted(b) {
			continue
		}
		r := owned[b.Path()]
		b.Pending = r != nil && c.api(ctx, s, "DELETE", fmt.Sprintf("indexer/%d", r.number("id")), nil, nil) != nil
		if !b.Pending {
			b.ActiveBase = ""
		}
		s.Bindings[i] = b
		pending = pending || b.Pending
	}
	for i, b := range s.Bindings {
		if s.Wanted(b) {
			b.Pending = c.upsert(ctx, s, b, owned[b.Path()]) != nil
			if !b.Pending {
				b.ActiveBase = s.Base
			}
			s.Bindings[i] = b
			pending = pending || b.Pending
		}
	}
	s.Bindings = slices.DeleteFunc(s.Bindings, func(b config.Binding) bool {
		return !b.Pending && !slices.ContainsFunc(s.Peers, func(p config.Peer) bool { return p.Key == b.Peer && slices.Contains(p.Selected, b.Source) })
	})
	if err := c.store.Save(s); err != nil {
		return err
	}
	if pending {
		return ErrSync
	}
	return nil
}
