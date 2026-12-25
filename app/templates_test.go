package app

import (
	"database/sql"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"
)

// stamped puts into want, for each "<now>", the DATETIME text the write
// stored (CURRENT_TIMESTAMP, "YYYY-MM-DD HH:MM:SS") as the API sends it.
func stamped(t *testing.T, db *sql.DB, want string, id int, col string) string {
	t.Helper()
	got := row(t, db, `SELECT CAST(`+col+` AS TEXT) FROM templates WHERE id = ?`, id)
	if len(got) == 0 || !regexp.MustCompile(`^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$`).MatchString(got[0]) {
		t.Fatalf("%s of template %d = %q, want CURRENT_TIMESTAMP text", col, id, got)
	}
	return strings.ReplaceAll(want, "<now>", strings.Replace(got[0], " ", "T", 1))
}

func row(t *testing.T, db *sql.DB, q string, args ...any) []string {
	t.Helper()
	rows, err := db.Query(q, args...)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	cols, _ := rows.Columns()
	if !rows.Next() {
		return nil
	}
	vals := make([]sql.NullString, len(cols))
	ptrs := make([]any, len(cols))
	for i := range vals {
		ptrs[i] = &vals[i]
	}
	if err := rows.Scan(ptrs...); err != nil {
		t.Fatal(err)
	}
	out := make([]string, len(cols))
	for i, v := range vals {
		out[i] = v.String
		if !v.Valid {
			out[i] = "NULL"
		}
	}
	return out
}

const seedTemplates = `
	INSERT INTO templates (id, uuid, name, body, is_builtin, created_at, updated_at) VALUES
		(1, 'u1', 'Daily Reflection', '## Feeling' || char(10), 1, '2026-12-25 04:55:17', '2026-12-25 04:55:17'),
		(2, 'u2', 'blog', 'Photos & <Memories>' || char(8232) || char(1), 0, '2026-01-02 03:04:05.123', '2026-01-02 03:04:05.000000'),
		(3, 'u3', 'Aardvark', 'b', 0, '2026-01-02T03:04:05', '2026-01-02 03:04'),
		(4, 'u4', 'Zed', 'b', 0, '2026-01-02', '2026-01-02 03:04:05.1234567'),
		(5, 'u5', 'Offset', 'b', 0, '2026-01-02 03:04:05+05:30', '2026-01-02T03:04:05Z');
	INSERT INTO entries (id, entry_date, body, is_deleted, is_encrypted, template_id) VALUES
		(10, '2026-01-01', 'from blog', 0, 0, 2);`

func TestTemplatesList(t *testing.T) {
	db := newDB(t)
	srv := serve(t, Options{DB: db})

	status, body := get(t, srv, "/api/v1/templates")
	want(t, status, body, 200, `[]`)

	exec(t, db, seedTemplates)
	status, body = get(t, srv, "/api/v1/templates")
	// By name in SQLite's byte order; DATETIME text as SQLAlchemy reads it
	// and pydantic writes it.
	want(t, status, body, 200, `[`+
		`{"id":3,"name":"Aardvark","body":"b","is_builtin":false,"created_at":"2026-01-02T03:04:05","updated_at":"2026-01-02T03:04:00"},`+
		`{"id":1,"name":"Daily Reflection","body":"## Feeling\n","is_builtin":true,"created_at":"2026-12-25T04:55:17","updated_at":"2026-12-25T04:55:17"},`+
		`{"id":5,"name":"Offset","body":"b","is_builtin":false,"created_at":"2026-01-02T03:04:05+05:30","updated_at":"2026-01-02T03:04:05Z"},`+
		`{"id":4,"name":"Zed","body":"b","is_builtin":false,"created_at":"2026-01-02T00:00:00","updated_at":"2026-01-02T03:04:05.123456"},`+
		"{\"id\":2,\"name\":\"blog\",\"body\":\"Photos & <Memories>\u2028\\u0001\",\"is_builtin\":false,\"created_at\":\"2026-01-02T03:04:05.123000\",\"updated_at\":\"2026-01-02T03:04:05\"}]")

	// Text Python cannot parse either: a 500, not a guess.
	exec(t, db, `UPDATE templates SET created_at = 'garbage' WHERE id = 3`)
	status, body = get(t, srv, "/api/v1/templates")
	want(t, status, body, 500, `{"detail":"Internal server error"}`)
}

