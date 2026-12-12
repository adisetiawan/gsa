import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

const api = process.env.API_URL ?? 'http://localhost:3000'

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    port: 5173,
    proxy: { '/api': api, '/manifest.webmanifest': api, '/uploads': api },
  },
  // The API container serves the built SPA (see apps/api/src/spa.ts).
  build: { outDir: '../api/public', emptyOutDir: true },
  test: { environment: 'happy-dom' },
})
