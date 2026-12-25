package app

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"unicode/utf8"
)

// Templates serves /api/v1/templates (backend/app/routers/templates.py,
// services/template_service.py).
//
// templates is a mobile-synced table (sync_service._SYNC_TABLES) without a
// tombstone trigger or field-group stamps, so its sync bookkeeping is: a
// uuid4 hex on insert, and updated_at = CURRENT_TIMESTAMP on every UPDATE
// that changes a column. A delete is a plain DELETE (entries.template_id
// is nulled by its ON DELETE SET NULL).
type Templates struct {
	DB *sql.DB
	r  *routes
}

// Template is TemplateResponse.
type Template struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Body      string `json:"body"`
	IsBuiltin bool   `json:"is_builtin"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
}

// Register mounts the template routes.
func (t *Templates) Register(r *routes) {
	t.r = r
	r.Get("/templates", t.list)
	r.Post("/templates", t.create)
	r.Patch("/templates/{template_id}", t.update)
	r.Delete("/templates/{template_id}", t.delete)
}

// SQLAlchemy's own SELECT. DATETIME columns are cast to text: the driver
// would otherwise turn them into time.Time, losing the stored form.
const templateCols = `templates.id, templates.name, templates.body, templates.is_builtin,
	CAST(templates.created_at AS TEXT), CAST(templates.updated_at AS TEXT)`

type scanner interface{ Scan(...any) error }

func scanTemplate(row scanner) (Template, error) {
	var (
		t                Template
		builtin          int64
		created, updated string
	)
	if err := row.Scan(&t.ID, &t.Name, &t.Body, &builtin, &created, &updated); err != nil {
		return t, err
	}
	t.IsBuiltin = builtin != 0
	var err error
	if t.CreatedAt, err = pyDatetime(created); err != nil {
		return t, err
	}
	t.UpdatedAt, err = pyDatetime(updated)
	return t, err
}

// list answers GET /templates: every template by name.
func (t *Templates) list(w http.ResponseWriter, r *http.Request) error {
	rows, err := t.DB.QueryContext(r.Context(), `SELECT `+templateCols+` FROM templates ORDER BY templates.name`)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []Template{}
	for rows.Next() {
		tpl, err := scanTemplate(rows)
		if err != nil {
			return err
		}
		out = append(out, tpl)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, out)
	return nil
}

// templateFields validates a TemplateCreate (create) or TemplateUpdate
// body as pydantic does: fields in model order, one error per field.
func templateFields(b body, create bool) (name, text *string, errs []pyError) {
	if b.absent {
		return nil, nil, []pyError{{Type: "missing", Loc: []any{"body"}, Msg: "Field required", Input: nil}}
	}
	obj, ok := b.value.(*pyObject)
	if !ok {
		return nil, nil, []pyError{{Type: "model_attributes_type", Loc: []any{"body"},
			Msg: "Input should be a valid dictionary or object to extract fields from", Input: b.value}}
	}
	field := func(key string, maxLen int) *string {
		v, present := obj.get(key)
		if !present {
			if create {
				errs = append(errs, pyError{Type: "missing", Loc: []any{"body", key}, Msg: "Field required", Input: obj})
			}
			return nil
		}
		if v == nil && !create {
			return nil
		}
		s, ok := v.(string)
		if !ok {
			errs = append(errs, pyError{Type: "string_type", Loc: []any{"body", key}, Msg: "Input should be a valid string", Input: v})
			return nil
		}
		switch n := utf8.RuneCountInString(s); {
		case n < 1:
			errs = append(errs, pyError{Type: "string_too_short", Loc: []any{"body", key},
				Msg: "String should have at least 1 character", Input: s, Ctx: map[string]int{"min_length": 1}})
			return nil
		case maxLen > 0 && n > maxLen:
			errs = append(errs, pyError{Type: "string_too_long", Loc: []any{"body", key},
				Msg: fmt.Sprintf("String should have at most %d characters", maxLen), Input: s, Ctx: map[string]int{"max_length": maxLen}})
			return nil
		}
		return &s
	}
	name = field("name", 100)
	text = field("body", 0)
	return name, text, errs
}

// create answers POST /templates.
func (t *Templates) create(w http.ResponseWriter, r *http.Request) error {
	b, err := readBody(r)
	if errors.Is(err, errNeedPython) {
		t.r.forward(w, r, b)
		return nil
	} else if err != nil {
		return err
	}
	name, text, errs := templateFields(b, true)
	if len(errs) > 0 {
		t.r.reject(w, r, b, errs)
		return nil
	}
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return err
	}
	id[6] = id[6]&0x0f | 0x40 // uuid4().hex
	id[8] = id[8]&0x3f | 0x80
	tpl, err := scanTemplate(t.DB.QueryRowContext(r.Context(),
		`INSERT INTO templates (uuid, name, body, is_builtin) VALUES (?, ?, ?, 0) RETURNING `+templateCols,
		hex.EncodeToString(id[:]), *name, *text))
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusCreated, tpl)
	return nil
}

// templateID reads {template_id}; done is true when the response is
// already written (a path Python routes elsewhere).
func (t *Templates) templateID(w http.ResponseWriter, r *http.Request, b body) (id int64, errs []pyError, overflow, done bool) {
	raw := r.PathValue("template_id")
	if strings.Contains(raw, "/") {
		// An escaped slash: Python routes the decoded path, not this one.
		t.r.forward(w, r, b)
		return 0, nil, false, true
	}
	id, ok, err := pyInt(raw)
	if !ok {
		return 0, []pyError{intParsing("path", "template_id", raw)}, false, false
	}
	return id, nil, err != nil, false
}

// update answers PATCH /templates/{template_id}.
func (t *Templates) update(w http.ResponseWriter, r *http.Request) error {
	b, err := readBody(r)
	if errors.Is(err, errNeedPython) {
		t.r.forward(w, r, b)
		return nil
	} else if err != nil {
		return err
	}
	id, errs, overflow, done := t.templateID(w, r, b)
	if done {
		return nil
	}
	name, text, bodyErrs := templateFields(b, false)
	if errs = append(errs, bodyErrs...); len(errs) > 0 {
		t.r.reject(w, r, b, errs)
		return nil
	}
	if overflow {
		return errIntOverflow
	}
	return t.write(r.Context(), w, id, "modified", func(tx *sql.Conn, cur Template) (int, any, error) {
		var sets []string
		var args []any
		if name != nil && *name != cur.Name {
			sets, args = append(sets, "name=?"), append(args, *name)
		}
		if text != nil && *text != cur.Body {
			sets, args = append(sets, "body=?"), append(args, *text)
		}
		if len(sets) == 0 {
			// SQLAlchemy emits no UPDATE when nothing changed.
			return http.StatusOK, cur, nil
		}
		tpl, err := scanTemplate(tx.QueryRowContext(r.Context(),
			`UPDATE templates SET `+strings.Join(sets, ", ")+`, updated_at=CURRENT_TIMESTAMP WHERE templates.id = ? RETURNING `+templateCols,
			append(args, id)...))
		return http.StatusOK, tpl, err
	})
}

// delete answers DELETE /templates/{template_id}.
func (t *Templates) delete(w http.ResponseWriter, r *http.Request) error {
	id, errs, overflow, done := t.templateID(w, r, body{})
	if done {
		return nil
	}
	if len(errs) > 0 {
		unprocessable(w, errs)
		return nil
	}
	if overflow {
		return errIntOverflow
	}
	return t.write(r.Context(), w, id, "deleted", func(tx *sql.Conn, cur Template) (int, any, error) {
		_, err := tx.ExecContext(r.Context(), `DELETE FROM templates WHERE templates.id = ?`, id)
		return http.StatusNoContent, nil, err
	})
}

// write runs change on template id inside one write transaction, after
// the service's 404 and built-in checks, and writes its result.
func (t *Templates) write(ctx context.Context, w http.ResponseWriter, id int64, verb string,
	change func(tx *sql.Conn, cur Template) (int, any, error)) (err error) {
	conn, err := t.DB.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	// IMMEDIATE: take the write lock up front, so the read-then-write never
	// has to upgrade (and fail with SQLITE_BUSY) under the Python writer.
	if _, err := conn.ExecContext(ctx, `BEGIN IMMEDIATE`); err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			conn.ExecContext(context.WithoutCancel(ctx), `ROLLBACK`)
		}
	}()
	cur, err := scanTemplate(conn.QueryRowContext(ctx, `SELECT `+templateCols+` FROM templates WHERE templates.id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		detail(w, http.StatusNotFound, fmt.Sprintf("Template %d not found", id))
		return nil
	} else if err != nil {
		return err
	}
	if cur.IsBuiltin {
		detail(w, http.StatusConflict, "Built-in templates cannot be "+verb)
		return nil
	}
	status, out, err := change(conn, cur)
	if err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, `COMMIT`); err != nil {
		return err
	}
	committed = true
	if status == http.StatusNoContent {
		// FastAPI's 204 still carries its JSONResponse media type.
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		return nil
	}
	writeJSON(w, status, out)
	return nil
}
