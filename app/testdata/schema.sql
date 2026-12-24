-- The Python backend's schema (SQLAlchemy create_all over backend/app/models),
-- so Go tests read the tables the app really has. Regenerate when a model changes:
--   cd backend && uv run python ../scripts/dump_schema.py ../app/testdata/schema.sql

CREATE TABLE ai_providers (
	id INTEGER NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	preset VARCHAR(40) NOT NULL, 
	base_url VARCHAR(255) NOT NULL, 
	model VARCHAR(120) NOT NULL, 
	api_key_encrypted VARCHAR, 
	is_active BOOLEAN NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id)
);

CREATE TABLE backup_config (
	id INTEGER NOT NULL, 
	provider VARCHAR NOT NULL, 
	label VARCHAR, 
	credentials_encrypted VARCHAR NOT NULL, 
	schedule_cron VARCHAR, 
	last_sync_at DATETIME, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id)
);

CREATE TABLE backup_schedule (
	id INTEGER NOT NULL, 
	cron VARCHAR NOT NULL, 
	config_id INTEGER, 
	backup_path VARCHAR, 
	retention INTEGER NOT NULL, 
	last_run_at DATETIME, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(config_id) REFERENCES backup_config (id) ON DELETE SET NULL
);

CREATE TABLE backup_snapshots (
	id INTEGER NOT NULL, 
	config_id INTEGER NOT NULL, 
	status VARCHAR NOT NULL, 
	entries_synced INTEGER NOT NULL, 
	media_synced INTEGER NOT NULL, 
	started_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	completed_at DATETIME, 
	error_message VARCHAR, 
	backup_filename VARCHAR, 
	PRIMARY KEY (id), 
	FOREIGN KEY(config_id) REFERENCES backup_config (id) ON DELETE CASCADE
);

CREATE TABLE entries (
	id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	entry_date DATE NOT NULL, 
	title VARCHAR(255), 
	body VARCHAR NOT NULL, 
	summary VARCHAR(500), 
	word_count INTEGER, 
	mood VARCHAR(50), 
	is_deleted BOOLEAN NOT NULL, 
	deleted_at DATETIME, 
	is_encrypted BOOLEAN NOT NULL, 
	encrypted_at DATETIME, 
	encryption_salt VARCHAR(64), 
	latitude FLOAT, 
	longitude FLOAT, 
	location_name VARCHAR(255), 
	external_source VARCHAR(20), 
	external_id VARCHAR(32), 
	external_updated_at DATETIME, 
	sync_hash VARCHAR(64), 
	template_id INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	sync_content_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	sync_meta_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	sync_flags_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	UNIQUE (uuid), 
	FOREIGN KEY(template_id) REFERENCES templates (id) ON DELETE SET NULL
);

CREATE TABLE entry_embeddings (
	id INTEGER NOT NULL, 
	entry_id INTEGER NOT NULL, 
	embedding VARCHAR NOT NULL, 
	model_name VARCHAR(100) NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	UNIQUE (entry_id), 
	FOREIGN KEY(entry_id) REFERENCES entries (id) ON DELETE CASCADE
);

CREATE TABLE entry_events (
	id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	entry_id INTEGER NOT NULL, 
	kind VARCHAR(50) NOT NULL, 
	content VARCHAR(500) NOT NULL, 
	label VARCHAR(255), 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	UNIQUE (uuid), 
	FOREIGN KEY(entry_id) REFERENCES entries (id) ON DELETE CASCADE
);

CREATE TABLE entry_prompts (
	id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	entry_id INTEGER NOT NULL, 
	prompt_text VARCHAR(500) NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	UNIQUE (uuid), 
	FOREIGN KEY(entry_id) REFERENCES entries (id) ON DELETE CASCADE
);

CREATE TABLE entry_sentiments (
	id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	entry_id INTEGER NOT NULL, 
	primary_emotion VARCHAR(50) NOT NULL, 
	secondary_emotion VARCHAR(50), 
	intensity INTEGER NOT NULL, 
	valence FLOAT NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	UNIQUE (uuid), 
	UNIQUE (entry_id), 
	FOREIGN KEY(entry_id) REFERENCES entries (id) ON DELETE CASCADE
);

