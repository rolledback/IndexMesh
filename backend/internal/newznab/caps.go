package newznab

import (
	"encoding/xml"
	"io"
	"net/http"
	"slices"
	"strings"

	"indexmesh/internal/config"
)

type Catalog struct {
	XMLName xml.Name        `xml:"indexers"`
	Sources []config.Source `xml:"indexer"`
}
type search struct {
	Available string `xml:"available,attr"`
	Params    string `xml:"supportedParams,attr"`
}
type category struct {
	ID   int        `xml:"id,attr"`
	Name string     `xml:"name,attr"`
	Sub  []category `xml:"subcat"`
}
type Limits struct {
	Default int `xml:"default,attr"`
	Max     int `xml:"max,attr"`
}

// Copy only supported Newznab fields, never server links, contacts or private extensions.
type Caps struct {
	XMLName xml.Name `xml:"caps"`
	Server  struct {
		Version string `xml:"version,attr"`
		Title   string `xml:"title,attr"`
	} `xml:"server"`
	Limits     Limits     `xml:"limits"`
	Search     *search    `xml:"searching>search"`
	TV         *search    `xml:"searching>tv-search"`
	Movie      *search    `xml:"searching>movie-search"`
	Categories []category `xml:"categories>category"`
}

func ReadCaps(body io.Reader) (Caps, *Failure) {
	var c Caps
	if !ReadXML(body, 512<<10, &c) || c.Search == nil && c.TV == nil && c.Movie == nil {
		return Caps{}, Upstream
	}
	c.Server.Version = "1.0"
	c.Server.Title = "IndexMesh"
	l := &c.Limits
	if l.Max <= 0 || l.Max > 100 {
		l.Max = 100
	}
	if l.Default <= 0 || l.Default > l.Max {
		l.Default = l.Max
	}
	for op, s := range map[string]*search{"search": c.Search, "tvsearch": c.TV, "movie": c.Movie} {
		if s == nil {
			continue
		}
		if strings.ContainsAny(s.Params+s.Available, ":/?=&") {
			return Caps{}, Upstream
		}
		var params []string
		for _, name := range strings.Split(s.Params, ",") {
			name = strings.ToLower(strings.TrimSpace(name))
			if supported(op, name) && !slices.Contains(params, name) {
				params = append(params, name)
			}
		}
		s.Params = strings.Join(params, ",")
	}
	return c, nil
}
func supported(operation, name string) bool {
	switch name {
	case "q", "cat", "extended", "offset", "limit", "minage", "maxage", "minsize", "maxsize":
		return true
	case "imdbid", "tmdbid", "traktid", "year":
		return operation == "movie" || operation == "tvsearch"
	case "tvdbid", "tvmazeid", "rid", "season", "ep":
		return operation == "tvsearch"
	}
	return false
}
func mergeCategories(dst, src []category) []category {
	for _, item := range src {
		i := slices.IndexFunc(dst, func(c category) bool { return c.ID == item.ID })
		if i < 0 {
			dst = append(dst, item)
		} else {
			dst[i].Sub = mergeCategories(dst[i].Sub, item.Sub)
		}
	}
	return dst
}
func mergeSearch(dst, src *search) *search {
	if src == nil || !strings.EqualFold(src.Available, "yes") {
		return dst
	}
	if dst == nil {
		return &search{Available: "yes", Params: src.Params}
	}
	params := strings.Split(dst.Params, ",")
	if dst.Params == "" {
		params = nil
	}
	for _, v := range strings.Split(src.Params, ",") {
		if v != "" && !slices.Contains(params, v) {
			params = append(params, v)
		}
	}
	dst.Params = strings.Join(params, ",")
	return dst
}
func (c *Caps) Include(src Caps) {
	c.Server = src.Server
	if c.Limits.Max == 0 {
		c.Limits = src.Limits
	}
	c.Limits.Max = min(c.Limits.Max, src.Limits.Max)
	c.Limits.Default = min(c.Limits.Default, src.Limits.Default)
	c.Search = mergeSearch(c.Search, src.Search)
	c.TV = mergeSearch(c.TV, src.TV)
	c.Movie = mergeSearch(c.Movie, src.Movie)
	c.Categories = mergeCategories(c.Categories, src.Categories)
}
func WriteXML(w http.ResponseWriter, data any) {
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	if err := xml.NewEncoder(w).Encode(data); err != nil {
		panic(http.ErrAbortHandler)
	}
}
