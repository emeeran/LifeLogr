package app

// The Python API's wire format, reproduced byte for byte: how FastAPI
// writes JSON, how pydantic parses integers and reports validation errors,
// and how SQLAlchemy reads and pydantic writes SQLite DATETIME text.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// writeJSON writes v as FastAPI's JSONResponse does: json.dumps with
// ensure_ascii=False and separators=(",", ":"). Compact, no trailing
// newline, and <, >, &, U+2028 and U+2029 written as themselves.
func writeJSON(w http.ResponseWriter, status int, v any) {
	b, err := pyMarshal(v)
	if err != nil {
		slog.Error("encode response", "err", err)
		status, b = http.StatusInternalServerError, []byte(`{"detail":"Internal server error"}`)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write(b)
}

// pyMarshal encodes v as Python's json.dumps(ensure_ascii=False) does.
func pyMarshal(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return pyFix(bytes.TrimSuffix(buf.Bytes(), []byte("\n"))), nil
}

// pyFix turns the one escape Go's encoder adds that Python's does not
// (\u2028, \u2029) back into the characters. Everything else Go writes
// with SetEscapeHTML(false) — \" \\ \n \r \t \b \f and \u00XX for other
// control characters — is what Python writes too.
func pyFix(b []byte) []byte {
	if !bytes.Contains(b, []byte(`\u202`)) {
		return b
	}
	out := make([]byte, 0, len(b))
	for i := 0; i < len(b); i++ {
		if b[i] != '\\' || i+1 >= len(b) {
			out = append(out, b[i])
			continue
		}
		if b[i+1] == 'u' && i+6 <= len(b) {
			switch string(b[i+2 : i+6]) {
			case "2028":
				out = append(out, "\u2028"...)
				i += 5
				continue
			case "2029":
				out = append(out, "\u2029"...)
				i += 5
				continue
			}
		}
		out = append(out, b[i], b[i+1])
		i++
	}
	return out
}

// pyError is one entry of a FastAPI 422 body.
type pyError struct {
	Type  string `json:"type"`
	Loc   []any  `json:"loc"`
	Msg   string `json:"msg"`
	Input any    `json:"input"`
	Ctx   any    `json:"ctx,omitempty"`
}

// intParsing is pydantic's error for a string that is not an integer.
func intParsing(where, name, input string) pyError {
	return pyError{Type: "int_parsing", Loc: []any{where, name},
		Msg: "Input should be a valid integer, unable to parse string as an integer", Input: input}
}

// unprocessable writes FastAPI's 422 for errs.
func unprocessable(w http.ResponseWriter, errs []pyError) {
	writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"detail": errs})
}

// errIntOverflow marks an integer pydantic accepts but SQLite cannot bind:
// Python answers it with a 500, and so does Go.
var errIntOverflow = errors.New("integer does not fit in 64 bits")

var pyIntRe = regexp.MustCompile(`^[+-]?[0-9]+(?:_[0-9]+)*(?:\.0+)?$`)

// pyInt parses an int path or query parameter as pydantic does: surrounding
// Unicode whitespace ignored, an optional sign, single underscores between
// digits, and a fraction of zeros only ("5.0"). ok is false for anything
// else; err is errIntOverflow for a valid integer beyond int64.
func pyInt(s string) (n int64, ok bool, err error) {
	s = strings.TrimFunc(s, unicode.IsSpace)
	if !pyIntRe.MatchString(s) {
		return 0, false, nil
	}
	if i := strings.IndexByte(s, '.'); i >= 0 {
		s = s[:i]
	}
	var v big.Int
	if _, good := v.SetString(strings.ReplaceAll(strings.TrimPrefix(s, "+"), "_", ""), 10); !good {
		return 0, false, nil
	}
	if !v.IsInt64() {
		return 0, true, errIntOverflow
	}
	return v.Int64(), true, nil
}

// lastQuery is a query parameter as FastAPI reads it: the last value of a
// repeated key, and whether the key is there at all ("?x=" is there, as "").
func lastQuery(r *http.Request, name string) (string, bool) {
	vs, ok := r.URL.Query()[name]
	if !ok || len(vs) == 0 {
		return "", false
	}
	return vs[len(vs)-1], true
}

