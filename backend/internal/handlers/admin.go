package handlers

import (
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"indexmesh/internal/config"
	"indexmesh/internal/mesh"
	"indexmesh/internal/prowlarr"
)

type Admin struct {
	Store       *config.Store
	Mesh        *mesh.Service
	Prowlarr    *prowlarr.Client
	Configure   config.Configure
	StaticDir   string
	NewznabPort string
	AllowedHost string
}

var scripts = "dist"

func (a Admin) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "ok\n")
	})
	for path, file := range map[string]string{
		"/{$}": "index.html", "/app.js": "app.js", "/styles.css": "styles.css",
		"/portal.js": scripts + "/portal.js", "/game.js": scripts + "/game.js", "/icon.svg": "icon.svg",
	} {
		mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
			http.ServeFile(w, r, filepath.Join(a.StaticDir, file))
		})
	}
	mux.HandleFunc("GET /admin/desktop", func(w http.ResponseWriter, r *http.Request) {
		jsonResponse(w, 200, map[string]bool{"opened": a.Store.Get().SettingsOpened})
	})
	mux.HandleFunc("POST /admin/desktop", a.setOpened(true))
	mux.HandleFunc("POST /admin/desktop/reset", a.setOpened(false))
	mux.HandleFunc("GET /admin/settings", a.settings)
	mux.HandleFunc("PUT /admin/peers", a.peers)
	mux.HandleFunc("POST /admin/peers/test", a.testPeer)
	mux.HandleFunc("PUT /admin/prowlarr", a.prowlarr)
	mux.HandleFunc("POST /admin/refresh", func(w http.ResponseWriter, r *http.Request) {
		if err := a.Prowlarr.Refresh(r.Context()); err != nil {
			adminError(w, err)
			return
		}
		a.settings(w, r)
	})
	mux.HandleFunc("POST /admin/key/reveal", func(w http.ResponseWriter, r *http.Request) {
		jsonResponse(w, 200, map[string]string{"key": a.Store.Get().IndexMeshKey})
	})
	mux.HandleFunc("POST /admin/key/rotate", func(w http.ResponseWriter, r *http.Request) {
		key, err := a.Store.Rotate()
		if err != nil {
			adminError(w, err)
			return
		}
		jsonResponse(w, 200, map[string]string{"key": key})
	})
	protected := http.NewCrossOriginProtection().Handler(mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := (&url.URL{Host: r.Host}).Hostname()
		allowed := a.AllowedHost != "" && strings.EqualFold(host, a.AllowedHost)
		if !allowed && !strings.EqualFold(host, "localhost") && !net.ParseIP(host).IsLoopback() {
			http.Error(w, "use localhost or the configured administration host", http.StatusForbidden)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if (r.Method == "PUT" || r.Method == "POST") && strings.Split(r.Header.Get("Content-Type"), ";")[0] != "application/json" {
			http.Error(w, "expected application/json", http.StatusUnsupportedMediaType)
			return
		}
		protected.ServeHTTP(w, r)
	})
}

func (a Admin) setOpened(opened bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := a.Store.SetSettingsOpened(opened); err != nil {
			adminError(w, err)
			return
		}
		jsonResponse(w, 200, map[string]bool{"opened": opened})
	}
}

func jsonResponse(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func adminError(w http.ResponseWriter, err error) {
	status := http.StatusBadRequest
	switch {
	case errors.Is(err, config.ErrSave):
		status = http.StatusInternalServerError
	case errors.Is(err, config.ErrConflict):
		status = http.StatusConflict
	case errors.Is(err, mesh.ErrPeerTimeout):
		status = http.StatusGatewayTimeout
	case errors.Is(err, mesh.ErrPeerDenied):
		status = http.StatusForbidden
	case errors.Is(err, prowlarr.ErrDiscovery), errors.Is(err, prowlarr.ErrCredentials),
		errors.Is(err, mesh.ErrPeerConnection), errors.Is(err, mesh.ErrPeerCapabilities), errors.Is(err, mesh.ErrPeerSearch):
		status = http.StatusBadGateway
	}
	jsonResponse(w, status, map[string]string{"error": err.Error()})
}

func decode(w http.ResponseWriter, r *http.Request, dest any) error {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	d.DisallowUnknownFields()
	if d.Decode(dest) != nil || d.Decode(new(any)) != io.EOF {
		return errors.New("invalid settings request")
	}
	return nil
}

func (a Admin) settings(w http.ResponseWriter, r *http.Request) {
	s := a.Store.Get()
	jsonResponse(w, 200, struct {
		config.Settings
		PublicKey      string           `json:"publicKey"`
		NewznabPort    string           `json:"newznabPort"`
		HasProwlarrKey bool             `json:"hasProwlarrKey"`
		Indexers       []config.Indexer `json:"indexers"`
		Revision       string           `json:"revision"`
	}{s.Settings, s.PublicKey, a.NewznabPort, s.ProwlarrKey != "", s.Indexers, s.Revision})
}

func (a Admin) peers(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Revision  string        `json:"revision"`
		Reachable *bool         `json:"reachable"`
		Peers     []config.Peer `json:"peers"`
	}
	if err := decode(w, r, &in); err != nil || in.Reachable == nil || in.Peers == nil {
		adminError(w, errors.New("provide reachability and the peer list"))
		return
	}
	if err := a.Store.SetPeers(in.Revision, *in.Reachable, in.Peers, a.Configure); err != nil {
		adminError(w, err)
		return
	}
	a.settings(w, r)
}

func (a Admin) testPeer(w http.ResponseWriter, r *http.Request) {
	var in struct {
		PublicKey string `json:"publicKey"`
		Search    bool   `json:"search"`
	}
	if err := decode(w, r, &in); err != nil {
		adminError(w, err)
		return
	}
	start := time.Now()
	count, err := a.Mesh.TestPeer(r.Context(), in.PublicKey, in.Search)
	if err != nil {
		adminError(w, err)
		return
	}
	result := map[string]int64{"latencyMs": time.Since(start).Milliseconds()}
	if in.Search {
		result["results"] = int64(count)
	}
	jsonResponse(w, http.StatusOK, result)
}

func (a Admin) prowlarr(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Revision string  `json:"revision"`
		URL      *string `json:"url"`
		Key      string  `json:"key"`
	}
	if err := decode(w, r, &in); err != nil || in.URL == nil {
		adminError(w, errors.New("provide the Prowlarr base URL and optional replacement key"))
		return
	}
	if err := a.Store.SetProwlarr(in.Revision, *in.URL, in.Key); err != nil {
		adminError(w, err)
		return
	}
	a.settings(w, r)
}
