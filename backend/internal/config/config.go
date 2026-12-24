package config

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
)

type Settings struct {
	Endpoint string `json:"endpoint"`
	URL      string `json:"url"`
	Base     string `json:"base"`
	Priority int    `json:"priority"`
	Peers    []Peer `json:"peers"`
}
type Peer struct {
	Name     string              `json:"name"`
	Key      string              `json:"key"`
	Endpoint string              `json:"endpoint"`
	Enabled  bool                `json:"enabled"`
	From     string              `json:"from"`
	To       string              `json:"to"`
	Shared   []string            `json:"shared"`
	Selected []string            `json:"selected"`
	Options  map[string]Override `json:"options"`
}
type Override struct {
	Name     string `json:"name,omitempty"`
	Priority int    `json:"priority,omitempty"`
	Tags     string `json:"tags,omitempty"`
}
type Source struct {
	ID   string `json:"id" xml:"id,attr"`
	Name string `json:"name" xml:"name,attr"`
}
type Local struct {
	Source
	Number int
	Pin    string
}
type Binding struct {
	Peer, Source, Route string
	ActiveBase          string
	Pending             bool
}

func (b Binding) Path() string { return "/indexmesh/" + b.Route + "/api" }

const Basic = "basic"
const defaultTheme = "dark"

type Pairing interface {
	Generate() []byte
	PublicKey([]byte) string
	ValidKey(string) bool
	ValidEndpoint(string) bool
}

type State struct {
	Settings
	Version      int                 `json:"version"`
	Theme        string              `json:"theme"`
	Seed         []byte              `json:"seed"`
	Password     string              `json:"passwordHash"`
	Setup        bool                `json:"setup"`
	ProwlarrKey  string              `json:"prowlarrKey"`
	IndexMeshKey string              `json:"indexMeshKey"`
	Local        []Local             `json:"local"`
	Catalog      map[string][]Source `json:"catalog"`
	Bindings     []Binding           `json:"bindings"`
	Revision     string              `json:"-"`
	grants       map[Grant]lease
	pairing      Pairing
}

func fresh(pairing Pairing) State {
	return State{Version: 2, Theme: defaultTheme, pairing: pairing, Seed: pairing.Generate(), Setup: true, IndexMeshKey: rand.Text(), Settings: Settings{Priority: 25, Peers: []Peer{}}, Local: []Local{}, Catalog: map[string][]Source{}, Bindings: []Binding{}}
}
func (s State) PublicKey() string {
	return s.pairing.PublicKey(s.Seed)
}
func (s State) Peer(key string) (Peer, bool) {
	for _, p := range s.Peers {
		if p.Key == key && p.Enabled {
			return p, true
		}
	}
	return Peer{}, false
}
func (s State) Feeds(p Peer) []Source {
	switch p.From {
	case "Basic":
		return []Source{{Basic, "Combined feed"}}
	case "Extended":
		return s.Catalog[p.Key]
	}
	return nil
}
func (s State) Wanted(b Binding) bool {
	p, ok := s.Peer(b.Peer)
	return ok && slices.Contains(p.Selected, b.Source)
}
func (s *State) Bind() {
	s.Bindings = slices.Clone(s.Bindings)
	for i := range s.Bindings {
		s.Bindings[i].Pending = true
	}
	for _, p := range s.Peers {
		for _, id := range p.Selected {
			if !slices.ContainsFunc(s.Bindings, func(b Binding) bool { return b.Peer == p.Key && b.Source == id }) {
				s.Bindings = append(s.Bindings, Binding{Peer: p.Key, Source: id, Route: rand.Text(), Pending: true})
			}
		}
	}
}

// A lease is never resurrected after revocation, even if the same source is re-granted.
type Grant struct {
	Peer, Mode, Source string
	Receive            bool
}
type lease struct {
	context.Context
	cancel context.CancelFunc
}

func (s State) Access(g Grant) context.Context { return s.grants[g].Context }
func (s *State) renew(old State) {
	s.grants = map[Grant]lease{}
	add := func(g Grant) {
		l, ok := old.grants[g]
		if !ok {
			l.Context, l.cancel = context.WithCancel(context.Background())
		}
		s.grants[g] = l
	}
	for _, p := range s.Peers {
		if !p.Enabled {
			continue
		}
		for _, id := range p.Shared {
			add(Grant{p.Key, p.To, id, false})
		}
		for _, id := range p.Selected {
			add(Grant{p.Key, p.From, id, true})
		}
	}
	for g, l := range old.grants {
		if s.Access(g) == nil {
			l.cancel()
		}
	}
}
func ValidID(id string) bool {
	u, err := uuid.Parse(id)
	return err == nil && strings.EqualFold(u.String(), id) && u != uuid.Nil
}
func validURL(raw string, origin bool) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || strings.ContainsAny(raw, "?#\\ \t\n") || strings.HasSuffix(u.Host, ":") || u.RawPath != "" {
		return false
	}
	if u.Port() != "" {
		n, err := strconv.ParseUint(u.Port(), 10, 16)
		if err != nil || n == 0 {
			return false
		}
	}
	return (!origin || u.Path == "") && (u.Scheme == "http" || u.Scheme == "https")
}
func validMode(m string) bool { return m == "Basic" || m == "Extended" || m == "Off" }

