package app

import (
	"database/sql"

	"github.com/emeeran/lifelogr/groot/core/sqlitedb"
)

// OpenDB opens the LifeSuvadi SQLite file at path (WAL, foreign keys on).
//
// It runs no migrations: until the port is complete the Python backend
// owns the schema (backend/app/core/database.py:_migrate_schema), and two
// migration systems on one file would drift.
func OpenDB(path string) (*sql.DB, error) {
	return sqlitedb.Open(path)
}
