// Prevents an additional console window on Windows in release; harmless on
// Android where the lib entry point is what runs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    lifelogr_mobile_lib::run()
}
