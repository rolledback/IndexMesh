package newznab

import (
	"bytes"
	"crypto/sha256"
	"encoding/xml"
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
	Title, Link string
	Published   time.Time
	Size        int64
	Categories  []string
	Attributes  []Attribute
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
	XMLName xml.Name `xml:"rss"`
	Channel *struct {
		Title    string    `xml:"title"`
		Response *metadata `xml:"response"`
		Error    *struct{} `xml:"error"`
		Items    []struct {
			item
			Attributes []Attribute `xml:"attr"`
		} `xml:"item"`
	} `xml:"channel"`
	Error *struct{} `xml:"error"`
}

// Rebuild metadata rather than relaying GUIDs, comments, descriptions or arbitrary URL attributes.
func (i item) release(attrs []Attribute) (Release, bool) {
	r := Release{Title: strings.TrimSpace(i.Title), Link: strings.TrimSpace(i.Link)}
	if r.Link == "" {
		r.Link = i.Enclosure.URL
	}
	if r.Title == "" || r.Link == "" || strings.Contains(r.Title, "://") || strings.Contains(strings.ToLower(r.Title), "apikey=") {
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

func readXML(body io.Reader, max int64, dest any) bool {
	b, err := io.ReadAll(io.LimitReader(body, max+1))
	if err != nil || int64(len(b)) > max {
		return false
	}
	d := xml.NewDecoder(bytes.NewReader(b))
	return d.Decode(dest) == nil && len(bytes.TrimSpace(b[d.InputOffset():])) == 0
}

func ValidCapabilities(body io.Reader) bool {
	var caps struct {
		XMLName xml.Name `xml:"caps"`
		Server  struct {
			Version string `xml:"version,attr"`
		} `xml:"server"`
		Error *struct{} `xml:"error"`
	}
	return readXML(body, 64<<10, &caps) && caps.Error == nil && strings.TrimSpace(caps.Server.Version) != ""
}

func ReadFeed(body io.Reader, offset int) (Page, *Failure) {
	var feed incoming
	if !readXML(body, 8<<20, &feed) || feed.Channel == nil {
		return Page{}, Upstream.WithDetail("invalid, incomplete or oversized RSS feed")
	}
	if feed.Error != nil || feed.Channel.Error != nil {
		return Page{}, Upstream.WithDetail("Newznab error in RSS feed")
	}
	ch := feed.Channel
	page := Page{RawCount: len(ch.Items)}
	if meta := ch.Response; meta != nil {
		if meta.Offset != offset || meta.Total < 0 {
			return Page{}, Upstream.WithDetail("inconsistent search page metadata")
		}
		page.Total = &meta.Total
	}
	if page.RawCount == 0 && ch.Response == nil && ch.Title == "" {
		return Page{}, Upstream.WithDetail("incomplete empty search page")
	}
	for i, raw := range ch.Items[:min(page.RawCount, MaxLimit)] {
		release, ok := raw.release(raw.Attributes)
		if !ok {
			return Page{}, Upstream.WithDetail(fmt.Sprintf("result %d: invalid release metadata", i+1))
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
