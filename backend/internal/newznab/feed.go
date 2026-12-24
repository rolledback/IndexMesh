package newznab

import (
	"bytes"
	"crypto/sha256"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/mail"
	"slices"
	"strconv"
	"strings"
	"time"
)

type Attribute struct {
	Name  string `xml:"name,attr"`
	Value string `xml:"value,attr"`
}

type Release struct {
	Title, Link, Enclosure string
	Published              time.Time
	Size                   int64
	Categories             []string
	Attributes             []Attribute
}

func (r Release) Identity() [sha256.Size]byte {
	return sha256.Sum256([]byte(r.Title + "\x00" + strconv.FormatInt(r.Size, 10)))
}

type Page struct {
	Items    []Release
	RawCount int
	Total    *int
}

type enclosure struct {
	URL    string `xml:"url,attr"`
	Type   string `xml:"type,attr"`
	Length string `xml:"length,attr"`
}

type item struct {
	Title      string    `xml:"title"`
	PubDate    string    `xml:"pubDate"`
	Size       string    `xml:"size"`
	Link       string    `xml:"link"`
	Enclosure  enclosure `xml:"enclosure"`
	Categories []string  `xml:"category"`
}

type metadata struct {
	Offset int `xml:"offset,attr"`
	Total  int `xml:"total,attr"`
}

type incoming struct {
	XMLName  xml.Name `xml:"rss"`
	Channels []struct {
		Responses []struct {
			Offset *int `xml:"offset,attr"`
			Total  *int `xml:"total,attr"`
		} `xml:"response"`
		Items []struct {
			Title      string      `xml:"title"`
			PubDate    string      `xml:"pubDate"`
			Size       string      `xml:"size"`
			Categories []string    `xml:"category"`
			Links      []string    `xml:"link"`
			Enclosures []enclosure `xml:"enclosure"`
			Attributes []Attribute `xml:"attr"`
		} `xml:"item"`
	} `xml:"channel"`
}

// Rebuild metadata rather than relaying GUIDs, comments, descriptions or arbitrary URL attributes.
func (i item) release(attrs []Attribute) (Release, bool) {
	r := Release{Title: strings.TrimSpace(i.Title), Link: i.Link, Enclosure: i.Enclosure.URL}
	if r.Title == "" || r.Link == "" || r.Enclosure == "" || strings.Contains(r.Title, "://") || strings.Contains(strings.ToLower(r.Title), "apikey=") {
		return r, false
	}
	var err error
	r.Published, err = mail.ParseDate(i.PubDate)
	if err != nil {
		r.Published, err = time.Parse("Mon, 02 Jan 2006 15:04:05 -07:00", i.PubDate)
		if err != nil {
			return r, false
		}
	}
	addCategory := func(value string) {
		if _, ok := number(value); ok && !slices.Contains(r.Categories, value) {
			r.Categories = append(r.Categories, value)
		}
	}
	for _, category := range i.Categories {
		addCategory(category)
	}
	for _, a := range attrs {
		a.Name = strings.ToLower(a.Name)
		switch a.Name {
		case "category":
			addCategory(a.Value)
		case "size":
			if i.Size == "" {
				i.Size = a.Value
			}
		case "imdb", "imdbid", "tmdbid", "traktid", "tvdbid", "tvmazeid", "rageid", "year", "season", "episode", "files", "grabs", "password":
			if _, ok := number(a.Value); ok {
				r.Attributes = append(r.Attributes, a)
			}
		}
	}
	if i.Size == "" {
		i.Size = i.Enclosure.Length
	}
	r.Size, err = strconv.ParseInt(i.Size, 10, 64)
	return r, err == nil && r.Size >= 0
}

// encoding/xml otherwise matches extension elements (including atom:link)
// by their local name even when decoding into an unqualified field.
type tokens struct {
	d       *xml.Decoder
	catalog bool
	depth   int
}

