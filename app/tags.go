package app

import (
	"database/sql"
	"net/http"
	"strconv"
	"strings"

	"github.com/emeeran/lifelogr/groot/core/api"
)

// Tags serves the read side of /api/v1/tags (backend/app/routers/tags.py).
type Tags struct {
	DB *sql.DB
}

// TagBrief is a tag named inside another response.
type TagBrief struct {
	ID            int64   `json:"id"`
	Name          string  `json:"name"`
	IsTracker     bool    `json:"is_tracker"`
	TrackingValue *string `json:"tracking_value"`
}

// Tag is one tag with its direct children and how many live entries and
// notes carry it.
type Tag struct {
	ID         int64      `json:"id"`
	Name       string     `json:"name"`
	ParentID   *int64     `json:"parent_id"`
	Children   []TagBrief `json:"children"`
	EntryCount int        `json:"entry_count"`
	NoteCount  int        `json:"note_count"`
	IsTracker  bool       `json:"is_tracker"`
}

// Register mounts the ported tag routes.
func (t *Tags) Register(r *routes) {
	r.Get("/tags", t.list)
	r.Get("/tags/tree", t.tree)
}

// list answers GET /tags: root tags, the children of ?parent_id, or with
// ?flat=true every tag.
func (t *Tags) list(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	flat, ok := parseBool(q.Get("flat"))
	if !ok {
		return invalidQuery(w, "bool_parsing", "flat", "Input should be a valid boolean, unable to interpret input", q.Get("flat"))
	}
	var parent *int64
	if raw := q.Get("parent_id"); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil {
			return invalidQuery(w, "int_parsing", "parent_id", "Input should be a valid integer, unable to parse string as an integer", raw)
		}
		parent = &id
	}
	var (
		tags []Tag
		err  error
	)
	if flat {
		tags, err = t.query(r, `SELECT id, name, parent_id, is_tracker FROM tags ORDER BY lower(name)`)
	} else {
		tags, err = t.children(r, parent)
	}
	if err != nil {
		return err
	}
	return t.send(w, r, tags)
}

// tree answers GET /tags/tree: the root tags.
func (t *Tags) tree(w http.ResponseWriter, r *http.Request) error {
	tags, err := t.children(r, nil)
	if err != nil {
		return err
	}
	return t.send(w, r, tags)
}

func (t *Tags) children(r *http.Request, parent *int64) ([]Tag, error) {
	if parent == nil {
		return t.query(r, `SELECT id, name, parent_id, is_tracker FROM tags WHERE parent_id IS NULL ORDER BY name`)
	}
	return t.query(r, `SELECT id, name, parent_id, is_tracker FROM tags WHERE parent_id = ? ORDER BY name`, *parent)
}

func (t *Tags) query(r *http.Request, q string, args ...any) ([]Tag, error) {
	rows, err := t.DB.QueryContext(r.Context(), q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	tags := []Tag{}
	for rows.Next() {
		tag := Tag{Children: []TagBrief{}}
		var parent sql.NullInt64
		if err := rows.Scan(&tag.ID, &tag.Name, &parent, &tag.IsTracker); err != nil {
			return nil, err
		}
		if parent.Valid {
			tag.ParentID = &parent.Int64
		}
		tags = append(tags, tag)
	}
	return tags, rows.Err()
}

// send fills in children and counts with three grouped queries, whatever
// the number of tags, and writes the list.
func (t *Tags) send(w http.ResponseWriter, r *http.Request, tags []Tag) error {
	if len(tags) > 0 {
		index := make(map[int64]*Tag, len(tags))
		ids := make([]any, len(tags))
		for i := range tags {
			index[tags[i].ID] = &tags[i]
			ids[i] = tags[i].ID
		}
		in := "(" + strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",") + ")"

		rows, err := t.DB.QueryContext(r.Context(),
			`SELECT parent_id, id, name FROM tags WHERE parent_id IN `+in+` ORDER BY name`, ids...)
		if err != nil {
			return err
		}
		for rows.Next() {
			var parent int64
			var child TagBrief
			if err := rows.Scan(&parent, &child.ID, &child.Name); err != nil {
				rows.Close()
				return err
			}
			index[parent].Children = append(index[parent].Children, child)
		}
		if err := rows.Close(); err != nil {
			return err
		}

		err = t.counts(r, `SELECT et.tag_id, count(*) FROM entry_tags et JOIN entries e ON e.id = et.entry_id
			WHERE et.tag_id IN `+in+` AND e.is_deleted = 0 GROUP BY et.tag_id`, ids,
			func(id int64, n int) { index[id].EntryCount = n })
		if err != nil {
			return err
		}
		err = t.counts(r, `SELECT nt.tag_id, count(*) FROM note_tags nt JOIN notes n ON n.id = nt.note_id
			WHERE nt.tag_id IN `+in+` AND n.is_deleted = 0 GROUP BY nt.tag_id`, ids,
			func(id int64, n int) { index[id].NoteCount = n })
		if err != nil {
			return err
		}
	}
	api.Raw(w, http.StatusOK, tags)
	return nil
}

func (t *Tags) counts(r *http.Request, q string, ids []any, set func(id int64, n int)) error {
	rows, err := t.DB.QueryContext(r.Context(), q, ids...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var n int
		if err := rows.Scan(&id, &n); err != nil {
			return err
		}
		set(id, n)
	}
	return rows.Err()
}

// parseBool reads a query flag the way the Python API does; "" is false.
func parseBool(s string) (value, ok bool) {
	switch strings.ToLower(s) {
	case "", "0", "false", "f", "no", "n", "off":
		return false, true
	case "1", "true", "t", "yes", "y", "on":
		return true, true
	}
	return false, false
}

// invalidQuery writes the Python API's 422 for a bad query parameter.
func invalidQuery(w http.ResponseWriter, kind, name, msg, input string) error {
	type problem struct {
		Type  string   `json:"type"`
		Loc   []string `json:"loc"`
		Msg   string   `json:"msg"`
		Input string   `json:"input"`
	}
	api.Raw(w, http.StatusUnprocessableEntity, map[string]any{"detail": []problem{{
		Type: kind, Loc: []string{"query", name}, Msg: msg, Input: input,
	}}})
	return nil
}
