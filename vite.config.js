import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { buildTarget, renderHeaders } from './cloudflare/headers.js'

const apiTarget = process.env.VITE_API_TARGET || 'http://localhost:3000'

// `vite build` builds production and `vite build --mode staging` builds staging, each from its own
// wrangler.jsonc variables (no fallback). It emits that environment's Cloudflare _headers and replaces React
// Router's localhost URL, used only when no browser location exists, with the environment's own origin.
function deploymentTarget() {
  let target
  return {
    name: 'deployment-target',
    apply: 'build',
    // Every build is a production bundle. envDir: false keeps Vite from reading .env, but Wrangler loads .env into
    // the environment of the build command it runs, and Vite takes that NODE_ENV=development over the mode: every
    // Wrangler deploy until 2026-10-25 shipped a development bundle with the dev-only components preview. This hook
    // runs before Vite reads NODE_ENV; check-dist refuses a development bundle.
    config() {
      process.env.NODE_ENV = 'production'
    },
    configResolved(config) {
      target = buildTarget(config.mode)
    },
    renderChunk(code) {
      const hardened = code.replaceAll('http://localhost', target.appOrigin)
      return hardened === code ? null : { code: hardened, map: null }
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '_headers', source: renderHeaders(target) })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), deploymentTarget()],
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
