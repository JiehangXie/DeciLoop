/**
 * The built Host artifact must expose the function-plugin shape the Loader
 * unwraps: named `name`/`inject`/`Config`/`apply` and no default export. The
 * Loader prefers `.default`, so a stray default export silently drops the
 * siblings — the failure recorded in the ACP postmortem. This test imports the
 * real artifact rather than the sources.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('the built host artifact exports the plugin shape and no default', async () => {
  // A computed specifier keeps TypeScript from resolving the bundle's types; the
  // artifact's runtime shape is exactly what this test is about.
  const artifact = new URL('../dist/index.js', import.meta.url).href
  const mod = await import(artifact) as {
    readonly name?: unknown
    readonly apply?: unknown
    readonly inject?: unknown
    readonly Config?: unknown
    readonly default?: unknown
  }
  assert.equal(mod.name, 'deciloop')
  assert.equal(typeof mod.apply, 'function')
  assert.deepEqual([...(mod.inject as readonly string[])], ['sessionProjections', 'tools', 'llm'])
  assert.ok(mod.Config !== undefined, 'the artifact carries the Config schema')
  assert.equal('default' in mod, false, 'a default export would drop inject/name for the Loader')
})
