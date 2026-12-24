package handlers

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"
	"indexmesh/internal/config"
	"indexmesh/internal/mesh"
	"indexmesh/internal/prowlarr"
)

type Network interface {
	Configure(string, map[string]string)
	Latency() map[string]int64
	Ping(string) (int64, error)
	Wait(context.Context, string) error
}
type Admin struct {
	Store                  *config.Store
	Mesh                   *mesh.Service
	Prowlarr               *prowlarr.Client
	Network                Network
	StaticDir, AllowedHost string
	writes                 sync.Mutex
	sessions               map[string]time.Time
	cookieName             string
}

func (a *Admin) configure() {
	targets := map[string]string{}
	state := a.Store.Get()
	for _, p := range state.Peers {
		if p.Enabled {
			targets[p.Key] = p.Endpoint
		}
	}
	a.Network.Configure(state.Endpoint, targets)
}
func (a *Admin) Handler() http.Handler {
	a.sessions = map[string]time.Time{}
	id := sha256.Sum256([]byte(a.Store.Get().PublicKey()))
	a.cookieName = "indexmesh-" + hex.EncodeToString(id[:8])
	a.configure()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "ok\n") })
	for path, file := range map[string]string{"/{$}": "index.html", "/admin.js": "dist/admin.js", "/icon.svg": "icon.svg", "/styles.css": "styles.css"} {
		mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, filepath.Join(a.StaticDir, file)) })
	}
	for _, route := range []string{"GET /admin/session", "POST /admin/setup", "POST /admin/login", "POST /admin/logout", "POST /admin/password", "POST /admin/theme", "GET /admin/settings", "POST /admin/settings", "POST /admin/refresh", "POST /admin/catalog", "POST /admin/ping", "POST /admin/test"} {
		mux.HandleFunc(route, a.admin)
	}
	protected := http.NewCrossOriginProtection().Handler(mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := (&url.URL{Host: r.Host}).Hostname()
		if !(a.AllowedHost != "" && strings.EqualFold(a.AllowedHost, host)) && !strings.EqualFold(host, "localhost") && !net.ParseIP(host).IsLoopback() {
			http.Error(w, "use localhost or the configured administration host", 403)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method == "POST" && strings.Split(r.Header.Get("Content-Type"), ";")[0] != "application/json" {
			http.Error(w, "expected application/json", 415)
			return
		}
		protected.ServeHTTP(w, r)
	})
}
func send(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, status int, message string) {
	send(w, status, map[string]string{"error": message})
}
func decode(w http.ResponseWriter, r *http.Request, dest any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20))
	d.DisallowUnknownFields()
	if d.Decode(dest) != nil || d.Decode(new(any)) != io.EOF {
		fail(w, 400, "invalid settings request")
		return false
	}
	return true
}
func (a *Admin) admin(w http.ResponseWriter, r *http.Request) {
	// Serialize operator actions only. Prowlarr validation callbacks and peer
	// exchanges always read immutable store snapshots, never this lock.
	a.writes.Lock()
	defer a.writes.Unlock()
	s := a.Store.Get()
	cookie, _ := r.Cookie(a.cookieName)
	auth := cookie != nil && time.Now().Before(a.sessions[cookie.Value])
	action := strings.TrimPrefix(r.URL.Path, "/admin/")
	if action == "session" {
		send(w, 200, map[string]any{"setup": s.Setup, "authenticated": auth, "theme": s.Theme})
		return
	}
	if !auth && action != "setup" && action != "login" {
		fail(w, 401, "sign in required")
		return
	}
	var err error
	switch action {
	case "setup", "login", "password", "logout":
		a.password(w, r, s, action)
		return
	case "theme":
		var in struct{ Theme, Revision string }
		if !decode(w, r, &in) {
			return
		}
		s.Revision = in.Revision
		s.Theme = in.Theme
		err = a.Store.Save(s)
	case "settings", "test":
		if r.Method == "POST" {
			var in struct {
				config.Settings
				Revision string `json:"revision"`
				APIKey   string `json:"apiKey"`
			}
			if !decode(w, r, &in) {
				return
			}
			if in.Revision != s.Revision {
				err = config.ErrConflict
				break
			}
			old := s
			s.Settings = in.Settings
			s.URL = strings.TrimRight(strings.TrimSpace(s.URL), "/")
			s.Base = strings.TrimRight(strings.TrimSpace(s.Base), "/")
			if s.URL != old.URL {
				if in.APIKey == "" {
					fail(w, 400, "supply a new API key when changing Prowlarr")
					return
				}
				if len(s.Bindings) > 0 && action != "test" {
					fail(w, 400, "remove imports before switching Prowlarr servers")
					return
				}
				s.Local = []config.Local{}
				for i := range s.Peers {
					s.Peers[i].Shared = []string{}
				}
			}
			if in.APIKey != "" {
				s.ProwlarrKey = in.APIKey
			}
			s.Catalog = maps.Clone(old.Catalog)
			for key := range s.Catalog {
				if !slices.ContainsFunc(s.Peers, func(p config.Peer) bool { return p.Key == key && p.From == "Extended" }) {
					delete(s.Catalog, key)
				}
			}
			s.Bind()
			if err = s.Validate(); err != nil {
				break
			}
			if action == "test" || s.URL != old.URL || in.APIKey != "" {
				if err = a.Prowlarr.Discover(r.Context(), &s); err != nil {
					break
				}
				if action == "test" {
					send(w, 200, struct{}{})
					return
				}
			}
			if err = a.Store.Save(s); err == nil {
				a.configure()
				err = a.provision(r.Context(), old, s)
			}
		}
	case "refresh":
		if err = a.Prowlarr.Refresh(r.Context()); err == nil {
			err = a.Prowlarr.Sync(r.Context())
		}
	case "catalog", "ping":
		var in struct {
			Key string `json:"key"`
		}
		if !decode(w, r, &in) {
			return
		}
		p, ok := s.Peer(in.Key)
		if !ok {
			fail(w, 400, "select an enabled peer")
			return
		}
		if action == "ping" {
			if _, err = a.Network.Ping(p.Key); err != nil {
				fail(w, 502, err.Error())
				return
			}
		} else {
			if p.From != "Extended" {
				fail(w, 400, "enable Extended receive mode")
				return
			}
			sources, e := a.Mesh.Catalog(r.Context(), in.Key)
			if e != nil {
				fail(w, 502, e.Error())
				return
			}
			s.Catalog = maps.Clone(s.Catalog)
			s.Catalog[p.Key] = sources
			s.Peers = slices.Clone(s.Peers)
			for i, item := range s.Peers {
				if item.Key == p.Key {
					missing := func(id string) bool {
						return !slices.ContainsFunc(sources, func(f config.Source) bool { return f.ID == id })
					}
					item.Selected = slices.DeleteFunc(slices.Clone(p.Selected), missing)
					item.Options = maps.Clone(p.Options)
					maps.DeleteFunc(item.Options, func(k string, _ config.Override) bool { return missing(k) })
					s.Peers[i] = item
				}
			}
			s.Bind()
			if err = a.Store.Save(s); err == nil {
				err = a.Prowlarr.Sync(r.Context())
			}
		}
	}
	if err != nil {
		code := 400
		switch {
		case errors.Is(err, config.ErrSave):
			code = 500
		case errors.Is(err, config.ErrConflict):
			code = 409
		case errors.Is(err, prowlarr.ErrCredentials), errors.Is(err, prowlarr.ErrDiscovery), errors.Is(err, prowlarr.ErrSync):
			code = 502
		}
		if errors.Is(err, prowlarr.ErrSync) {
			send(w, code, map[string]any{"saved": true, "error": err.Error()})
			return
		}
		fail(w, code, err.Error())
		return
	}
	s = a.Store.Get()
	local := []config.Source{}
	for _, l := range s.Local {
		local = append(local, l.Source)
	}
	pending := map[string][]string{}
	for _, b := range s.Bindings {
		if b.Pending {
			pending[b.Peer] = append(pending[b.Peer], b.Source)
		}
	}
	send(w, 200, struct {
		config.Settings
		Theme     string                     `json:"theme"`
		PublicKey string                     `json:"publicKey"`
		Revision  string                     `json:"revision"`
		Local     []config.Source            `json:"local"`
		Catalog   map[string][]config.Source `json:"catalog"`
		Latency   map[string]int64           `json:"latency"`
		Pending   map[string][]string        `json:"pending"`
	}{s.Settings, s.Theme, s.PublicKey(), s.Revision, local, s.Catalog, a.Network.Latency(), pending})
}
func (a *Admin) provision(ctx context.Context, old, s config.State) error {
	// Re-enabled imports need a fresh connection before Prowlarr can test them.
	setup, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	for _, p := range s.Peers {
		prev, online := old.Peer(p.Key)
		if p.Enabled && len(p.Selected) > 0 && (!online || prev.Endpoint != p.Endpoint) {
			if a.Network.Wait(setup, p.Key) != nil {
				return prowlarr.ErrSync
			}
		}
	}
	return a.Prowlarr.Sync(ctx)
}
func (a *Admin) password(w http.ResponseWriter, r *http.Request, s config.State, action string) {
	cookie := &http.Cookie{Name: a.cookieName, Path: "/admin", HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https", MaxAge: 12 * 3600}
	if action == "logout" {
		current, _ := r.Cookie(cookie.Name)
		delete(a.sessions, current.Value)
		cookie.MaxAge = -1
	} else {
		var in struct{ Password, Confirm, Current string }
		if !decode(w, r, &in) {
			return
		}
		if (action == "setup") != s.Setup {
			fail(w, 409, "password setup state changed")
			return
		}
		if !s.Setup {
			test := in.Password
			if action == "password" {
				test = in.Current
			}
			if len(test) > 72 || bcrypt.CompareHashAndPassword([]byte(s.Password), []byte(test)) != nil {
				fail(w, 401, "incorrect password")
				return
			}
		}
		if action != "login" {
			if in.Password == "" || in.Password != in.Confirm || len(in.Password) > 72 {
				fail(w, 400, "passwords must match and contain 1-72 bytes")
				return
			}
			hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
			if err != nil {
				fail(w, 500, "cannot hash password")
				return
			}
			s.Password = string(hash)
			s.Setup = false
			if err := a.Store.Save(s); err != nil {
				fail(w, 500, err.Error())
				return
			}
			clear(a.sessions)
		}
		maps.DeleteFunc(a.sessions, func(_ string, t time.Time) bool { return time.Now().After(t) })
		if len(a.sessions) >= 64 {
			fail(w, 429, "too many active sessions")
			return
		}
		cookie.Value = rand.Text()
		a.sessions[cookie.Value] = time.Now().Add(12 * time.Hour)
	}
	http.SetCookie(w, cookie)
	send(w, 200, struct{}{})
}
