//! Desktop-development entry point. The Android build uses the library's
//! mobile entry point (`src/lib.rs`); this keeps `cargo run` working on a
//! host for shell debugging.

fn main() {
    lifelogr_mobile::run()
}
