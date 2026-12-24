import path from 'node:path'
import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

import { grootAliases } from './vite.groot.ts'

// React resolves its production build under NODE_ENV=production, which has no
// act(). Pin the test env before any module is transformed.
process.env.NODE_ENV = 'test'

export default defineConfig({
  plugins: [react()],
  resolve: { alias: grootAliases(path.dirname(fileURLToPath(import.meta.url))) },
  test: {
    environment: 'happy-dom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/test/storageShim.ts', 'src/test/setup.ts'],
  },
})
