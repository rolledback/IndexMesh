package newznab

import (
	"encoding/xml"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode"

	"indexmesh/internal/config"
)

const (
	MaxLimit   = 100
	maxIDBytes = 2048
)

type Failure struct {
	Status      int    `xml:"-"`
	Code        int    `xml:"code,attr"`
	Description string `xml:"description,attr"`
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
)

func (f *Failure) Write(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.WriteHeader(f.Status)
	xml.NewEncoder(w).EncodeElement(f, xml.StartElement{Name: xml.Name{Local: "error"}})
}

type Query struct {
	Type, ID, Indexer string
	Offset, Limit     int
	Params            url.Values
}

func number(v string) (int, bool) {
	n, err := strconv.ParseUint(v, 10, strconv.IntSize-1)
	return int(n), err == nil
}

func Parse(values url.Values) (Query, *Failure) {
	q := Query{Type: values.Get("t"), Limit: MaxLimit, Params: values, Indexer: strings.ToLower(values.Get("indexer"))}
	if len(values["t"]) > 1 || values.Has("indexer") && (!config.ValidID(q.Indexer) || len(values["indexer"]) != 1) {
		return q, Invalid
	}
	switch q.Type {
	case "":
		return q, Missing
	case "caps", "search", "tvsearch", "movie", "get", "indexers":
	default:
		return q, Unsupported
	}
	for name, vs := range values {
		if len(vs) != 1 {
			return q, Invalid
		}
		value := vs[0]
		switch name {
		case "t":
			continue
		case "indexer":
			if q.Type == "indexers" {
				return q, Invalid
			}
			continue
		case "id":
			if len(value) > maxIDBytes {
				return q, Invalid
			}
			if q.Type != "get" {
				return q, Invalid
			}
			q.ID = value
			continue
		}
		if q.Type == "caps" || q.Type == "get" || q.Type == "indexers" || !supported(q.Type, name) {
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
			if !numeric || n > math.MaxInt-MaxLimit-1 {
				return q, Invalid
			}
			q.Offset = n
			continue
		case "q":
			valid = true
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
			valid = numeric && n <= math.MaxInt32
		case "minsize", "maxsize":
			_, err := strconv.ParseUint(value, 10, 63)
			valid = err == nil
		case "season":
			if strings.HasPrefix(value, "S") || strings.HasPrefix(value, "s") {
				n, numeric = number(value[1:])
				if numeric {
					values.Set(name, strconv.Itoa(n))
				}
			}
			valid = numeric && n <= math.MaxInt32
		case "ep":
			// Prowlarr takes an episode string, including Sonarr's daily MM/DD.
			valid = strings.TrimSpace(value) != "" && !strings.ContainsFunc(value, unicode.IsControl)
		case "tvdbid", "tvmazeid", "rid", "imdbid", "tmdbid", "traktid", "year":
			if name == "imdbid" {
				_, numeric = number(strings.TrimPrefix(value, "tt"))
			}
			valid = numeric
		}
		if !valid {
			return q, Invalid
		}
	}
	if q.Type == "get" && q.ID == "" {
		return q, Missing
	}
	return q, nil
}
