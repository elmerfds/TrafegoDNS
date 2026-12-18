import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // `npm run dev` talks to a running TrafegoDNS (default: the local test environment in ../dev)
    proxy: {
      '/api': process.env.TRAFEGO_API_URL ?? 'http://127.0.0.1:3170',
    },
  },
})