var tag = regexp.MustCompile(`^[a-zA-Z0-9-]+$`)

func (s State) Validate() error {
	if s.Version != 2 || s.PublicKey() == "" || len(s.IndexMeshKey) < 26 || s.IndexMeshKey == s.ProwlarrKey || s.Peers == nil || s.Catalog == nil || s.Local == nil || s.Bindings == nil || s.Setup != (s.Password == "") {
		return errors.New("incomplete v2 configuration")
	}
	if !s.Setup {
		if _, err := bcrypt.Cost([]byte(s.Password)); err != nil {
			return errors.New("invalid password hash")
		}
	}
	if s.Theme != "dark" && s.Theme != "light" {
		return errors.New("choose a light or dark theme")
	}
	if s.Priority < 1 || s.Priority > 50 {
		return errors.New("provide a priority between 1 and 50")
	}
	if s.Endpoint != "" && !s.pairing.ValidEndpoint(s.Endpoint) {
		return errors.New("invalid public endpoint")
	}
	if s.URL != "" || s.Base != "" || s.ProwlarrKey != "" {
		if !validURL(s.URL, false) || !validURL(s.Base, true) || s.ProwlarrKey == "" || strings.ContainsAny(s.ProwlarrKey, " \r\n\t") {
			return errors.New("provide a Prowlarr URL, API key and HTTP(S) callback origin without a path")
		}
	} else if len(s.Local)+len(s.Bindings) > 0 {
		return errors.New("configure Prowlarr first")
	}
	ids := map[string]bool{}
	numbers := map[int]bool{}
	for _, l := range s.Local {
		if !ValidID(l.ID) || ids[l.ID] || l.Number <= 0 || numbers[l.Number] || len(l.Pin) != 64 || l.Name == "" {
			return errors.New("invalid local indexer")
		}
		ids[l.ID] = true
		numbers[l.Number] = true
	}
	keys := map[string]bool{s.PublicKey(): true}
	for i, p := range s.Peers {
		if keys[p.Key] || !s.pairing.ValidKey(p.Key) || strings.TrimSpace(p.Name) == "" || !validMode(p.To) || !validMode(p.From) || p.Selected == nil || p.Shared == nil || p.Options == nil {
			return fmt.Errorf("peer %d: check name, unique public key and modes", i+1)
		}
		keys[p.Key] = true
		if p.Endpoint != "" && !s.pairing.ValidEndpoint(p.Endpoint) || p.Enabled && p.Endpoint == "" && s.Endpoint == "" {
			return errors.New("one peer must have a valid public endpoint")
		}
		for i, id := range p.Shared {
			if !ids[id] || p.To == "Off" || slices.Contains(p.Shared[:i], id) {
				return errors.New("invalid sharing grant; refresh Prowlarr")
			}
		}
		feeds := map[string]bool{}
		for _, f := range s.Feeds(p) {
			if (p.From == "Extended" && !ValidID(f.ID)) || feeds[f.ID] || strings.TrimSpace(f.Name) == "" {
				return errors.New("invalid indexer catalog")
			}
			feeds[f.ID] = true
		}
		for i, id := range p.Selected {
			if !feeds[id] || slices.Contains(p.Selected[:i], id) {
				return errors.New("invalid selection; refresh peer")
			}
		}
		for id, o := range p.Options {
			if !feeds[id] || o.Priority < 0 || o.Priority > 50 {
				return errors.New("invalid import or priority")
			}
			if o.Tags != "" {
				for _, t := range strings.Split(o.Tags, ",") {
					if !tag.MatchString(strings.TrimSpace(t)) {
						return errors.New("tags must use letters, digits or -")
					}
				}
			}
		}
	}
	routes := map[string]bool{}
	pairs := map[[2]string]bool{}
	for _, b := range s.Bindings {
		pair := [2]string{b.Peer, b.Source}
		if !s.pairing.ValidKey(b.Peer) || b.Source != Basic && !ValidID(b.Source) || len(b.Route) != 26 || routes[b.Route] || pairs[pair] || b.ActiveBase != "" && !validURL(b.ActiveBase, true) {
			return errors.New("invalid managed route")
		}
		routes[b.Route] = true
		pairs[pair] = true
	}
	for _, p := range s.Peers {
		for _, id := range p.Selected {
			if !pairs[[2]string{p.Key, id}] {
				return errors.New("missing managed route")
			}
		}
	}
	return nil
}
