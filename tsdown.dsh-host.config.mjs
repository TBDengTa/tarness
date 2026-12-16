import { existsSync, globSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { defineConfig } from 'tsdown'
import { decoratorPlugin } from './packages/typert/generator/lib/types/tsdown-plugin.js'

/**
 * Host-library bundle pass used by the desktop runtime build.
 *
 * The repository-wide tsdown config includes every workspace package,
 * including packages that do not emit `lib/types` sources through the host
 * project (the canvas and the desktop bridge/runtime packages, which compile
 * directly to `lib/`). This config bundles the same host entries for every
 * package that actually has `lib/types` output, so the desktop build can
 * prepare the dsh CLI without compiling unrelated browser packages.
 */
const entries = ['index', 'startup', 'stdio', 'plugin']
const manifests = globSync(['vendor/*/package.json', 'vendor/im/*/package.json', 'packages/*/*/package.json'], { cwd: process.cwd() })
const packages = manifests
  .map(manifest => dirname(manifest.replaceAll('\\', '/')))
  .filter(dir => !dir.endsWith('packages/workbench/canvas'))
  .filter(dir => !dir.endsWith('packages/workbench/bridge'))
  .filter(dir => !dir.endsWith('packages/workbench/dsh-runtime'))
  .filter(dir => entries.some(name => existsSync(join(process.cwd(), dir, 'lib/types', `${name}.js`))))

export default defineConfig({
  workspace: [...packages, 'apps/cli'],
  entry: ['lib/types/{index,startup,stdio,plugin}.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
  plugins: [decoratorPlugin()],
})