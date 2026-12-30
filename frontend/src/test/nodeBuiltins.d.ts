// Ambient types for the node builtins used by vitest-only tests. The app
// tsconfig is DOM-only (no node types) but vitest tests live under src/ and
// run in Node; declaring just the functions we use keeps the app's global
// surface clean without a full @types/node opt-in. Keep this minimal —
// add a function here only when a test genuinely needs it.
declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readFileSync(path: string, encoding: 'utf-8' | 'latin1'): string
}

declare module 'node:process' {
  export function cwd(): string
}
