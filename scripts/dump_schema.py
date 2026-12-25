"""Write the Python backend's schema to a .sql file for the Go tests."""
import os, sqlite3, sys, tempfile
from sqlalchemy import create_engine
from app.core.database import Base
import app.models  # noqa: F401

path = os.path.join(tempfile.mkdtemp(), "s.db")
Base.metadata.create_all(create_engine(f"sqlite:///{path}"))
rows = sqlite3.connect(path).execute(
    "select sql from sqlite_master where sql is not null and name not like 'sqlite_%' order by type desc, name"
)
head = ("-- The Python backend's schema (SQLAlchemy create_all over backend/app/models),\n"
        "-- so Go tests read the tables the app really has. Regenerate when a model changes:\n"
        "--   cd backend && uv run python ../scripts/dump_schema.py ../app/testdata/schema.sql\n\n")
open(sys.argv[1], "w").write(head + "\n\n".join(r[0].strip() + ";" for r in rows) + "\n")