func TestTemplatesCreate(t *testing.T) {
	db := newDB(t)
	srv := serve(t, Options{DB: db})

	status, body := do(t, srv, "POST", "/api/v1/templates", `{"name":"A <b>&\u2028","body":"x\ty","extra":1.5}`)
	want(t, status, body, 201, stamped(t, db,
		"{\"id\":1,\"name\":\"A <b>&\u2028\",\"body\":\"x\\ty\",\"is_builtin\":false,\"created_at\":\"<now>\",\"updated_at\":\"<now>\"}", 1, "updated_at"))
	// The row as SQLAlchemy writes it: a uuid4 hex, server-default stamps.
	got := row(t, db, `SELECT uuid, name, body, is_builtin, created_at = updated_at, uuid IS NOT NULL FROM templates`)
	if !regexp.MustCompile(`^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$`).MatchString(got[0]) ||
		strings.Join(got[1:], "|") != "A <b>&\u2028|x\ty|0|1|1" {
		t.Errorf("row = %q", got)
	}
	// A repeated key: its last value, as Python's dict keeps it.
	status, body = do(t, srv, "POST", "/api/v1/templates", `{"name":"x","body":"b","name":"dup"}`)
	want(t, status, body, 201, stamped(t, db, `{"id":2,"name":"dup","body":"b","is_builtin":false,"created_at":"<now>","updated_at":"<now>"}`, 2, "created_at"))

	long := strings.Repeat("é", 101)
	for _, tc := range []struct{ name, body, ctype, want string }{
		{"no body", "", "", `{"detail":[{"type":"missing","loc":["body"],"msg":"Field required","input":null}]}`},
		{"both empty", `{"name":"","body":""}`, "", `{"detail":[` +
			`{"type":"string_too_short","loc":["body","name"],"msg":"String should have at least 1 character","input":"","ctx":{"min_length":1}},` +
			`{"type":"string_too_short","loc":["body","body"],"msg":"String should have at least 1 character","input":"","ctx":{"min_length":1}}]}`},
		{"missing name echoes the body", `{"body":"x","extra":[1,{"a":null}],"z":true,"n":-0}`, "",
			`{"detail":[{"type":"missing","loc":["body","name"],"msg":"Field required","input":{"body":"x","extra":[1,{"a":null}],"z":true,"n":0}}]}`},
		{"wrong types", `{"name":12345678901234567890123,"body":null}`, "", `{"detail":[` +
			`{"type":"string_type","loc":["body","name"],"msg":"Input should be a valid string","input":12345678901234567890123},` +
			`{"type":"string_type","loc":["body","body"],"msg":"Input should be a valid string","input":null}]}`},
		{"too long, in code points", `{"name":"` + long + `","body":"b"}`, "",
			`{"detail":[{"type":"string_too_long","loc":["body","name"],"msg":"String should have at most 100 characters","input":"` + long + `","ctx":{"max_length":100}}]}`},
		{"not an object", `[1,"a"]`, "",
			`{"detail":[{"type":"model_attributes_type","loc":["body"],"msg":"Input should be a valid dictionary or object to extract fields from","input":[1,"a"]}]}`},
		{"not JSON", `{"name":"a","body":"b"}`, "text/plain",
			`{"detail":[{"type":"model_attributes_type","loc":["body"],"msg":"Input should be a valid dictionary or object to extract fields from","input":"{\"name\":\"a\",\"body\":\"b\"}"}]}`},
		// strict_content_type: no Content-Type is not JSON either.
		{"no Content-Type", `{"name":"a","body":"b"}`, "-",
			`{"detail":[{"type":"model_attributes_type","loc":["body"],"msg":"Input should be a valid dictionary or object to extract fields from","input":"{\"name\":\"a\",\"body\":\"b\"}"}]}`},
	} {
		var headers []string
		if tc.ctype != "" {
			headers = append(headers, "Content-Type: "+tc.ctype)
		}
		status, body := do(t, srv, "POST", "/api/v1/templates", tc.body, headers...)
		if status != 422 || body != tc.want {
			t.Errorf("%s: got %d %s\nwant 422 %s", tc.name, status, body, tc.want)
		}
	}
	if got := row(t, db, `SELECT count(*) FROM templates`); got[0] != "2" {
		t.Errorf("rejected bodies wrote rows: %s templates", got[0])
	}
}

