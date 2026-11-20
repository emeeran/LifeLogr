//! Serde types mirroring the desktop API's Pydantic response shapes exactly
//! (snake_case keys, `body_snippet` list projections, ISO timestamps without
//! timezone) so `frontend/src/types` needs no mobile variants.
//!
//! Source of truth: `backend/app/schemas/entry.py` / `tag.py`.

use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// Shared projections
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagBrief {
    pub id: i64,
    pub name: String,
    #[serde(default)]
    pub is_tracker: bool,
    #[serde(default)]
    pub tracking_value: Option<String>,
}

/// One timestamps detail: the desktop serializes naive datetimes
/// (`2026-11-20T12:34:56`) while the store keeps SQLite's space-separated
/// form — convert at the boundary, never store the `T` form.
pub fn ts_to_iso(ts: &str) -> String {
    ts.replace(' ', "T")
}

pub fn now_ts() -> String {
    chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

// ---------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct EntryListItem {
    pub id: i64,
    pub entry_date: String,
    pub title: Option<String>,
    pub body_snippet: String,
    pub summary: Option<String>,
    pub mood: Option<String>,
    pub is_deleted: bool,
    pub is_encrypted: bool,
    pub tags: Vec<TagBrief>,
    pub media_count: i64,
    pub has_recording: bool,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub location_name: Option<String>,
    pub template_id: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct EntryResponse {
    pub id: i64,
    pub entry_date: String,
    pub title: Option<String>,
    pub body: String,
    pub summary: Option<String>,
    pub mood: Option<String>,
    pub is_deleted: bool,
    pub is_encrypted: bool,
    pub tags: Vec<TagBrief>,
    pub events: Vec<serde_json::Value>,
    pub media_count: i64,
    pub has_recording: bool,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub location_name: Option<String>,
    pub template_id: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TrashItemResponse {
    pub id: i64,
    pub entry_date: String,
    pub title: Option<String>,
    pub body_snippet: String,
    pub mood: Option<String>,
    pub is_encrypted: bool,
    pub tags: Vec<TagBrief>,
    pub media_count: i64,
    pub has_recording: bool,
    pub deleted_at: String,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct EntryListResponse {
    pub items: Vec<EntryListItem>,
    pub total: i64,
    pub offset: i64,
    pub limit: i64,
}

#[derive(Debug, Serialize)]
pub struct TrashListResponse {
    pub items: Vec<TrashItemResponse>,
    pub total: i64,
    pub offset: i64,
    pub limit: i64,
}

#[derive(Debug, Deserialize)]
pub struct EntryCreate {
    pub entry_date: String,
    pub title: Option<String>,
    #[serde(default)]
    pub body: String,
    pub mood: Option<String>,
    #[serde(default)]
    pub tag_ids: Vec<i64>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub template_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct EntryUpdate {
    pub title: Option<String>,
    pub body: Option<String>,
    pub mood: Option<String>,
    pub tag_ids: Option<Vec<i64>>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CalendarEntryResponse {
    pub id: i64,
    pub entry_date: String,
    pub title: Option<String>,
    pub mood: Option<String>,
    pub is_encrypted: bool,
    pub word_count: i64,
    pub tags: Vec<TagBrief>,
}

#[derive(Debug, Serialize)]
pub struct JournalStatsResponse {
    pub total_entries: i64,
    pub total_words: i64,
    pub current_streak: i64,
    pub longest_streak: i64,
    pub weekly: Vec<WeeklyCount>,
    pub moods: Vec<MoodCount>,
    pub media: Vec<MediaTypeCount>,
}

#[derive(Debug, Serialize)]
pub struct WeeklyCount {
    pub week_start: String,
    pub count: i64,
}

#[derive(Debug, Serialize)]
pub struct MoodCount {
    pub mood: String,
    pub count: i64,
}

#[derive(Debug, Serialize)]
pub struct MediaTypeCount {
    pub media_type: String,
    pub count: i64,
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct TagResponse {
    pub id: i64,
    pub name: String,
    pub parent_id: Option<i64>,
    pub children: Vec<TagBrief>,
    pub entry_count: i64,
    pub is_tracker: bool,
}

#[derive(Debug, Deserialize)]
pub struct TagCreate {
    pub name: String,
    pub parent_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct TagUpdate {
    pub name: String,
}

// ---------------------------------------------------------------------------
// Drafts (write-through capture, PRD FR-31)
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct DraftResponse {
    pub title: Option<String>,
    pub body: String,
    pub updated_at: String,
}
