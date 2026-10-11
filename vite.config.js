import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const apiTarget = process.env.VITE_API_TARGET || 'http://localhost:3000'

const productionOriginFallback = {
  name: 'production-origin-fallback',
  apply: 'build',
  renderChunk(code) {
    const hardened = code.replaceAll('http://localhost', 'https://specialfindslb.com')
    return hardened === code ? null : { code: hardened, map: null }
  },
}

// https://vite.dev/config/
export default defineConfig({
  // React Router carries a localhost URL used only when no browser location exists. Replace that
  // unreachable browser fallback so the published production bundle contains no localhost target.
  plugins: [react(), productionOriginFallback],
  build: {
    sourcemap: false,
  },
  // .env belongs to the API (it sets NODE_ENV=development). Vite must not read it, or `vite build`
  // emits a development bundle; the frontend needs no env values of its own.
  envDir: false,
  server: {
    proxy: {
      // ws: the Admin realtime socket upgrades through the same /api proxy.
      '/api': { target: apiTarget, ws: true },
      '/media': apiTarget,
    },
  },
})
