# LifeSuvadi — phone UI

The Vue 3 + TypeScript + Vite SPA inside the **LifeSuvadi** Android app. It was the
web UI until the React app in [`web/`](../../web/) replaced it there; it stays for
the phone until the native Android app replaces it.

`mobile/scripts/build-frontend.sh` builds it for the phone
(`VITE_APP_PLATFORM=mobile`); the plain commands below build its browser mode.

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

`make phone-ui-check` at the repository root runs typecheck, tests and lint;
`make check` runs the full pre-push gate.

## Documentation

- [Developer Handbook](../../docs/DEVELOPER_HANDBOOK.md) — setup, tours, recipes.
- [Architecture](../../docs/ARCHITECTURE.md) — design reference.
- [User Manual](../../docs/manual/USER_MANUAL.md) — behaviour reference.