CREATE TABLE entry_tags (
	entry_id INTEGER NOT NULL, 
	tag_id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	tracking_value VARCHAR(500), 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (entry_id, tag_id), 
	UNIQUE (entry_id, tag_id), 
	FOREIGN KEY(entry_id) REFERENCES entries (id) ON DELETE CASCADE, 
	FOREIGN KEY(tag_id) REFERENCES tags (id) ON DELETE CASCADE, 
	UNIQUE (uuid)
);

CREATE TABLE media (
	id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	entry_id INTEGER NOT NULL, 
	filename VARCHAR NOT NULL, 
	media_type VARCHAR NOT NULL, 
	file_size INTEGER NOT NULL, 
	storage_path VARCHAR NOT NULL, 
	caption VARCHAR(500), 
	is_inline BOOLEAN NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT max_media_size CHECK (file_size <= 26214400), 
	UNIQUE (uuid), 
	FOREIGN KEY(entry_id) REFERENCES entries (id) ON DELETE CASCADE
);

CREATE TABLE note_embeddings (
	id INTEGER NOT NULL, 
	note_id INTEGER NOT NULL, 
	embedding VARCHAR NOT NULL, 
	model_name VARCHAR(100) NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	UNIQUE (note_id), 
	FOREIGN KEY(note_id) REFERENCES notes (id) ON DELETE CASCADE
);

CREATE TABLE note_folders (
	id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	name VARCHAR(100) NOT NULL, 
	parent_id INTEGER, 
	color VARCHAR(20), 
	sort_order INTEGER NOT NULL, 
	is_deleted BOOLEAN NOT NULL, 
	deleted_at DATETIME, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	UNIQUE (uuid), 
	FOREIGN KEY(parent_id) REFERENCES note_folders (id) ON DELETE SET NULL
);

CREATE TABLE note_media (
	id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	note_id INTEGER NOT NULL, 
	filename VARCHAR NOT NULL, 
	media_type VARCHAR NOT NULL, 
	file_size INTEGER NOT NULL, 
	storage_path VARCHAR NOT NULL, 
	caption VARCHAR(500), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT max_note_media_size CHECK (file_size <= 26214400), 
	UNIQUE (uuid), 
	FOREIGN KEY(note_id) REFERENCES notes (id) ON DELETE CASCADE
);

CREATE TABLE note_pages (
	id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	note_id INTEGER NOT NULL, 
	title VARCHAR(255), 
	body VARCHAR NOT NULL, 
	sort_order INTEGER NOT NULL, 
	color VARCHAR(20), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	UNIQUE (uuid), 
	FOREIGN KEY(note_id) REFERENCES notes (id) ON DELETE CASCADE
);

CREATE TABLE note_tags (
	note_id INTEGER NOT NULL, 
	tag_id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	PRIMARY KEY (note_id, tag_id), 
	UNIQUE (note_id, tag_id), 
	FOREIGN KEY(note_id) REFERENCES notes (id) ON DELETE CASCADE, 
	FOREIGN KEY(tag_id) REFERENCES tags (id) ON DELETE CASCADE, 
	UNIQUE (uuid)
);

CREATE TABLE notes (
	id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	folder_id INTEGER, 
	parent_note_id INTEGER, 
	title VARCHAR(255), 
	body VARCHAR NOT NULL, 
	is_pinned BOOLEAN NOT NULL, 
	color VARCHAR(20), 
	is_encrypted BOOLEAN NOT NULL, 
	encrypted_at DATETIME, 
	encryption_salt VARCHAR(64), 
	sort_order INTEGER NOT NULL, 
	is_deleted BOOLEAN NOT NULL, 
	deleted_at DATETIME, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	sync_content_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	sync_meta_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	sync_flags_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	UNIQUE (uuid), 
	FOREIGN KEY(folder_id) REFERENCES note_folders (id) ON DELETE SET NULL, 
	FOREIGN KEY(parent_note_id) REFERENCES notes (id) ON DELETE SET NULL
);

CREATE TABLE sync_devices (
	id INTEGER NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	pairing_verifier VARCHAR(128) NOT NULL, 
	pairing_salt VARCHAR(64) NOT NULL, 
	paired_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	revoked_at DATETIME, 
	last_seen_at DATETIME, 
	last_counter INTEGER NOT NULL, 
	PRIMARY KEY (id)
);

