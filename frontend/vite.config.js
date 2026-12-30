import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

const normalizeBasePath = (value) => {
  if (!value || value === '/') return '/'
  const path = value.startsWith('/') ? value : `/${value}`
  return `${path.replace(/\/+$/, '')}/`
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    base: normalizeBasePath(env.VITE_BASE_PATH),
    plugins: [react()],
    server: { port: 5173, strictPort: true },
  }
})
