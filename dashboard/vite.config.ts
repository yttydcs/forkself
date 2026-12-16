import path from 'node:path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vitest/config'
import { loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const key = env.FORKSELF_CONTROLLER_URL !== undefined ? 'FORKSELF_CONTROLLER_URL' : 'AI_BUILDER_CONTROLLER_URL'
  const value = env[key]?.trim()
  let target: string | undefined
  if (value) {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error(key + ' must be an HTTP(S) root origin without credentials, path, query or fragment.')
    }
    target = url.origin
  }
  const proxy = target
    ? {
        '/api': { target, changeOrigin: false, ws: true },
        '/dav': { target, changeOrigin: false },
        '/mirrors': { target, changeOrigin: false },
      }
    : undefined
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    server: { port: 24002, host: '127.0.0.1', proxy, cors: false },
    preview: { proxy, cors: false },
    test: { environment: 'jsdom', setupFiles: ['./src/test-setup.ts'] },
  }
})