// pyDatetimeRe is the part of Python 3.11's datetime.fromisoformat that
// SQLite DATETIME text takes in practice: CURRENT_TIMESTAMP's
// "YYYY-MM-DD HH:MM:SS", SQLAlchemy's ".ffffff", a T separator, a date
// alone, and a Z or ±HH:MM offset.
var pyDatetimeRe = regexp.MustCompile(
	`^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2})(?::(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?(Z|[+-]\d{2}:\d{2}(?::\d{2})?)?)?$`)

// pyDatetime turns a DATETIME column's text into what the Python API
// sends: SQLAlchemy parses it with datetime.fromisoformat and pydantic
// writes it back as ISO 8601 ("2026-01-02T03:04:05", ".ffffff" only when
// there are microseconds, "Z" for UTC, else the offset).
func pyDatetime(s string) (string, error) {
	m := pyDatetimeRe.FindStringSubmatch(s)
	if m == nil {
		return "", fmt.Errorf("unsupported DATETIME text %q", s)
	}
	num := func(i int) int { n, _ := strconv.Atoi(m[i]); return n }
	year, month, day := num(1), num(2), num(3)
	hour, minute, sec := num(4), num(5), num(6)
	t := time.Date(year, time.Month(month), day, hour, minute, sec, 0, time.UTC)
	if t.Year() != year || int(t.Month()) != month || t.Day() != day || hour > 23 || minute > 59 || sec > 59 {
		return "", fmt.Errorf("invalid DATETIME text %q", s)
	}
	out := fmt.Sprintf("%04d-%02d-%02dT%02d:%02d:%02d", year, month, day, hour, minute, sec)
	if frac := m[7]; frac != "" {
		frac = (frac + "000000")[:6]
		if frac != "000000" {
			out += "." + frac
		}
	}
	switch tz := m[8]; {
	case tz == "":
	case tz == "Z" || strings.Trim(tz[1:], "0:") == "":
		out += "Z"
	default:
		out += tz
	}
	return out, nil
}

// maxNativeBody is the largest request body a ported route reads itself;
// a larger one goes to the Python backend, which has no limit.
const maxNativeBody = 4 << 20

// errNeedPython marks a request body whose 422 Go cannot reproduce byte
// for byte (malformed JSON, a float or a lone surrogate it would have to
// echo, invalid UTF-8): the handler forwards it to the Python backend.
var errNeedPython = errors.New("request needs the Python backend")

// body is a request body as FastAPI hands it to pydantic.
type body struct {
	raw    []byte
	value  any  // nil, string, bool, pyNumber, pyFloat, []any or *pyObject
	absent bool // no body at all: pydantic's "missing"
}

// readBody reads and decodes a JSON request body the way FastAPI does:
// parsed as JSON when Content-Type is application/json (or +json), else —
// a missing Content-Type included (FastAPI's strict_content_type) — passed
// on as the raw text. errNeedPython (with the bytes
// read so far in raw) when Go cannot answer it exactly.
func readBody(r *http.Request) (body, error) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxNativeBody+1))
	b := body{raw: raw}
	if err != nil {
		return b, err
	}
	if len(raw) > maxNativeBody {
		return b, errNeedPython
	}
	if len(raw) == 0 {
		b.absent = true
		return b, nil
	}
	if !utf8.Valid(raw) {
		return b, errNeedPython
	}
	if !isJSONType(r.Header.Get("Content-Type")) {
		b.value = string(raw)
		return b, nil
	}
	if hasSurrogateEscape(raw) {
		return b, errNeedPython
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	v, err := decodeValue(dec)
	if err != nil {
		return b, errNeedPython
	}
	if _, err := dec.Token(); err != io.EOF {
		return b, errNeedPython
	}
	b.value = v
	return b, nil
}

// isJSONType mirrors FastAPI's check, built on email.message: a missing
// header is not JSON (strict_content_type); a malformed one is text/plain.
func isJSONType(ct string) bool {
	if ct == "" {
		return false
	}
	ct, _, _ = strings.Cut(ct, ";")
	ct = strings.ToLower(strings.TrimSpace(ct))
	if strings.Count(ct, "/") != 1 {
		return false
	}
	main, sub, _ := strings.Cut(ct, "/")
	return main == "application" && (sub == "json" || strings.HasSuffix(sub, "+json"))
}

