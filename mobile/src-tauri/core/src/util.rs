//! Small shared utilities: the desktop's word-count definition, SQLite
//! timestamp → ISO conversion, FTS5 query sanitization, and civil-date math
//! for the stats aggregates (streaks, Monday-aligned weeks).

/// The one definition of "word" in the app — a whitespace-run count, exactly
/// Python's `str.split()` / the frontend's `text.ts` helper. Used by the
/// calendar projection and stats, and maintained on every body write.
pub fn word_count(body: Option<&str>) -> i64 {
    body.map(|b| b.split_whitespace().count() as i64)
        .unwrap_or(0)
}

/// SQLite `CURRENT_TIMESTAMP` text ("YYYY-MM-DD HH:MM:SS") → the ISO shape
/// the desktop's Pydantic responses emit ("YYYY-MM-DDTHH:MM:SS"), so the
/// SPA's `new Date(...)` formatting behaves identically on both runtimes.
pub fn iso_ts(ts: &str) -> String {
    ts.replacen(' ', "T", 1)
}

/// Quote each whitespace-separated token so any user input becomes a
/// conjunction of literal FTS5 phrase matches — the port of
/// `app/core/fts.py:sanitize_fts_query` (a literal `"` inside a token is
/// doubled per the FTS5 string-quoting rule).
pub fn sanitize_fts_query(query: &str) -> String {
    query
        .split_whitespace()
        .map(|tok| format!("\"{}\"", tok.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Parse "YYYY-MM-DD" into a day number (days since 1970-01-01), validating
/// the calendar (month 1–12, day 1–days_in_month). Returns `None` on a bad
/// shape — callers turn that into a 422.
pub fn parse_date(s: &str) -> Option<i64> {
    let mut parts = s.split('-');
    let y: i64 = parts.next()?.parse().ok()?;
    let m: i64 = parts.next()?.parse().ok()?;
    let d: i64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || !(1..=9999).contains(&y) {
        return None;
    }
    if !(1..=12).contains(&m) || d < 1 || d > days_in_month(y, m as u32) as i64 {
        return None;
    }
    Some(days_from_civil(y, m, d))
}

/// Day number → "YYYY-MM-DD" (zero-padded).
pub fn format_date(day: i64) -> String {
    let (y, m, d) = civil_from_days(day);
    format!("{y:04}-{m:02}-{d:02}")
}

/// (y, m, d) → days since epoch. Howard Hinnant's `days_from_civil`
/// (proleptic Gregorian; valid for the whole date range the app stores).
pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400; // [0, 399]
    let mp = (m + 9) % 12; // [0, 11]
    let doy = (153 * mp + 2) / 5 + d - 1; // [0, 365]
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy; // [0, 146096]
    era * 146097 + doe - 719468
}

/// days since epoch → (y, m, d). `civil_from_days`, inverse of the above.
pub fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365; // [0, 399]
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    (if m <= 2 { y + 1 } else { y }, m, d)
}

pub fn is_leap(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

pub fn days_in_month(y: i64, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap(y) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Weekday with Monday = 0 (1970-01-01 was a Thursday = 3).
pub fn weekday(day: i64) -> i64 {
    (day + 3).rem_euclid(7)
}

/// The Monday that starts `day`'s ISO week.
pub fn week_start(day: i64) -> i64 {
    day - weekday(day)
}

/// Today as a day number, from the DEVICE-LOCAL calendar day (the desktop
/// uses `date.today()`, i.e. local time — a UTC day boundary would shift
/// streaks, weekly buckets and on-this-day by hours near midnight).
pub fn today_days() -> i64 {
    // Format→parse avoids the accessor-method availability differences
    // between chrono feature sets; the format is fixed-width YYYY-MM-DD.
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    parse_date(&today).expect("chrono formats a valid calendar date")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_round_trip() {
        for day in [-1000, 0, 1, 19_000, 20_000, 100_000] {
            let (y, m, d) = civil_from_days(day);
            assert_eq!(days_from_civil(y, m, d), day);
        }
    }

    #[test]
    fn known_dates() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(format_date(days_from_civil(2026, 12, 4)), "2026-12-04");
        // 2026-12-04 is a Friday → weekday 4, week starts Mon 2026-11-30.
        assert_eq!(weekday(days_from_civil(2026, 12, 4)), 4);
        assert_eq!(
            format_date(week_start(days_from_civil(2026, 12, 4))),
            "2026-11-30"
        );
    }

    #[test]
    fn date_validation() {
        assert!(parse_date("2026-12-04").is_some());
        assert!(parse_date("2026-02-29").is_none()); // not a leap year
        assert!(parse_date("2024-02-29").is_some());
        assert!(parse_date("2026-13-01").is_none());
        assert!(parse_date("not-a-date").is_none());
        assert!(parse_date("2026-12-04-05").is_none());
    }

    #[test]
    fn word_count_matches_python_split() {
        assert_eq!(word_count(None), 0);
        assert_eq!(word_count(Some("")), 0);
        assert_eq!(word_count(Some("  one   two three ")), 3);
    }

    #[test]
    fn fts_sanitizing_quotes_tokens() {
        assert_eq!(sanitize_fts_query("chai OR (x)"), r#""chai" "OR" "(x)""#);
        assert_eq!(sanitize_fts_query(r#"a"b"#), r#""a""b""#);
        assert_eq!(sanitize_fts_query(""), "");
    }
}
