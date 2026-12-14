.PHONY: install build build-frontend build-backend build-sidecar clean dev setup

# Linux-only app: one triple, no platform detection.
TRIPLE  := x86_64-unknown-linux-gnu
TARGETS := deb

# Tauri resolves `externalBin` ("lifelogr-backend") relative to the src-tauri/
# directory root, appending the target triple. The sidecar MUST live at
# src-tauri/lifelogr-backend-<triple> — not under binaries/ — or the stale
# build gets bundled.
SIDECAR := src-tauri/lifelogr-backend-$(TRIPLE)
# The sidecar is a launcher: the PyInstaller backend is a one-directory tree
# (BACKEND) that ships as a Tauri resource (see tauri.conf.json), so nothing
# is unpacked into /tmp at start-up. The launcher finds the tree next to the
# installed app or through LIFELOGR_RESOURCE_DIR, which the shell passes.
LAUNCHER := scripts/lifelogr-backend.sh
BACKEND  := dist/lifelogr-backend

# ── Prerequisites ──
install:
	rustup default stable
	cd ../frontend && npm install
	cd ../backend && uv sync

# ── Development ──
dev:
	cd ../frontend && npm run dev

# ── Build steps ──
build-frontend:
	bash scripts/build-frontend.sh

build-backend:
	cd ../backend && uv run pyinstaller ../desktop/scripts/pyinstaller.spec \
	    --noconfirm \
	    --distpath ../desktop/dist \
	    --workpath ../desktop/build/pyinstaller

build-sidecar: build-backend
	cp $(LAUNCHER) $(SIDECAR)
	-chmod +x $(SIDECAR)
	@echo "Sidecar ready: $(SIDECAR) → $(BACKEND)/lifelogr-backend"

build: build-frontend build-sidecar
	cd src-tauri && cargo tauri build --bundles $(TARGETS)
	@echo ""
	@echo "Packages ready: src-tauri/target/release/bundle/"

# ── Setup (install system deps on Linux) ──
setup:
	sudo bash scripts/setup-linux.sh

# ── Clean ──
clean:
	rm -rf dist/ build/ src-tauri/target/
