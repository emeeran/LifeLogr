# LifeSuvadi — Release Process

> The short checklist for cutting a release, distilled from the 2026-11-20
> production-readiness audit (whose one-time report was removed from the repo
> root; the durable findings live on here). Companion to
> [ARCHITECTURE.md §9](ARCHITECTURE.md#9-build-release--ci-pipeline).

## Pre-release gate

Run everything CI runs, plus the two checks CI only partially covers:

```bash
make check          # ruff + mypy (strict) + pytest + vue-tsc + vitest + eslint
make check-version  # the seven version sources agree
make docs-check     # doc version strings match frontend/package.json
```

`docs-check` exists because a past version bump updated the version
sources but not the docs, and the gate went red after the tag. `make bump`
never edits docs — after bumping, update the version strings in
`README.md`, `docs/ARCHITECTURE.md`, and `docs/manual/*` in the same commit.

## Cutting the release

1. `make bump V=x.y.z` — never edit the seven version sources by hand.
2. Refresh the lockfiles if dependencies moved (`uv.lock`, `Cargo.lock` — both
   0.19.1 and 0.21.1 needed a follow-up lockfile-refresh commit).
3. Move the changelog's `[Unreleased]` section to `## [x.y.z] — <date>`.
   The in-app **What's New** dialog parses `CHANGELOG.md` and deliberately
   filters out `[Unreleased]`, so a section must be dated before users see it.
4. `git checkout -b release/x.y.z` — `main` is protected; branch first.
   Conventional-commit messages, no AI co-author trailers.
5. Tag only after the full CI gate is green (`git tag -a vx.y.z`, then push
   the tag): a tag can't be re-pointed cheaply. The tag starts `build.yml`,
   which builds the desktop `.deb` and the Android APK, signs the APK, smoke-tests
   the `.deb` and publishes both with `checksums.txt`. To rehearse a build
   without releasing, run the workflow by hand (`gh workflow run build.yml
   --ref <branch>`); it leaves the `.deb` and an unsigned APK as artifacts.
   `scripts/build-web-deb.sh` builds the web `.deb`, which is
   **community-supported and not released**; treat it as best-effort.
6. Set the release notes from the changelog section
   (`gh release edit vx.y.z --notes-file <file>`).

### Android signing key

Every APK must be signed with `mobile/src-tauri/lifelogr-release.keystore`
(gitignored) or phones can't update in place. Keep an offline backup: it can't be
replaced. CI signs with a copy held in two repository secrets, read only by the
`sign-android` job, which runs only on version tags:

```bash
base64 -w0 mobile/src-tauri/lifelogr-release.keystore | gh secret set ANDROID_KEYSTORE_BASE64
gh secret set ANDROID_KEYSTORE_PASSWORD < mobile/src-tauri/lifelogr-release.keystore.password
```

Without those secrets the release has no APK. Sign it by hand instead: download
the run's `android-unsigned` artifact, run `scripts/sign-apk.sh` (usage is in its
header), upload the result with `gh release upload`, and add its sha256 to
`checksums.txt`.

A release ships exactly two installers: the desktop `.deb` and the Android
APK.

## Known open items (inherited from the audit)

Deliberately not fixed, tracked here so they survive the audit file's removal:

- Web-deb port fallback off **18765** silently breaks the fixed OAuth loopback
  redirect for all four cloud providers — needs a product decision (warn vs
  refuse).
- `/health` has no explicit event-loop liveness field, so a busy-but-hung
  backend is indistinguishable from an idle one.
- Remote `http(s)` images in entry bodies leak the reader's IP to third
  parties — privacy product call, not a bug.
- Legacy v1 credential-key format is accepted forever; a forced re-encrypt on
  upgrade was declined for now.
- The Tauri shell-open allowlist accepts any `http(s)` URL, and the Rust
  `save_url_as`/`upload_file_as` commands don't CRLF-escape webview-supplied
  strings (contained: loopback, trusted callers).
- Accepted risks: the web deb ships `APP_ENV=development` (loopback-only,
  single-user); the trust-any-loopback CSRF guard covers destructive
  endpoints only.
