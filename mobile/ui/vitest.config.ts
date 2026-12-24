import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

// Vite resolves dependency entry points using NODE_ENV at transform time. If
// the shell exports NODE_ENV=production, `vue` resolves to its production
// bundle, which compiles out the devtools emit hook @vue/test-utils uses to
// record events — every `emitted()` assertion then fails. Pin the test env
// before any test module is transformed (test.env alone runs too late).
process.env.NODE_ENV = 'test'

// Unit tests for pure frontend helpers plus component mount smoke tests. The
// e2e suite (Playwright) covers the critical app flows; vitest covers small
// pure functions and setup-order regressions that don't need a running
// backend. happy-dom provides `window` for modules that read it at import
// time (e.g. the Tauri detection in api/client); the vue plugin lets tests
// import .vue single-file components. The storage shim backstops happy-dom on
// Node versions where its localStorage registration is missing (see
// src/test/storageShim.ts).
export default defineConfig({
  plugins: [vue()],
  test: {
    environment: 'happy-dom',
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/test/storageShim.ts'],
  },
})