func TestTemplatesUpdate(t *testing.T) {
	db := newDB(t)
	exec(t, db, seedTemplates)
	srv := serve(t, Options{DB: db})

	// A change moves updated_at to now: the mobile pull's cursor.
	status, body := do(t, srv, "PATCH", "/api/v1/templates/3", `{"name":"Renamed","body":null}`)
	want(t, status, body, 200, stamped(t, db, `{"id":3,"name":"Renamed","body":"b","is_builtin":false,"created_at":"2026-01-02T03:04:05","updated_at":"<now>"}`, 3, "updated_at"))
	if got := row(t, db, `SELECT uuid, CAST(created_at AS TEXT) FROM templates WHERE id = 3`); strings.Join(got, "|") != "u3|2026-01-02T03:04:05" {
		t.Errorf("row = %q", got)
	}
	// Nothing changed: no UPDATE, updated_at stays.
	for _, b := range []string{`{}`, `{"name":"Zed","body":"b"}`, `{"name":null}`} {
		status, body = do(t, srv, "PATCH", "/api/v1/templates/4", b)
		want(t, status, body, 200, `{"id":4,"name":"Zed","body":"b","is_builtin":false,"created_at":"2026-01-02T00:00:00","updated_at":"2026-01-02T03:04:05.123456"}`)
	}
	// pydantic's integers: whitespace, "+", a zero fraction, underscores.
	for _, id := range []string{"%204", "+4", "4.00", "0_4"} {
		status, body = do(t, srv, "PATCH", "/api/v1/templates/"+id, `{}`)
		want(t, status, body, 200, `{"id":4,"name":"Zed","body":"b","is_builtin":false,"created_at":"2026-01-02T00:00:00","updated_at":"2026-01-02T03:04:05.123456"}`)
	}

	status, body = do(t, srv, "PATCH", "/api/v1/templates/1", `{"name":"x"}`)
	want(t, status, body, 409, `{"detail":"Built-in templates cannot be modified"}`)
	status, body = do(t, srv, "PATCH", "/api/v1/templates/1_0", `{}`)
	want(t, status, body, 404, `{"detail":"Template 10 not found"}`)
	status, body = do(t, srv, "PATCH", "/api/v1/templates/-0", `{}`)
	want(t, status, body, 404, `{"detail":"Template 0 not found"}`)
	status, body = do(t, srv, "PATCH", "/api/v1/templates/9223372036854775808", `{}`)
	want(t, status, body, 500, `{"detail":"Internal server error"}`)
	// Validation comes before the lookup, path errors before body errors.
	status, body = do(t, srv, "PATCH", "/api/v1/templates/999", `{"name":""}`)
	want(t, status, body, 422, `{"detail":[{"type":"string_too_short","loc":["body","name"],"msg":"String should have at least 1 character","input":"","ctx":{"min_length":1}}]}`)
	status, body = do(t, srv, "PATCH", "/api/v1/templates/4.5", `{"body":7}`)
	want(t, status, body, 422, `{"detail":[`+
		`{"type":"int_parsing","loc":["path","template_id"],"msg":"Input should be a valid integer, unable to parse string as an integer","input":"4.5"},`+
		`{"type":"string_type","loc":["body","body"],"msg":"Input should be a valid string","input":7}]}`)
	status, body = do(t, srv, "PATCH", "/api/v1/templates/4", "")
	want(t, status, body, 422, `{"detail":[{"type":"missing","loc":["body"],"msg":"Field required","input":null}]}`)
}

