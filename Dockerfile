# ── Stage 1: Build frontend ──
FROM node:22-slim AS frontend-build
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
# src/utils/changelogText.ts imports the repo-root CHANGELOG.md with a ?raw
# import (inlined into the bundle at build time) — three levels up from
# src/utils, i.e. the parent of the frontend root. Copy
# it to that spot in the stage or the vite build fails with
# UNRESOLVED_IMPORT (the full-repo CI checkout has it; the Docker context
# never did).
COPY CHANGELOG.md /app/CHANGELOG.md
COPY frontend/ ./
RUN npm run build

# ── Stage 2: Production image ──
# Debian slim, not alpine: pysqlite3-binary (and the pillow/cryptography
# wheels) ship manylinux wheels only — on musl the
# frozen uv export has no wheels to resolve against and the build fails.
# The image is ~80 MB larger; correctness beats size for an optional
# self-host path.
FROM python:3.11-slim

WORKDIR /app

# Install Python deps from the committed uv.lock (frozen export — same command
# the .deb path uses), NOT a fresh resolution of pyproject.toml floors.
# No extras: ocr/tts/image deps are already core, and the `voice` extra
# (numpy + sounddevice + soundfile, backend microphone capture) is left out —
# a container has no host microphone, so it could never record anyway; /start
# answers 503 with a clear message instead.
# uv (pinned — a floating tag would make builds non-reproducible) is
# bind-mounted for this one step rather than copied in, and the install runs
# with --no-cache: neither the ~40 MB uv binary nor uv's wheel cache is needed
# at runtime, so neither ends up in the image.
COPY backend/pyproject.toml backend/uv.lock backend/.python-version ./
RUN --mount=from=ghcr.io/astral-sh/uv:0.13.1,source=/uv,target=/usr/local/bin/uv \
    uv export --frozen --no-dev --no-emit-project --no-hashes \
      --format requirements-txt -o requirements.txt \
 && uv pip install --system --no-cache -r requirements.txt \
 && rm requirements.txt

# Copy backend code
COPY backend/ ./backend/

# Copy built frontend
COPY --from=frontend-build /app/frontend/dist ./frontend/dist

# Copy assets
COPY assets/ ./assets/

WORKDIR /app/backend

# All durable state (SQLite DB + media + TTS cache) lives under DATA_DIR —
# mounting this one directory preserves everything across container
# replacement. DATABASE_URL/MEDIA_DIR derive from DATA_DIR when unset.
ENV APP_ENV=production
ENV DATA_DIR=/app/backend/data
RUN mkdir -p /app/backend/data
VOLUME ["/app/backend/data"]

# Bind 0.0.0.0 *inside* the container — required so the host port-forward in
# docker-compose.yml can reach the app. Host-side exposure is gated by the
# compose `ports:` mapping (bound to 127.0.0.1 by default). Do NOT widen that
# mapping without an authenticated reverse proxy in front. LIFELOGR_IN_CONTAINER
# tells validate_production this bind is the documented image exception, and the
# CMD passes BIND_HOST through so validation sees the REAL bind, not the default.
ENV LIFELOGR_IN_CONTAINER=1
EXPOSE 8000

# /health is the fast liveness path; APP_ENV=production keeps the boot-time
# bind-host validation enabled. DATA_DIR (set below) marks a managed local run:
# a stable SECRET_KEY is auto-generated into the data dir unless backend/.env
# provides one. The probe uses python itself — the slim image ships neither
# wget nor curl (alpine's busybox provided wget; the base switch lost it).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=4)"

CMD ["sh", "-c", "uvicorn app.main:app --host \"${BIND_HOST:-0.0.0.0}\" --port \"${BIND_PORT:-8000}\" --workers 1"]
