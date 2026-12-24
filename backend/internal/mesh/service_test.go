package mesh

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"indexmesh/internal/transport"
)

func TestPeerDownloadOrigin(t *testing.T) {
	m := Service{peers: catalogTransport{}}
	const id = "34ce204d-5a47-479a-b1e7-871c7cc1ae36"
	const basic = "https://peer.invalid/api?t=get&id=opaque%2F%26%3F"
	const extended = basic + "&indexer=" + id
	for _, bad := range []string{basic, extended + "#", extended + "&id=other", extended + "&extra=x", extended + "&indexer=" + id, extended + "&foo=%xx", strings.Replace(extended, "get", "caps", 1), strings.Replace(extended, "/api", "/%61pi", 1), strings.Replace(extended, "/api", "/x/../api", 1), strings.Replace(extended, "peer.invalid", "peer.invalid:444", 1), strings.Replace(extended, "peer.invalid", "u@peer.invalid", 1), strings.Replace(extended, "https", "http", 1), strings.Replace(extended, id, "34ce204d-5a47-479a-b1e7-871c7cc1ae37", 1)} {
		if m.token(bad, id) != "" {
			t.Errorf("accepted invalid destination %q", bad)
		}
	}
	if m.token(basic, "") != "opaque/&?" || m.token(extended, id) != "opaque/&?" || m.token(extended, "") != "" {
		t.Error("token not bound to original selector")
	}
}

type catalogTransport struct {
	transport.Profile
	doc string
}

func (c catalogTransport) Exchange(_ context.Context, _ string, _ url.Values) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(c.doc))}, nil
}
func TestInvalidCatalogIsNotEmpty(t *testing.T) {
	for _, doc := range []string{"<indexers>", "<indexers><error/></indexers>", "<error/>", "<indexers/><indexers/>", "<indexers><unknown/></indexers>"} {
		m := Service{peers: catalogTransport{doc: doc}, timeout: time.Second}
		if _, err := m.Catalog(t.Context(), "known"); err == nil {
			t.Errorf("accepted %s", doc)
		}
	}
}