// hasSurrogateEscape reports a \uD800-\uDFFF escape: Python keeps a lone
// surrogate where Go substitutes U+FFFD, so such bodies go to Python.
func hasSurrogateEscape(raw []byte) bool {
	low := bytes.ToLower(raw)
	for _, p := range []string{`\ud8`, `\ud9`, `\uda`, `\udb`, `\udc`, `\udd`, `\ude`, `\udf`} {
		if bytes.Contains(low, []byte(p)) {
			return true
		}
	}
	return false
}

// pyNumber is a JSON integer, written back as Python's int() prints it.
type pyNumber string

func (n pyNumber) MarshalJSON() ([]byte, error) {
	if n == "-0" {
		return []byte("0"), nil
	}
	return []byte(n), nil
}

// pyFloat is a JSON number with a fraction or exponent. Python echoes it
// through float repr, which Go does not reproduce: encoding one fails, and
// the request goes to Python.
type pyFloat string

func (pyFloat) MarshalJSON() ([]byte, error) { return nil, errNeedPython }

// pyObject is a JSON object as a Python dict: keys in first-seen order, a
// repeated key keeping its first position and its last value.
type pyObject struct {
	keys []string
	vals map[string]any
}

func (o *pyObject) get(k string) (any, bool) { v, ok := o.vals[k]; return v, ok }

func (o *pyObject) MarshalJSON() ([]byte, error) {
	var buf bytes.Buffer
	buf.WriteByte('{')
	for i, k := range o.keys {
		if i > 0 {
			buf.WriteByte(',')
		}
		kb, err := pyMarshal(k)
		if err != nil {
			return nil, err
		}
		vb, err := pyMarshal(o.vals[k])
		if err != nil {
			return nil, err
		}
		buf.Write(kb)
		buf.WriteByte(':')
		buf.Write(vb)
	}
	buf.WriteByte('}')
	return buf.Bytes(), nil
}

func decodeValue(dec *json.Decoder) (any, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	switch t := tok.(type) {
	case json.Delim:
		switch t {
		case '{':
			o := &pyObject{vals: map[string]any{}}
			for dec.More() {
				kt, err := dec.Token()
				if err != nil {
					return nil, err
				}
				k, _ := kt.(string)
				v, err := decodeValue(dec)
				if err != nil {
					return nil, err
				}
				if _, seen := o.vals[k]; !seen {
					o.keys = append(o.keys, k)
				}
				o.vals[k] = v
			}
			_, err := dec.Token()
			return o, err
		case '[':
			list := []any{}
			for dec.More() {
				v, err := decodeValue(dec)
				if err != nil {
					return nil, err
				}
				list = append(list, v)
			}
			_, err := dec.Token()
			return list, err
		}
		return nil, fmt.Errorf("unexpected %v", t)
	case json.Number:
		if strings.ContainsAny(string(t), ".eE") {
			return pyFloat(t), nil
		}
		return pyNumber(t), nil
	default:
		return t, nil // string, bool or nil
	}
}

// forward hands a request Go read part of to the Python backend, body
// intact. Without one it answers what Python would for the common case.
func (r *routes) forward(w http.ResponseWriter, req *http.Request, b body) {
	if r.python == nil {
		if len(b.raw) > maxNativeBody {
			detail(w, http.StatusRequestEntityTooLarge, "Request body too large")
			return
		}
		unprocessable(w, []pyError{{Type: "json_invalid", Loc: []any{"body", 0},
			Msg: "JSON decode error", Input: map[string]any{}, Ctx: map[string]string{"error": "Invalid JSON"}}})
		return
	}
	req.Body = io.NopCloser(io.MultiReader(bytes.NewReader(b.raw), req.Body))
	r.python.ServeHTTP(w, req)
}

// reject writes a 422, or forwards the request to Python when Go cannot
// echo the offending input exactly.
func (r *routes) reject(w http.ResponseWriter, req *http.Request, b body, errs []pyError) {
	out, err := pyMarshal(map[string]any{"detail": errs})
	if err != nil {
		r.forward(w, req, b)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusUnprocessableEntity)
	w.Write(out)
}
