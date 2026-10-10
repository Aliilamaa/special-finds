import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const apiTarget = process.env.VITE_API_TARGET || 'http://localhost:3000'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      // ws: the Admin realtime socket upgrades through the same /api proxy.
      '/api': { target: apiTarget, ws: true },
      '/media': apiTarget,
    },
  },
})
