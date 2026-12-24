// Runtime + capability flags — the mobile layout profile's switchboard.
//
// Three runtimes share one SPA (PRD §8 "layout profile, not a fork"):
//   web     — browser app, relative-URL API (Vite proxy / served by backend)
//   desktop — the former Tauri v2 Linux shell (removed from the repo; no
//             shipping build resolves to it — its gated branches are legacy)
//   mobile  — Tauri v2 Android shell, on-device store via invoke() (no HTTP)
//
// `VITE_APP_PLATFORM` is stamped by the shell's beforeBuildCommand
// (mobile/scripts/build-frontend.sh sets it to "mobile"); the UA fallback
// covers `npm run dev` served into a device/emulator shell.

type Runtime = 'web' | 'desktop' | 'mobile'

const isTauri = '__TAURI_INTERNALS__' in window

const runtime: Runtime =
  (import.meta.env.VITE_APP_PLATFORM as Runtime | undefined) ??
  (isTauri && /Android/i.test(navigator.userAgent)
    ? 'mobile'
    : isTauri
      ? 'desktop'
      : 'web')

export const isMobile = runtime === 'mobile'
export const isDesktop = runtime === 'desktop'

/** Feature gates per PRD non-goals N1–N4 + FR-35. Desktop-only capabilities
 *  are marked false on mobile so the UI hides them (never silently 500s). */
export interface Capabilities {
  /** AI assistant (Ollama/cloud) — N1. */
  ai: boolean
  /** On-device OCR — N2. */
  ocr: boolean
  /** Server-side web-page clipping into notes (needs the FastAPI backend). */
  webClip: boolean
  /** Export/import flows (native path streaming) — FR-35. */
  exportImport: boolean
  /** Cloud backup management — N4. */
  cloudBackup: boolean
  /** Desktop shell paths (saveUrlAs/uploadFileAs + file pickers). */
  shellPaths: boolean
  /** Background-job polling (import/backup jobs) — desktop-only flows. */
  jobsPolling: boolean
  /** E2E-encrypted sync to the paired desktop (P4). */
  sync: boolean
  /** App lock (passcode/biometric). */
  appLock: boolean
  /** Update check hits github.com — forbidden on mobile by FR-29. */
  updateCheck: boolean
  /** The desktop's sidecar health banner. */
  healthBanner: boolean
  /** Tag manager (merge / bulk cleanup / note #hashtag rewrite) — backend-only. */
  tagManager: boolean
  /** "Take photo" captures through the backend (ffmpeg) instead of the
   *  webview: WebKitGTK's getUserMedia stalls after the first frame. */
  nativeCamera: boolean
}

const DESKTOP_CAPS: Capabilities = {
  ai: true,
  ocr: true,
  webClip: true,
  exportImport: true,
  cloudBackup: true,
  shellPaths: true,
  jobsPolling: true,
  sync: false, // desktop participates in sync via the P4 LAN listener
  appLock: false,
  updateCheck: true,
  healthBanner: true,
  tagManager: true,
  nativeCamera: true,
}

const MOBILE_CAPS: Capabilities = {
  ai: false,
  ocr: false,
  webClip: false,
  exportImport: false,
  cloudBackup: false,
  shellPaths: false,
  jobsPolling: false,
  sync: true,
  appLock: true,
  updateCheck: false,
  healthBanner: false,
  tagManager: false,
  nativeCamera: false,
}

export const caps: Capabilities =
  runtime === 'mobile'
    ? MOBILE_CAPS
    : runtime === 'desktop'
      ? DESKTOP_CAPS
      : // Web app: like desktop minus the native shell paths.
        { ...DESKTOP_CAPS, shellPaths: false, healthBanner: false, nativeCamera: false }

/** Media URL resolver: on mobile, media lives behind the Rust `media://`
 *  streaming protocol (P2); elsewhere it's backend HTTP endpoints. */
export function urlOr(mobileUrl: string, desktopUrl: string): string {
  return isMobile ? mobileUrl : desktopUrl
}
