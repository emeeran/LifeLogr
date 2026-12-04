.PHONY: help test build-frontend check

# Mobile development targets. The pure Rust core is the default cargo
# workspace member — `make test` runs everywhere with no Android toolchain;
# the shell crate builds only under `cargo tauri android build` (B4).

help:
	@echo "mobile targets:"
	@echo "  test            cargo test for the core (host — no Android SDK needed)"
	@echo "  build-frontend  build the SPA with VITE_APP_PLATFORM=mobile"
	@echo "  check           fmt + clippy for the core"

test:
	cd src-tauri && cargo test

check:
	cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings

build-frontend:
	bash scripts/build-frontend.sh
