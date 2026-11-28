#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Daily use runs the production build: it does about a quarter of the development build's
// main-thread work, and edits to this checkout neither reload its tabs nor restart its backend.
// `--dev` runs the development servers with hot reloading instead.
const development = process.argv.slice(2).includes('--dev')
const script = development ? 'dev' : 'start'
const port = development
  ? process.env.PI_LIVECRAFT_FRONTEND_PORT ?? '5173'
  : process.env.PI_LIVECRAFT_BACKEND_PORT ?? '43121'
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm'

console.log(
  `Starting Livecraft (${
    development ? 'development' : 'production'
  } build) at http://127.0.0.1:${port}`,
)
const child = spawn(npmCommand, ['run', script], {
  cwd: projectRoot,
  shell: false,
  stdio: 'inherit',
})

child.once('error', (error) => {
  console.error(`Could not start npm run ${script}: ${error.message}`)
  process.exitCode = 1
})

child.once('close', (code) => {
  if (code !== null) process.exitCode = code
})
