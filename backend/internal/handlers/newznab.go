package handlers

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/url"

	"indexmesh/internal/config"
	"indexmesh/internal/mesh"
	"indexmesh/internal/newznab"
)

type API struct {
	Store *config.Store
	Mesh  *mesh.Service
}

// Prowlarr follows an enclosure verbatim. Sign just this reference instead of exposing the API key.
func proof(key, id string) string {
	mac := hmac.New(sha256.New, []byte(key))
	io.WriteString(mac, "download:"+id)
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (a API) Local() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+newznab.LocalPath, a.handle(false))
	mux.HandleFunc("GET /indexmesh/download/{id}/{proof}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		want := proof(a.Store.Get().IndexMeshKey, id)
		if !hmac.Equal([]byte(want), []byte(r.PathValue("proof"))) {
			newznab.Credentials.Write(w)
			return
		}
		a.download(w, r, mesh.Origin{}, id)
	})
	return mux
}

func (a API) Peer() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+newznab.PeerPath, a.handle(true))
	return mux
}

func (a API) handle(peer bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		s := a.Store.Get()
		values, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil {
			newznab.Invalid.Write(w)
			return
		}
		var origin mesh.Origin
		if peer {
			var fail *newznab.Failure
			origin, fail = mesh.Incoming(s, r.RemoteAddr, r.Header.Values("Via"))
			if fail != nil {
				fail.Write(w)
				return
			}
		} else if values.Get("t") != "caps" {
			key := values.Get("apikey")
			if key == "" {
				key = r.Header.Get("X-Api-Key")
			}
			if !hmac.Equal([]byte(key), []byte(s.IndexMeshKey)) {
				newznab.Credentials.Write(w)
				return
			}
		}
		q, fail := newznab.Parse(values)
		if fail != nil {
			fail.Write(w)
			return
		}
		switch q.Type {
		case "caps":
			newznab.Capabilities(w)
		case "get":
			a.download(w, r, origin, q.ID)
		default:
			items, total, fail := a.Mesh.Search(r.Context(), origin, q)
			if fail != nil {
				fail.Write(w)
				return
			}
			for i := range items {
				id := items[i].Link
				if peer {
					items[i].Link = fmt.Sprintf("http://%s:%d/api?t=get&id=%s", s.TunnelAddress, s.AppPort, id)
				} else {
					items[i].Link = "http://" + r.Host + "/indexmesh/download/" + id + "/" + proof(s.IndexMeshKey, id)
				}
			}
			newznab.WriteFeed(w, items, q.Offset, total)
		}
	}
}

func (a API) download(w http.ResponseWriter, r *http.Request, origin mesh.Origin, id string) {
	w.Header().Set("Cache-Control", "no-store")
	body, fail := a.Mesh.Download(r.Context(), origin, id)
	if fail != nil {
		fail.Write(w)
		return
	}
	defer body.Close()
	w.Header().Set("Content-Type", "application/x-nzb")
	w.Header().Set("Content-Disposition", `attachment; filename="release.nzb"`)
	if _, err := io.Copy(w, body); err != nil {
		panic(http.ErrAbortHandler)
	}
}
