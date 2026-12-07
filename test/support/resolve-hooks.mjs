/**
 * Redirects the browser-form client imports DeciLoop's browser half makes to
 * the Node shims that evaluate the same modules, so tests exercise the real
 * implementations instead of fakes. The shim's own import of the barrel is
 * exempt, or the redirection would loop back into the awaiting shim.
 */
const MAP = new Map([
  ['@deepseek-ai/dsh-client-ui-primitives', new URL('./primitives-shim.mjs', import.meta.url)],
])
/** Modules whose own imports must reach the real packages. */
const EXEMPT = [new URL('./primitives-shim.mjs', import.meta.url).href, new URL('./browser-modules.ts', import.meta.url).href]

export async function resolve(specifier, context, nextResolve) {
  const target = MAP.get(specifier)
  if (target !== undefined && !EXEMPT.includes(context.parentURL ?? '')) {
    return { url: target.href, shortCircuit: true }
  }
  return nextResolve(specifier, context)
}

/**
 * The 0.2.2 primitives package ships plain CSS-module imports; Node has no
 * loader for them, so every class is served as its own name for the tests.
 */
export async function load(url, context, nextLoad) {
  if (url.endsWith('.css')) {
    return {
      format: 'module',
      shortCircuit: true,
      source: 'export default new Proxy({}, { get: (_target, key) => typeof key === "string" ? key : undefined });',
    }
  }
  return nextLoad(url, context)
}
