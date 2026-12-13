package newznab

import (
	"bufio"
	"bytes"
	"errors"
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
	reader := bufio.NewReader(resp.Body)
	start, err := reader.Peek(512)
	if len(start) == 0 || (err != nil && !errors.Is(err, io.EOF)) ||
		bytes.Contains(start, []byte("<error")) || bytes.Contains(start, []byte("<html")) {
		resp.Body.Close()
		return nil, Upstream
	}
	return stream{reader, resp.Body}, nil
}
