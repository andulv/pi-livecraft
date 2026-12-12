import { execFileSync } from 'node:child_process'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const backendPort = process.env.PI_LIVECRAFT_BACKEND_PORT ?? '43121'
const frontendPort = process.env.PI_LIVECRAFT_FRONTEND_PORT ?? '5173'

// Stamp the bundle, not the backend: an open page may outlive several deployments.
function revision(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1500,
    })
      .trim()
  } catch {
    return 'unknown'
  }
}
export default defineConfig(({ command }) => ({
  define: {
    __LIVECRAFT_REVISION__: JSON.stringify(revision()),
    __LIVECRAFT_BUILD__: JSON.stringify(command === 'build' ? 'production' : 'development'),
  },
  plugins: [react()],
  server: {
    // Pinned: the backend's request guard allows exactly this origin, so a silently
    // shifted port would surface as 403s far from the cause.
    port: Number(frontendPort),
    strictPort: true,
    // Formatters and agent file edits can replace files transiently. Wait for a stable
    // write before transforming modules so HMR cannot cache an intermediate empty file.
    watch: {
      awaitWriteFinish: {
        stabilityThreshold: 100,
        pollInterval: 20,
      },
    },
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${backendPort}`,
        ws: true,
      },
    },
  },
}))
