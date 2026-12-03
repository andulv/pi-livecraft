import { resolveInstalledExtensions } from './resolve-installed.ts'

const [packageRoot, ...workspaces] = process.argv.slice(2)
if (!packageRoot || process.env.PI_OFFLINE !== '1')
  throw new Error('The extension catalog requires offline mode.')
const groups = await resolveInstalledExtensions(packageRoot, workspaces)
process.stdout.write(JSON.stringify(groups))