func TestTemplatesDelete(t *testing.T) {
	db := newDB(t)
	exec(t, db, seedTemplates)
	srv := serve(t, Options{DB: db})

	status, body := do(t, srv, "DELETE", "/api/v1/templates/2", "")
	want(t, status, body, 204, ``)
	// Gone, no tombstone (templates have no trigger), entries unlinked.
	if got := row(t, db, `SELECT (SELECT count(*) FROM templates WHERE id = 2), (SELECT count(*) FROM sync_tombstones),
		(SELECT template_id FROM entries WHERE id = 10)`); strings.Join(got, "|") != "0|0|NULL" {
		t.Errorf("after delete: %q", got)
	}
	status, body = do(t, srv, "DELETE", "/api/v1/templates/2", "")
	want(t, status, body, 404, `{"detail":"Template 2 not found"}`)
	status, body = do(t, srv, "DELETE", "/api/v1/templates/1", "")
	want(t, status, body, 409, `{"detail":"Built-in templates cannot be deleted"}`)
	status, body = do(t, srv, "DELETE", "/api/v1/templates/%EF%BC%95", "")
	want(t, status, body, 422, `{"detail":[{"type":"int_parsing","loc":["path","template_id"],"msg":"Input should be a valid integer, unable to parse string as an integer","input":"５"}]}`)
}

func TestTemplatesOrigin(t *testing.T) {
	db := newDB(t)
	exec(t, db, seedTemplates)
	srv := serve(t, Options{DB: db})
	host := strings.TrimPrefix(srv.URL, "http://")

	for _, h := range []string{"Origin: http://evil.example", "Referer: http://evil.example/journal", "Origin: null", "Origin: http://app.localhost:8000"} {
		status, body := do(t, srv, "DELETE", "/api/v1/templates/3", "", h)
		want(t, status, body, 403, `{"detail":"Cross-origin request not allowed"}`)
	}
	// Reads are never origin-checked.
	if status, _ := get(t, srv, "/api/v1/templates", "Origin: http://evil.example"); status != 200 {
		t.Errorf("GET with a foreign Origin: %d", status)
	}
	for i, h := range []string{"Origin: http://localhost:5173", "Origin: tauri://localhost", "Origin: http://" + host, "Referer: http://127.0.0.1:1/x"} {
		status, _ := do(t, srv, "DELETE", "/api/v1/templates/"+[]string{"2", "3", "4", "5"}[i], "", h)
		if status != 204 {
			t.Errorf("%s: got %d, want 204", h, status)
		}
	}
}

// Bodies whose 422 Go cannot echo exactly go to Python, unchanged.
func TestTemplatesForward(t *testing.T) {
	python := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(422)
		io.WriteString(w, `{"python":"`+r.Method+" "+r.URL.Path+`","body":`+string(raw)+`}`)
	}))
	defer python.Close()
	target, _ := url.Parse(python.URL)
	db := newDB(t)
	exec(t, db, seedTemplates)
	srv := serve(t, Options{DB: db, Legacy: target})

	for _, b := range []string{`{"name":1.5,"body":"b"}`, `{"body":"x","n":1e3}`, `{"name":"\ud800","body":"b"}`, `[NaN]`} {
		status, body := do(t, srv, "POST", "/api/v1/templates", b)
		want(t, status, body, 422, `{"python":"POST /api/v1/templates","body":`+b+`}`)
	}
	big := `{"name":"big","body":"` + strings.Repeat("x", maxNativeBody) + `"}`
	if status, body := do(t, srv, "POST", "/api/v1/templates", big); status != 422 || body != `{"python":"POST /api/v1/templates","body":`+big+`}` {
		t.Errorf("oversized body: got %d (%d bytes)", status, len(body))
	}
	// An escaped slash in the id: Python routes the decoded path.
	status, body := do(t, srv, "PATCH", "/api/v1/templates/3%2F", `{}`)
	want(t, status, body, 422, `{"python":"PATCH /api/v1/templates/3/","body":{}}`)
	// A valid float that is never echoed needs no Python.
	status, body = do(t, srv, "PATCH", "/api/v1/templates/4", `{"weight":1.5}`)
	want(t, status, body, 200, `{"id":4,"name":"Zed","body":"b","is_builtin":false,"created_at":"2026-01-02T00:00:00","updated_at":"2026-01-02T03:04:05.123456"}`)

	// Without a Python backend malformed JSON still gets a 422.
	alone := serve(t, Options{DB: newDB(t)})
	status, body = do(t, alone, "POST", "/api/v1/templates", `{bad`)
	want(t, status, body, 422, `{"detail":[{"type":"json_invalid","loc":["body",0],"msg":"JSON decode error","input":{},"ctx":{"error":"Invalid JSON"}}]}`)
}
