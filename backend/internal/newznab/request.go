package newznab

import (
	"cmp"
	"encoding/xml"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

const (
	LocalPath  = "/indexmesh/api"
	PeerPath   = "/api"
	MaxLimit   = 100
	maxIDBytes = 2048
)

type Failure struct {
	Status      int    `xml:"-"`
	Code        int    `xml:"code,attr"`
	Description string `xml:"description,attr"`
	detail      string
}

var (
	Credentials = &Failure{Status: 401, Code: 100, Description: "Incorrect user credentials"}
	Denied      = &Failure{Status: 403, Code: 102, Description: "Insufficient privileges"}
	Missing     = &Failure{Status: 400, Code: 200, Description: "Missing parameter"}
	Invalid     = &Failure{Status: 400, Code: 201, Description: "Incorrect parameter"}
	Unsupported = &Failure{Status: 400, Code: 202, Description: "No such function"}
	NotFound    = &Failure{Status: 404, Code: 300, Description: "No such item or reference expired"}
	Upstream    = &Failure{Status: 502, Code: 900, Description: "Upstream request failed"}
	Unavailable = &Failure{Status: 503, Code: 900, Description: "No available peers"}
	Loop        = &Failure{Status: 508, Code: 900, Description: "Forwarding loop"}
)

// Keep diagnostics local to the operator. Never pass raw URLs, payloads or transport errors.
func (f Failure) WithDetail(detail string) *Failure {
	f.detail = detail
	return &f
}

func (f *Failure) Diagnostic() string {
	return cmp.Or(f.detail, f.Description)
}

func (f *Failure) Write(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.WriteHeader(f.Status)
	xml.NewEncoder(w).EncodeElement(f, xml.StartElement{Name: xml.Name{Local: "error"}})
}

type Query struct {
	Type, ID      string
	Offset, Limit int
	Params        url.Values
}

func number(v string) (int, bool) {
	n, err := strconv.ParseUint(v, 10, 31)
	return int(n), err == nil
}

func SearchParams(operation string) url.Values {
	return url.Values{"t": {operation}, "offset": {"0"}, "limit": {strconv.Itoa(MaxLimit)}}
}

func (q Query) PageParams(offset int) url.Values {
	params := maps.Clone(q.Params)
	params.Set("offset", strconv.Itoa(offset))
	return params
}

func Parse(values url.Values) (Query, *Failure) {
	q := Query{Type: values.Get("t"), Limit: MaxLimit}
	switch q.Type {
	case "":
		return q, Missing
	case "caps", "search", "tvsearch", "movie", "get":
	default:
		return q, Unsupported
	}
	q.Params = SearchParams(q.Type)
	for name, vs := range values {
		if len(vs) != 1 {
			return q, Invalid
		}
		value := vs[0]
		switch name {
		case "t", "apikey":
			continue
		case "o":
			if value != "xml" {
				return q, Invalid
			}
			continue
		case "id":
			if len(value) > maxIDBytes {
				return q, Invalid.WithDetail(fmt.Sprintf("download ID exceeds %d bytes", maxIDBytes))
			}
			if q.Type != "get" || strings.ContainsAny(value, "/:?&") {
				return q, Invalid
			}
			q.ID = value
			continue
		}
		if q.Type == "caps" || q.Type == "get" {
			return q, Invalid
		}
		n, numeric := number(value)
		valid := false
		switch name {
		case "limit":
			if !numeric || n < 1 || n > MaxLimit {
				return q, Invalid
			}
			q.Limit = n
			continue
		case "offset":
			if !numeric {
				return q, Invalid
			}
			q.Offset = n
			continue
		case "q":
			valid = len(value) <= 1024
		case "extended":
			valid = value == "0" || value == "1"
		case "cat":
			for _, part := range strings.Split(value, ",") {
				if _, ok := number(part); !ok {
					return q, Invalid
				}
			}
			valid = true
		case "minage", "maxage":
			valid = numeric
		case "minsize", "maxsize":
			_, err := strconv.ParseUint(value, 10, 63)
			valid = err == nil
		case "season", "ep", "tvdbid", "tvmazeid", "rid":
			valid = q.Type == "tvsearch" && numeric
		case "imdbid", "tmdbid", "traktid", "year":
			if name == "imdbid" {
				_, numeric = number(strings.TrimPrefix(value, "tt"))
			}
			valid = (q.Type == "movie" || q.Type == "tvsearch") && numeric
		}
		if !valid {
			return q, Invalid
		}
		q.Params.Set(name, value)
	}
	if q.Type == "get" && q.ID == "" {
		return q, Missing
	}
	return q, nil
}

func Capabilities(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	io.WriteString(w, xml.Header)
	fmt.Fprintf(w, `<caps>
<server version="1.0" title="IndexMesh"/>
<limits max="%[1]d" default="%[1]d"/>
<registration available="no" open="no"/>
<searching>
  <search available="yes" supportedParams="q,cat,minage,maxage,minsize,maxsize"/>
  <tv-search available="yes" supportedParams="q,cat,minage,maxage,minsize,maxsize,tvdbid,tvmazeid,rid,imdbid,tmdbid,traktid,year,season,ep"/>
  <movie-search available="yes" supportedParams="q,cat,minage,maxage,minsize,maxsize,imdbid,tmdbid,traktid,year"/>
</searching>
<categories>
  <category id="1000" name="Console"/>
  <category id="2000" name="Movies">
    <subcat id="2010" name="Foreign"/><subcat id="2020" name="Other"/>
    <subcat id="2030" name="SD"/><subcat id="2040" name="HD"/><subcat id="2045" name="UHD"/>
    <subcat id="2050" name="BluRay"/><subcat id="2060" name="3D"/><subcat id="2070" name="DVD"/>
  </category>
  <category id="3000" name="Audio"/>
  <category id="4000" name="PC"/>
  <category id="5000" name="TV">
    <subcat id="5010" name="WEB-DL"/><subcat id="5020" name="Foreign"/>
    <subcat id="5030" name="SD"/><subcat id="5040" name="HD"/><subcat id="5045" name="UHD"/>
    <subcat id="5050" name="Other"/><subcat id="5060" name="Sport"/>
    <subcat id="5070" name="Anime"/><subcat id="5080" name="Documentary"/>
  </category>
  <category id="6000" name="XXX"/>
  <category id="7000" name="Books"/>
  <category id="8000" name="Other"/>
</categories>
</caps>`, MaxLimit)
}
