import path from 'node:path'
import { fileURLToPath } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { visualizer } from 'rollup-plugin-visualizer'
import { defineConfig } from 'vite'

import { grootAliases } from './vite.groot.ts'

const root = path.dirname(fileURLToPath(import.meta.url))
const backend = `http://127.0.0.1:${process.env.VITE_BACKEND_PORT ?? 8000}`

// Bundle-composition report, gated so it never slows a normal build.
// `pnpm build:analyze` → ../local/bundle-stats.html (gitignored).
const analyze = process.env.VITE_BUNDLE_ANALYZE === '1'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    ...(analyze
      ? [
          visualizer({
            filename: path.resolve(root, '../local/bundle-stats.html'),
            open: false,
            gzipSize: true,
          }),
        ]
      : []),
  ],
  resolve: { alias: grootAliases(root) },
  server: {
    // utils/changelogRaw.ts imports the repo-root CHANGELOG.md.
    fs: { allow: [path.resolve(root, '..')] },
    proxy: {
      '/api': { target: backend, timeout: 300000 },
      '/static': backend,
      '/health': backend,
    },
  },
  build: {
    outDir: path.resolve(root, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Stable vendor libs in named chunks, so an app release keeps them cached.
          if (/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler|zustand)\//.test(id)) {
            return 'react-vendor'
          }
          if (/node_modules\/(marked|dompurify)\//.test(id)) return 'vendor-markdown'
          if (id.includes('node_modules/lucide-react/')) return 'vendor-icons'
        },
      },
    },
  },
})