func (t *tokens) Token() (xml.Token, error) {
	for {
		token, err := t.d.Token()
		el, ok := token.(xml.StartElement)
		if !ok {
			if _, end := token.(xml.EndElement); end {
				t.depth--
			}
			if text, ok := token.(xml.CharData); ok && (t.catalog || t.depth == 0) && len(bytes.TrimSpace(text)) != 0 {
				return nil, errors.New("unexpected XML text")
			}
			return token, err
		}
		if t.catalog && (el.Name.Space != "" || t.depth > 1 || t.depth == 1 && el.Name.Local != "indexer") {
			return nil, errors.New("invalid catalog element")
		}
		if el.Name.Space != "" && el.Name.Space != "http://www.newznab.com/DTD/2010/feeds/attributes/" {
			if t.depth == 0 {
				return nil, errors.New("invalid document namespace")
			}
			if err := t.d.Skip(); err != nil {
				return nil, err
			}
			continue
		}
		if el.Name.Local == "error" {
			return nil, errors.New("Newznab error")
		}
		seen := map[string]bool{}
		attrs := el.Attr[:0]
		for _, a := range el.Attr {
			if a.Name.Space != "" {
				continue
			}
			if seen[a.Name.Local] {
				return nil, errors.New("duplicate XML attribute")
			}
			seen[a.Name.Local] = true
			attrs = append(attrs, a)
		}
		el.Attr = attrs
		t.depth++
		return el, nil
	}
}
func ReadXML(body io.Reader, max int64, dest any) bool {
	limited := &io.LimitedReader{R: body, N: max + 1}
	_, catalog := dest.(*Catalog)
	raw := xml.NewDecoder(limited)
	d := xml.NewTokenDecoder(&tokens{d: raw, catalog: catalog})
	if d.Decode(dest) != nil {
		return false
	}
	for {
		token, err := raw.Token()
		if err != nil {
			return err == io.EOF && limited.N > 0
		}
		switch v := token.(type) {
		case xml.Comment, xml.ProcInst:
		case xml.CharData:
			if len(bytes.TrimSpace(v)) != 0 {
				return false
			}
		default:
			return false
		}
	}
}

func ReadFeed(body io.Reader, offset int) (Page, *Failure) {
	var feed incoming
	if !ReadXML(body, 8<<20, &feed) || len(feed.Channels) != 1 || len(feed.Channels[0].Items) > MaxLimit {
		return Page{}, Upstream
	}
	ch := feed.Channels[0]
	page := Page{RawCount: len(ch.Items)}
	if len(ch.Responses) > 0 {
		meta := ch.Responses[0]
		if len(ch.Responses) != 1 || meta.Offset == nil || meta.Total == nil || *meta.Offset != offset || *meta.Total < 0 {
			return Page{}, Upstream
		}
		page.Total = meta.Total
	}
	for _, raw := range ch.Items {
		if len(raw.Links) != 1 || len(raw.Enclosures) != 1 {
			return Page{}, Upstream
		}
		entry := item{Title: raw.Title, PubDate: raw.PubDate, Size: raw.Size, Categories: raw.Categories, Link: raw.Links[0], Enclosure: raw.Enclosures[0]}
		release, ok := entry.release(raw.Attributes)
		if !ok {
			return Page{}, Upstream
		}
		page.Items = append(page.Items, release)
	}
	return page, nil
}

type outgoingItem struct {
	item
	GUID struct {
		PermaLink bool   `xml:"isPermaLink,attr"`
		Text      string `xml:",chardata"`
	} `xml:"guid"`
	Attributes []Attribute `xml:"newznab:attr"`
}

func WriteFeed(w http.ResponseWriter, releases []Release, offset, total int) {
	var feed struct {
		XMLName xml.Name `xml:"rss"`
		Version string   `xml:"version,attr"`
		NS      string   `xml:"xmlns:newznab,attr"`
		Channel struct {
			Title    string         `xml:"title"`
			Response metadata       `xml:"newznab:response"`
			Items    []outgoingItem `xml:"item"`
		} `xml:"channel"`
	}
	feed.Version, feed.NS = "2.0", "http://www.newznab.com/DTD/2010/feeds/attributes/"
	feed.Channel.Title = "IndexMesh"
	feed.Channel.Response = metadata{offset, total}
	for _, r := range releases {
		size := strconv.FormatInt(r.Size, 10)
		out := outgoingItem{item: item{
			Title: r.Title, PubDate: r.Published.UTC().Format(time.RFC1123Z), Link: r.Link,
			Size: size, Enclosure: enclosure{r.Link, "application/x-nzb", size}, Categories: r.Categories,
		}}
		out.GUID.Text = fmt.Sprintf("%x", r.Identity())
		out.Attributes = append(r.Attributes, Attribute{"size", size})
		for _, category := range r.Categories {
			out.Attributes = append(out.Attributes, Attribute{"category", category})
		}
		feed.Channel.Items = append(feed.Channel.Items, out)
	}
	w.Header().Set("Content-Type", "application/rss+xml; charset=utf-8")
	io.WriteString(w, xml.Header)
	xml.NewEncoder(w).Encode(feed)
}
