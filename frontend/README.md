# LifeSuvadi — frontend

The Vue 3 + TypeScript + Vite SPA for **LifeSuvadi**, a versatile, local-first
journaling, notes, and task app for Linux.

## Development

```bash
npm ci
npm run dev      # http://localhost:5173 — proxies /api to the backend
```

The Vite dev server proxies `/api` and `/health` to
`http://localhost:${VITE_BACKEND_PORT}` (default `8000`). Run the backend with
`make run` from the repository root.

## Checks

```bash
npm run lint      # ESLint (src + tests)
npm test          # Vitest unit/component tests
npm run build     # vue-tsc -b + production build
npm run test:e2e  # Playwright (needs the dev server + backend)
```

`make check` at the repository root runs the full pre-push gate.

## Documentation

- [Developer Handbook](../docs/DEVELOPER_HANDBOOK.md) — setup, tours, recipes.
- [Architecture](../docs/ARCHITECTURE.md) — backend/frontend design.
- [User Manual](../docs/manual/USER_MANUAL.md) — behaviour reference.
