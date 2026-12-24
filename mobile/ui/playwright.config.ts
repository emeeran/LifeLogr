import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests',
  retries: 1,
  timeout: 15000,
  use: {
    baseURL: 'http://127.0.0.1:5173',
    screenshot: 'on',
    trace: 'on-first-retry',
    // Playwright's browser downloader refuses unsupported host distros (e.g.
    // ubuntu26.04); fall back to the system Chrome when one is available.
    channel: process.env.PLAYWRIGHT_CHANNEL,
  },
  // The trash spec asserts on the *global* trash ("Trash is empty"), while
  // other specs soft-delete their own entries during cleanup. Run it alone,
  // after everything else, so a parallel worker can't drop an entry into the
  // trash mid-assertion.
  projects: [
    { name: 'app', testIgnore: /trash-and-shell\.spec\.ts/ },
    { name: 'trash', testMatch: /trash-and-shell\.spec\.ts/, dependencies: ['app'] },
  ],
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 5173',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: true,
    timeout: 120000,
  },
})