CREATE TABLE sync_tombstones (
	id INTEGER NOT NULL, 
	entity VARCHAR(50) NOT NULL, 
	entity_id INTEGER, 
	uuid VARCHAR(36) NOT NULL, 
	deleted_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_sync_tombstones_entity_uuid UNIQUE (entity, uuid)
);

CREATE TABLE tags (
	id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	name VARCHAR(100) NOT NULL, 
	parent_id INTEGER, 
	is_tracker BOOLEAN NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	UNIQUE (uuid), 
	UNIQUE (name), 
	FOREIGN KEY(parent_id) REFERENCES tags (id) ON DELETE SET NULL
);

CREATE TABLE templates (
	id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	name VARCHAR(100) NOT NULL, 
	body VARCHAR NOT NULL, 
	is_builtin BOOLEAN NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	UNIQUE (uuid)
);

CREATE TABLE video_notes (
	id INTEGER NOT NULL, 
	entry_id INTEGER NOT NULL, 
	filename VARCHAR NOT NULL, 
	storage_path VARCHAR NOT NULL, 
	duration_seconds FLOAT, 
	thumbnail_path VARCHAR, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(entry_id) REFERENCES entries (id) ON DELETE CASCADE
);

CREATE TABLE voice_recordings (
	id INTEGER NOT NULL, 
	uuid VARCHAR(36), 
	entry_id INTEGER NOT NULL, 
	media_id INTEGER NOT NULL, 
	duration_seconds FLOAT NOT NULL, 
	audio_format VARCHAR(10) NOT NULL, 
	transcription VARCHAR, 
	is_transcribed BOOLEAN DEFAULT 0 NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	UNIQUE (uuid), 
	FOREIGN KEY(entry_id) REFERENCES entries (id) ON DELETE CASCADE, 
	FOREIGN KEY(media_id) REFERENCES media (id) ON DELETE CASCADE
);

CREATE INDEX ix_backup_snapshots_config_id ON backup_snapshots (config_id);

CREATE INDEX ix_entries_deleted_date ON entries (is_deleted, entry_date);

CREATE INDEX ix_entries_deleted_mood ON entries (is_deleted, mood);

CREATE UNIQUE INDEX ix_entries_external ON entries (external_source, external_id) WHERE external_id IS NOT NULL;

CREATE INDEX ix_entry_events_entry_id ON entry_events (entry_id);

CREATE INDEX ix_entry_events_updated ON entry_events (updated_at, id);

CREATE INDEX ix_entry_prompts_entry_id ON entry_prompts (entry_id);

CREATE INDEX ix_entry_prompts_updated ON entry_prompts (updated_at, id);

CREATE INDEX ix_entry_sentiments_updated ON entry_sentiments (updated_at, id);

CREATE INDEX ix_entry_tags_tag_id ON entry_tags (tag_id);

CREATE INDEX ix_entry_tags_updated ON entry_tags (updated_at, entry_id, tag_id);

CREATE INDEX ix_media_entry_id ON media (entry_id);

CREATE INDEX ix_media_updated ON media (updated_at, id);

CREATE INDEX ix_note_folders_deleted ON note_folders (is_deleted);

CREATE INDEX ix_note_media_note_id ON note_media (note_id);

CREATE INDEX ix_note_media_updated ON note_media (updated_at, id);

CREATE INDEX ix_note_pages_note_order ON note_pages (note_id, sort_order);

CREATE INDEX ix_note_tags_tag_id ON note_tags (tag_id);

CREATE INDEX ix_notes_deleted_updated ON notes (is_deleted, updated_at);

CREATE INDEX ix_notes_folder_pinned_updated ON notes (is_deleted, folder_id, is_pinned, updated_at);

CREATE INDEX ix_sync_devices_revoked ON sync_devices (revoked_at);

CREATE INDEX ix_sync_tombstones_deleted ON sync_tombstones (deleted_at);

CREATE INDEX ix_video_notes_entry_id ON video_notes (entry_id);

CREATE INDEX ix_voice_recordings_entry_id ON voice_recordings (entry_id);

CREATE INDEX ix_voice_recordings_media_id ON voice_recordings (media_id);

CREATE INDEX ix_voice_recordings_updated ON voice_recordings (updated_at, id);
