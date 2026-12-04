//! Route-manifest contract test (plan §8): `mobile/route-manifest.json` is
//! the shared command inventory. The Rust registry and the manifest must
//! stay in lockstep in BOTH directions — a command without a manifest row
//! is invisible to the SPA's route table; a manifest row without a command
//! is a 404-in-waiting. The vitest-side check (same file, asserts against
//! `api/mobile/router.ts`) lands with Phase C's route-table extension.

use std::collections::BTreeSet;

const MANIFEST: &str = include_str!("../../../route-manifest.json");

#[test]
fn manifest_and_registry_are_in_lockstep() {
    let manifest: Vec<serde_json::Value> =
        serde_json::from_str(MANIFEST).expect("route-manifest.json must be valid JSON");
    let manifest_commands: BTreeSet<String> = manifest
        .iter()
        .map(|row| {
            assert!(row["command"].is_string(), "every row needs a command name");
            assert!(row["method"].is_string(), "every row needs an HTTP method");
            assert!(row["path"].is_string(), "every row needs a REST path");
            row["command"]
                .as_str()
                .expect("command is a string")
                .to_owned()
        })
        .collect();

    let mut registry: BTreeSet<String> = lifelogr_mobile_core::commands::COMMANDS
        .iter()
        .map(|c| c.to_string())
        .collect();
    // Phase E: the sync command surface is a second registry over the same
    // manifest (transport-injected, dispatched through sync::dispatch).
    registry.extend(
        lifelogr_mobile_core::sync::COMMANDS
            .iter()
            .map(|c| c.to_string()),
    );

    assert_eq!(
        manifest_commands, registry,
        "mobile/route-manifest.json and the command registries (commands::COMMANDS + \
         sync::COMMANDS) drifted — reconcile them in the same change (the plan's CI \
         drift-check contract)"
    );
}
