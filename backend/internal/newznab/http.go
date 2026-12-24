package newznab

import (
	"bytes"
	"encoding/xml"
	"io"
	"mime"
	"net/http"
	"time"
)

func Client(transport *http.Transport, timeout time.Duration) *http.Client {
	transport.DisableCompression = true
	return &http.Client{
		Timeout: timeout, Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

type stream struct {
	io.Reader
	io.Closer
}

// Check for an error response before committing headers. Never decode or re-encode an NZB.
func Download(resp *http.Response) (io.ReadCloser, *Failure) {
	if resp.StatusCode != 200 {
		resp.Body.Close()
		return nil, Upstream
	}
	kind, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	switch kind {
	case "application/x-nzb", "application/nzb", "application/octet-stream", "application/xml", "text/xml":
	default:
		resp.Body.Close()
		return nil, Upstream
	}
	var prefix bytes.Buffer
	decoder := xml.NewDecoder(io.TeeReader(io.LimitReader(resp.Body, 64<<10), &prefix))
	for {
		t, err := decoder.Token()
		if err != nil {
			break
		}
		if root, ok := t.(xml.StartElement); ok {
			if root.Name.Local == "nzb" {
				return stream{io.MultiReader(&prefix, resp.Body), resp.Body}, nil
			}
			break
		}
	}
	resp.Body.Close()
	return nil, Upstream
}
