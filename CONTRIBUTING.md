# Contributing to LifeSuvadi

Thanks for helping build a versatile, local-first journal. This is the
short version — [docs/DEVELOPER_HANDBOOK.md](docs/DEVELOPER_HANDBOOK.md) is the
practical companion (setup, codebase tour, recipes, debugging) and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) is the deep design reference
(layout, services, data flows, gotchas).

## Development setup

```bash
make setup     # backend: uv sync --frozen · web UI: pnpm · phone UI: npm ci
```

Prerequisites: **Python 3.11+**, **Node 20+** with
**pnpm 10.28** (`npm install -g pnpm@10.28.0`), and
[`uv`](https://docs.astral.sh/uv/) — the backend is managed exclusively with
`uv` (never `pip`). To run the app locally:

```bash
make run                        # backend (uvicorn, :8000)
cd web && pnpm dev         # Vite dev server (:5173, proxies /api)
```

## Before you push — the check gate

```bash
make check      # everything CI runs: ruff + mypy (strict) + pytest
                # + typecheck + vitest + eslint for web/ and mobile/ui/, + Go
```

Two further gates CI enforces separately:

```bash
make check-version   # the six version sources agree
make docs-check      # doc version strings match web/package.json
```

## Branch & PR conventions

- `main` is protected — never commit to it directly. Branch as
  `feature/<topic>` or `fix/<topic>` and open a PR.
- Conventional-commit prefixes (`feat:`, `fix:`, `test:`, `docs:`, …).
- **No AI co-author trailers** in commit messages.
- The backend and frontend CI gates must pass to merge.

## Tests

- **Every PR includes tests** for the behaviour it adds or changes.
- Backend: pytest (`backend/tests/{unit,integration}`), mypy strict, ruff;
  coverage is gated at 78 %.
- Frontend: Vitest unit tests next to the code (`src/**/*.test.{ts,tsx}`),
  `pnpm typecheck`, and Playwright e2e (`web/tests/`). The phone's Vue UI in
  `mobile/ui/` has its own Vitest suite (`make phone-ui-check`).
- Docs count too: keep `CHANGELOG.md` and the manuals in step with behaviour
  changes, and keep version strings matching (`make docs-check`).

## Reporting security issues

Please report suspected vulnerabilities **privately** — do not open a public
GitHub issue for them. See [docs/SECURITY.md](docs/SECURITY.md) for the
contact address and what to include.
