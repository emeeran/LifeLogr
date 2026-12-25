package app

import (
	"database/sql"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

// newDB is a LifeSuvadi database with the Python backend's schema.
func newDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := OpenDB(filepath.Join(t.TempDir(), "lifelogr.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	schema, err := os.ReadFile("testdata/schema.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(string(schema)); err != nil {
		t.Fatal(err)
	}
	return db
}

func exec(t *testing.T, db *sql.DB, q string) {
	t.Helper()
	if _, err := db.Exec(q); err != nil {
		t.Fatal(err)
	}
}

// serve runs the app; o.Dist defaults to a one-page UI.
func serve(t *testing.T, o Options) *httptest.Server {
	t.Helper()
	if o.Dist == nil {
		o.Dist = fstest.MapFS{"index.html": {Data: []byte("<html>ui</html>")}}
	}
	srv := httptest.NewServer(New(o))
	t.Cleanup(srv.Close)
	return srv
}

// get returns the status and raw body of a GET, with optional "Name: value" headers.
func get(t *testing.T, srv *httptest.Server, path string, headers ...string) (int, string) {
	t.Helper()
	return do(t, srv, http.MethodGet, path, "", headers...)
}

// do sends a request with an optional body and "Name: value" headers
// (Content-Type defaults to application/json when there is a body;
// "Content-Type: -" sends none) and
// returns the status and the raw body, byte for byte.
func do(t *testing.T, srv *httptest.Server, method, path, body string, headers ...string) (int, string) {
	t.Helper()
	var rd io.Reader
	if body != "" {
		rd = strings.NewReader(body)
	}
	req, err := http.NewRequest(method, srv.URL+path, rd)
	if err != nil {
		t.Fatal(err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for _, h := range headers {
		name, value, _ := strings.Cut(h, ": ")
		switch {
		case name == "Host":
			req.Host = value
		case value == "-":
			req.Header.Del(name)
		default:
			req.Header.Set(name, value)
		}
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, string(raw)
}

func want(t *testing.T, gotStatus int, gotBody string, status int, body string) {
	t.Helper()
	if gotStatus != status || gotBody != body {
		t.Errorf("got %d %s\nwant %d %s", gotStatus, gotBody, status, body)
	}
}

func TestTags(t *testing.T) {
	db := newDB(t)
	exec(t, db, `
		INSERT INTO tags (id, name, parent_id, is_tracker) VALUES
			(1, 'travel', NULL, 0), (2, 'europe', 1, 0), (3, 'Mood', NULL, 1), (4, 'asia', 1, 0);
		INSERT INTO entries (id, entry_date, body, is_deleted, is_encrypted) VALUES
			(10, '2026-01-01', 'a', 0, 0), (11, '2026-01-02', 'b', 0, 0), (12, '2026-01-03', 'trashed', 1, 0);
		INSERT INTO entry_tags (entry_id, tag_id) VALUES (10, 1), (11, 1), (12, 1), (10, 2);
		INSERT INTO notes (id, title, body, is_deleted, is_encrypted, is_pinned, sort_order) VALUES
			(20, 'n', '#travel', 0, 0, 0, 0), (21, 'gone', '#travel', 1, 0, 0, 0);
		INSERT INTO note_tags (note_id, tag_id) VALUES (20, 1), (21, 1);`)
	srv := serve(t, Options{DB: db})

	const (
		mood   = `{"id":3,"name":"Mood","parent_id":null,"children":[],"entry_count":0,"note_count":0,"is_tracker":true}`
		travel = `{"id":1,"name":"travel","parent_id":null,"children":[` +
			`{"id":4,"name":"asia","is_tracker":false,"tracking_value":null},` +
			`{"id":2,"name":"europe","is_tracker":false,"tracking_value":null}],` +
			`"entry_count":2,"note_count":1,"is_tracker":false}`
		asia   = `{"id":4,"name":"asia","parent_id":1,"children":[],"entry_count":0,"note_count":0,"is_tracker":false}`
		europe = `{"id":2,"name":"europe","parent_id":1,"children":[],"entry_count":1,"note_count":0,"is_tracker":false}`
	)
	for _, tc := range []struct{ path, body string }{
		// Roots, in SQLite's byte order: "Mood" before "travel".
		{"/api/v1/tags", "[" + mood + "," + travel + "]"},
		{"/api/v1/tags/tree", "[" + mood + "," + travel + "]"},
		{"/api/v1/tags?parent_id=1", "[" + asia + "," + europe + "]"},
		{"/api/v1/tags?parent_id=99", "[]"},
		// Every tag, case-insensitively by name.
		{"/api/v1/tags?flat=true", "[" + asia + "," + europe + "," + mood + "," + travel + "]"},
	} {
		status, body := get(t, srv, tc.path)
		if status != 200 || body != tc.body {
			t.Errorf("GET %s: got %d %s\nwant 200 %s", tc.path, status, body, tc.body)
		}
	}

	status, body := get(t, srv, "/api/v1/tags?parent_id=abc")
	want(t, status, body, 422, `{"detail":[{"type":"int_parsing","loc":["query","parent_id"],"msg":"Input should be a valid integer, unable to parse string as an integer","input":"abc"}]}`)
	// pydantic's integers: whitespace, "+", underscores and a zero fraction.
	for _, q := range []string{"%201", "%2B1", "1.0", "0_1"} {
		status, body = get(t, srv, "/api/v1/tags?parent_id="+q)
		want(t, status, body, 200, "["+asia+","+europe+"]")
	}
	// Present but empty is a value, the last of a repeated key wins, and
	// every bad parameter is reported, in signature order.
	status, body = get(t, srv, "/api/v1/tags?parent_id=")
	want(t, status, body, 422, `{"detail":[{"type":"int_parsing","loc":["query","parent_id"],"msg":"Input should be a valid integer, unable to parse string as an integer","input":""}]}`)
	status, body = get(t, srv, "/api/v1/tags?parent_id=x&parent_id=1")
	want(t, status, body, 200, "["+asia+","+europe+"]")
	status, body = get(t, srv, "/api/v1/tags?flat=maybe&parent_id=1.5")
	want(t, status, body, 422, `{"detail":[`+
		`{"type":"int_parsing","loc":["query","parent_id"],"msg":"Input should be a valid integer, unable to parse string as an integer","input":"1.5"},`+
		`{"type":"bool_parsing","loc":["query","flat"],"msg":"Input should be a valid boolean, unable to interpret input","input":"maybe"}]}`)
	// Beyond int64: SQLite cannot bind it, and Python answers 500 as well.
	status, body = get(t, srv, "/api/v1/tags?parent_id=9223372036854775808")
	want(t, status, body, 500, `{"detail":"Internal server error"}`)

	// Python's JSON: <, >, & and U+2028 unescaped, no trailing newline.
	exec(t, db, "UPDATE tags SET name = 'R&D <x>' || char(8232) WHERE id = 3")
	status, body = get(t, srv, "/api/v1/tags?parent_id=3")
	want(t, status, body, 200, `[]`)
	status, body = get(t, srv, "/api/v1/tags/tree")
	want(t, status, body, 200, "[{\"id\":3,\"name\":\"R&D <x>\u2028\",\"parent_id\":null,\"children\":[],\"entry_count\":0,\"note_count\":0,\"is_tracker\":true},"+travel+"]")
}

func TestGuards(t *testing.T) {
	srv := serve(t, Options{DB: newDB(t), Token: "s3cret"})

	status, body := get(t, srv, "/api/v1/tags", "Host: evil.example")
	want(t, status, body, 403, `{"detail":"Untrusted Host header"}`)
	// A name that only resolves to the loopback is still refused.
	status, body = get(t, srv, "/", "Host: 127.0.0.1.nip.io")
	want(t, status, body, 403, `{"detail":"Untrusted Host header"}`)

	status, body = get(t, srv, "/api/v1/tags")
	want(t, status, body, 401, `{"detail":"Invalid or missing token"}`)
	status, body = get(t, srv, "/api/v1/tags", "Authorization: Bearer wrong")
	want(t, status, body, 401, `{"detail":"Invalid or missing token"}`)
	status, body = get(t, srv, "/api/v1/tags", "Authorization: bearer s3cret", "Host: app.localhost:8000")
	want(t, status, body, 200, `[]`)

	// The UI itself needs no token.
	status, body = get(t, srv, "/journal")
	want(t, status, body, 200, `<html>ui</html>`)
}

func TestLegacy(t *testing.T) {
	// The Python backend: echoes what it was asked and the Host it saw.
	python := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"python":"`+r.Method+" "+r.URL.RequestURI()+`","host":"`+r.Host+`"}`)
	}))
	defer python.Close()
	target, err := url.Parse(python.URL)
	if err != nil {
		t.Fatal(err)
	}
	srv := serve(t, Options{DB: newDB(t), Legacy: target})
	// The backend must see the browser's Host, not its own address.
	host := strings.TrimPrefix(srv.URL, "http://")

	// Not ported: forwarded with path and query intact.
	status, body := get(t, srv, "/api/v1/entries?limit=5")
	want(t, status, body, 200, `{"python":"GET /api/v1/entries?limit=5","host":"`+host+`"}`)
	status, body = get(t, srv, "/static/logo.png")
	want(t, status, body, 200, `{"python":"GET /static/logo.png","host":"`+host+`"}`)
	// Ported: answered here.
	status, body = get(t, srv, "/api/v1/tags")
	want(t, status, body, 200, `[]`)
	// A Go GET pattern also matches HEAD; FastAPI 405s it, so it is Python's.
	req, _ := http.NewRequest(http.MethodHead, srv.URL+"/api/v1/tags", nil)
	if res, err := http.DefaultClient.Do(req); err != nil || res.ContentLength != int64(len(`{"python":"HEAD /api/v1/tags","host":"`+host+`"}`)) {
		t.Errorf("HEAD /api/v1/tags not forwarded: %v %v", err, res.Header)
	}
	// A ported path with another method is still Python's.
	req, _ = http.NewRequest(http.MethodPost, srv.URL+"/api/v1/tags", strings.NewReader(`{"name":"x"}`))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(res.Body)
	res.Body.Close()
	want(t, res.StatusCode, strings.TrimSpace(string(raw)), 200, `{"python":"POST /api/v1/tags","host":"`+host+`"}`)
	// The UI is never forwarded.
	status, body = get(t, srv, "/notes")
	want(t, status, body, 200, `<html>ui</html>`)

	// Backend down: a clear 502, not a hang.
	python.Close()
	status, body = get(t, srv, "/api/v1/entries")
	want(t, status, body, 502, `{"detail":"LifeSuvadi backend is not reachable"}`)

	// Without a legacy backend an unported route is a plain 404.
	alone := serve(t, Options{DB: newDB(t)})
	status, _ = get(t, alone, "/api/v1/entries")
	if status != 404 {
		t.Errorf("unported route without legacy: got %d, want 404", status)
	}
}
