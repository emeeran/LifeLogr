# ─── LifeSuvadi Makefile ───────────────────────────────────────────────────────
SHELL := /bin/bash
BACKEND := backend
PYTHON  := $(BACKEND)/.venv/bin/python
UV      := uv
FE      := web
# The phone app's UI (Vue, npm), embedded by the Tauri shell in mobile/.
PHONE_UI := mobile/ui

# The Go server (groot-go). groot.mk brings go-build, go-test, go-vet and the
# groot-* sync targets, plus `web` (install + build the UI), `web-dev` and
# $(PNPM). `make build` is UI + binary.
APP := lifesuvadi
include groot.mk

.PHONY: build go-check help setup test lint fe-test fe-typecheck fe-lint fe-build phone-ui-check phone-ui-build check run clean bump check-version docs-check

help:
	@echo ""
	@echo "  LifeSuvadi Commands"
	@echo "  ─────────────────────────────────────────"
	@echo "  make setup        Install / sync dependencies"
	@echo "  make test         Run backend tests"
	@echo "  make lint         Ruff + mypy (backend)"
	@echo "  make fe-test      Run web UI vitest suite"
	@echo "  make fe-typecheck Web UI typecheck"
	@echo "  make fe-lint      Web UI ESLint"
	@echo "  make fe-build     Web UI production build"
	@echo "  make phone-ui-check Phone UI (mobile/ui) typecheck, tests, lint"
	@echo "  make phone-ui-build Phone UI build, as the Android app embeds it"
	@echo "  make go-check     Vet and test the Go server"
	@echo "  make build        Build the UI, then the Go binary into bin/"
	@echo "  make check        Everything CI runs (backend + web + phone UI + Go)"
	@echo "  make run          Start dev server"
	@echo "  make bump V=x    Bump version in all 6 places"
	@echo "  make check-version  Verify all 6 version sources match"
	@echo "  make docs-check     Verify docs don't reference a stale version"
	@echo "  make clean        Remove __pycache__ and .pytest_cache"
	@echo ""

setup:
	cd $(BACKEND) && $(UV) sync --frozen
	$(PNPM) --dir $(FE) install --frozen-lockfile
	cd $(PHONE_UI) && npm ci

# The SPA catch-all tests need web/dist to exist — CI stubs a minimal
# dist in the backend job (see "Stub frontend dist for SPA tests" in
# .github/workflows/ci.yml), so mirror the exact same stub here before pytest.
# Guarded on index.html: idempotent, and a real `make fe-build` dist is never
# clobbered.
test:
	cd $(BACKEND) && \
	  if [ ! -f ../web/dist/index.html ]; then \
	    mkdir -p ../web/dist/assets; \
	    printf '<!doctype html><html></html>' > ../web/dist/index.html; \
	  fi && \
	  $(UV) run pytest tests/ -v --tb=short

lint:
	cd $(BACKEND) && $(UV) run ruff check . && $(UV) run mypy app/

fe-test:
	$(PNPM) --dir $(FE) test

fe-typecheck:
	$(PNPM) --dir $(FE) typecheck

fe-lint:
	$(PNPM) --dir $(FE) lint

fe-build:
	$(PNPM) --dir $(FE) build

phone-ui-check:
	cd $(PHONE_UI) && npx vue-tsc -b && npm test && npm run lint

phone-ui-build:
	bash mobile/scripts/build-frontend.sh

# Mirrors .github/workflows/ci.yml so `make check` is the pre-push gate.
check: lint test fe-typecheck fe-test fe-lint phone-ui-check go-check

go-check: go-vet go-test

build: fe-build go-build

run:
	cd $(BACKEND) && $(UV) run uvicorn app.main:app --reload --port 8000

clean:
	find . -type d -name "__pycache__" -exec rm -rf {} + 2>/dev/null || true
	find . -type d -name ".pytest_cache" -exec rm -rf {} + 2>/dev/null || true
	find . -type d -name ".mypy_cache"   -exec rm -rf {} + 2>/dev/null || true

bump:
	@if [ -z "$(V)" ]; then echo "Usage: make bump V=0.3.0"; exit 1; fi
	@echo "Bumping version to $(V) in 6 places..."
	@# 0. web/package.json
	sed -i 's/"version": "[0-9.]*"/"version": "$(V)"/' web/package.json
	@# 0b. mobile/ui/package.json
	sed -i 's/"version": "[0-9.]*"/"version": "$(V)"/' mobile/ui/package.json
	@# 1. backend/pyproject.toml
	sed -i 's/^version = ".*"/version = "$(V)"/' backend/pyproject.toml
	@# 2. backend/app/core/config.py (APP_VERSION)
	sed -i 's/APP_VERSION: str = "[^"]*"/APP_VERSION: str = "$(V)"/' backend/app/core/config.py
	@# 3. mobile/src-tauri/Cargo.toml
	sed -i 's/^version = "[0-9.]*"/version = "$(V)"/' mobile/src-tauri/Cargo.toml
	@# 4. mobile/src-tauri/tauri.conf.json
	sed -i 's/"version": "[0-9.]*"/"version": "$(V)"/' mobile/src-tauri/tauri.conf.json
	@# Regenerate the mobile lockfile's entry for the workspace crate.
	cd mobile && cargo update -p lifelogr-mobile --offline
	@echo "✔ Version bumped to $(V). Verify with: git diff"

check-version:
	@python3 scripts/check_version.py

# Version strings in user-facing docs must match the release version
# (web/package.json is the source of truth). Checks the three places docs
# name a version: artifact filenames (LifeSuvadi_<v>_…, lifelogr-web_<v>_…),
# doc headers (*Version <v>* / README's `v<v>` badge), and the APP_VERSION row
# in ARCHITECTURE.md's config table. Example commands in docs (e.g.
# `git tag v1.0.0`) are deliberately excluded.
DOC_FILES := README.md docs/ARCHITECTURE.md \
             docs/manual/USER_MANUAL.md docs/manual/DEPLOYMENT.md docs/manual/API_REFERENCE.md
DOC_VERSION_RE := (LifeSuvadi|lifelogr-web)_[0-9]+\.[0-9]+\.[0-9]+_|\*Version [0-9]+\.[0-9]+\.[0-9]+|^`v[0-9]+\.[0-9]+\.[0-9]+`|APP_VERSION` \| `[0-9]+\.[0-9]+\.[0-9]+

docs-check:
	@CURRENT="$$(node -p "require('./web/package.json').version" 2>/dev/null)"; \
	[ -n "$$CURRENT" ] || CURRENT="$$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' web/package.json | head -n1)"; \
	if [ -z "$$CURRENT" ]; then \
	  echo "docs-check: cannot read version from web/package.json" >&2; exit 1; fi; \
	STALE="$$(grep -hoE '$(DOC_VERSION_RE)' $(DOC_FILES) \
	  | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | sort -u | grep -vx "$$CURRENT" || true)"; \
	if [ -n "$$STALE" ]; then \
	  echo "docs-check: FAILED — docs reference a version other than $$CURRENT:"; \
	  echo "$$STALE" | sed 's/^/  /'; \
	  grep -n "$$STALE" $(DOC_FILES) | head -20 >&2 || true; \
	  exit 1; \
	fi; \
	echo "docs-check: OK — docs match version $$CURRENT"
