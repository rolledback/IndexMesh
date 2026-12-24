package transport

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"sync"
	"sync/atomic"
	"time"

	yamux "github.com/libp2p/go-yamux/v5"
)

type body struct {
	io.Reader
	close    func(bool)
	complete atomic.Bool
}

func (b *body) Read(p []byte) (int, error) {
	n, err := b.Reader.Read(p)
	if err == io.EOF {
		b.complete.Store(true)
	}
	return n, err
}
func (b *body) Close() error { b.close(b.complete.Load()); return nil }

func (n *Network) Exchange(ctx context.Context, key string, params url.Values) (*http.Response, error) {
	c, s, err := n.lookup(key)
	if err != nil {
		return nil, err
	}
	select {
	case c.outgoing <- struct{}{}:
	default:
		return nil, offline
	}
	stream, err := s.OpenStream(ctx)
	if err != nil {
		<-c.outgoing
		return nil, offline
	}
	var once sync.Once
	release := func(complete bool) {
		once.Do(func() {
			defer func() { <-c.outgoing }()
			if complete {
				stream.Close()
				return
			}
			stream.SetDeadline(time.Now())
			stream.Reset()
		})
	}
	stop := context.AfterFunc(ctx, func() { release(false) })
	if deadline, ok := ctx.Deadline(); ok {
		stream.SetDeadline(deadline)
	}
	req := &http.Request{Method: "GET", Host: "peer.invalid", URL: &url.URL{Path: "/api", RawQuery: params.Encode()}}
	if err := req.Write(stream); err != nil {
		stop()
		release(false)
		return nil, err
	}
	limit := &io.LimitedReader{R: stream, N: 32 << 10}
	resp, err := http.ReadResponse(bufio.NewReader(limit), req)
	if err != nil || resp.Proto != "HTTP/1.1" || resp.ContentLength < 0 && len(resp.TransferEncoding) == 0 {
		stop()
		release(false)
		return nil, offline
	}
	limit.N = 1 << 62
	resp.Body = &body{Reader: resp.Body, close: func(complete bool) { stop(); release(complete) }}
	return resp, nil
}

// Each stream is exactly one exchange. Never drain an untrusted request body,
// accept a pipelined request, or let a partial response look complete.
type response struct {
	stream *yamux.Stream
	header http.Header
	chunks io.WriteCloser
	head   bool
}

func (w *response) Header() http.Header                { return w.header }
func (w *response) SetWriteDeadline(d time.Time) error { return w.stream.SetWriteDeadline(d) }
func (w *response) WriteHeader(code int) {
	if w.chunks != nil {
		return
	}
	w.header.Set("Transfer-Encoding", "chunked")
	w.header.Set("Connection", "close")
	fmt.Fprintf(w.stream, "HTTP/1.1 %d %s\r\n", code, http.StatusText(code))
	w.header.Write(w.stream)
	io.WriteString(w.stream, "\r\n")
	w.chunks = httputil.NewChunkedWriter(w.stream)
}
func (w *response) Write(p []byte) (int, error) {
	if w.chunks == nil {
		w.WriteHeader(200)
	}
	if w.head {
		return len(p), nil
	}
	return w.chunks.Write(p)
}
func (n *Network) serve(parent context.Context, key string, stream *yamux.Stream) {
	defer stream.Close()
	defer func() {
		if err := recover(); err != nil {
			stream.Reset()
			if err != http.ErrAbortHandler {
				panic(err)
			}
		}
	}()
	stream.SetDeadline(time.Now().Add(10 * time.Second))
	reader := bufio.NewReader(io.LimitReader(stream, 32<<10))
	req, err := http.ReadRequest(reader)
	if err != nil {
		stream.Reset()
		return
	}
	w := &response{stream: stream, header: make(http.Header), head: req.Method == "HEAD"}
	ctx, cancel := context.WithTimeout(parent, 5*time.Minute)
	defer cancel()
	stream.SetDeadline(time.Now().Add(5 * time.Minute))
	if req.Host != "peer.invalid" || req.Proto != "HTTP/1.1" {
		w.WriteHeader(400)
	} else {
		if req.Body == http.NoBody {
			go func() {
				// An orderly FIN can be a request half-close. Only a reset cancels it.
				if _, err := reader.ReadByte(); err != io.EOF {
					cancel()
				}
			}()
		}
		n.Handle(key, w, req.WithContext(ctx))
	}
	if w.chunks == nil {
		w.WriteHeader(500)
	}
	if !w.head {
		w.chunks.Close()
		io.WriteString(stream, "\r\n")
	}
}
