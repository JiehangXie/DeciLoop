/**
 * Builds the two halves of the bundle into dist/:
 *
 * - index.js, the Host plugin as an ES module. The Harness's own packages and
 *   zod stay external: at run time they resolve to the installation's copies.
 * - client.js, the browser plugin in the closure-factory form the Client
 *   module loader consumes. React and the Harness Client packages the plugin
 *   declares in `dsh.client.inject` stay external and come from the module
 *   table the loader builds from that declaration; nothing else may be
 *   required there.
 *
 * Run with `npm run build` from the package directory.
 */
import { build } from 'esbuild'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

/** Module specifiers the web loader's baseline table provides to every client plugin. */
const BASELINE = [
  'react',
  'react/jsx-runtime',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-primitives',
]
/** Additional specifiers this bundle declares in `dsh.client.external`. */
const EXTERNALS = manifest.dsh.client.external ?? []
/** Prefix of the Harness packages the browser bundle must never inline. */
const INJECTED_PREFIX = '@deepseek-ai/'

/** Whether a required specifier comes from the loader's table. */
function served(name) {
  return BASELINE.includes(name) || EXTERNALS.includes(name)
}

await rm(dist, { recursive: true, force: true })
await mkdir(dist, { recursive: true })

await build({
  entryPoints: [join(root, 'src/index.ts')],
  outfile: join(dist, 'index.js'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  // The Harness's own packages and zod resolve from the running installation.
  external: ['@deepseek-ai/*', 'zod', 'node:*'],
  legalComments: 'none',
  logLevel: 'warning',
})

await build({
  entryPoints: [join(root, 'src/client/index.ts')],
  outfile: join(dist, 'client.js'),
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  external: [...BASELINE.filter(name => name.startsWith('react')), `${INJECTED_PREFIX}*`],
  minify: true,
  legalComments: 'none',
  logLevel: 'warning',
  // The shape the deployment's Client build emits: a factory that receives the loader's require.
  banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(manifest.name)}, factory: (require) => {\nvar module = { exports: {} }; var exports = module.exports;` },
  footer: { js: 'return module.exports; } });' },
})

// Guards on the artifact: a bundle that violates either fails to load in the page, with little to go on.
const client = await readFile(join(dist, 'client.js'), 'utf8')
const required = [...client.matchAll(/require\((["'])([^"']+)\1\)/g)].map(match => match[2])
const stray = required.filter(name => !served(name))
if (stray.length > 0) throw new Error(`dist/client.js requires modules outside the loader's table: ${stray.join(', ')}`)
// The injected packages may only appear as require() targets, never as inlined code.
const mentions = client.split(/require\((["'])([^"']+)\1\)/).filter((_, index) => index % 3 === 0).join('')
if (mentions.includes(INJECTED_PREFIX)) throw new Error('dist/client.js mentions a Harness package outside a require; the browser bundle must stay free of them')

await writeFile(join(dist, 'build.json'), `${JSON.stringify({ name: manifest.name, version: manifest.version, builtAt: new Date().toISOString() }, null, 2)}\n`)
console.log(`built ${manifest.name}@${manifest.version}: dist/index.js, dist/client.js (${(client.length / 1024).toFixed(1)} kB, requires ${required.length === 0 ? 'nothing' : [...new Set(required)].join(', ')})`)
