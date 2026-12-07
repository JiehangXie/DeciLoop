/**
 * Loads the Harness's official client packages under Node, for tests.
 *
 * A package whose exports map has a `./client` subpath ships the browser
 * module loader's factory form there; one entry file registers several
 * modules — the package's exports (the registration without a `chunk`) plus
 * per-chunk factories its code requires by relative name. The stub imports
 * every entry first, then serves a require the way the browser loader does:
 * a bare name that names a loaded package evaluates that package's exports,
 * a relative name resolves to the chunk registration of the same package, and
 * anything else comes from this project's node_modules.
 *
 * A package without the subpath (the store engine, a baseline module the web
 * app pre-bundles) has only its plain ESM node entry; it is imported directly
 * and served to factories under its bare name.
 */
import { createRequire } from 'node:module'
import { join } from 'node:path'

const nodeRequire = createRequire(join(process.cwd(), 'noop.cjs'))

/** One loader registration as an entry script files it. */
interface Registration {
  readonly id: string;
  readonly chunk?: string;
  readonly factory: (require: (spec: string) => unknown) => unknown;
}

/** Every registration the imported entry scripts filed. */
const registrations: Registration[] = [];

;(globalThis as { window?: unknown }).window = {
  __ModuleLoader__: { load: (registration: Registration) => { registrations.push(registration) } },
  // The stub window answers the event surface modules probe for; nothing dispatches.
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
}

/** The least document a module-level probe needs. */
const fakeElement = (): { innerHTML: string; textContent: string } => ({ innerHTML: '', textContent: '' })
;(globalThis as { document?: unknown }).document = {
  createElement: fakeElement,
  getElementById: () => null,
  querySelector: () => null,
  addEventListener: () => {},
  removeEventListener: () => {},
}

/** Every loaded module, by package name. */
const loaded = new Map<string, unknown>();

/** Modules already evaluated from a registration, keyed by package and chunk name. */
const modules = new Map<string, unknown>();

/** The require a factory of one package receives. */
function requireOf(pkg: string): (spec: string) => unknown {
  return (spec: string) => {
    if (!spec.startsWith('.')) {
      const served = loaded.get(spec)
      if (served !== undefined) return served
      if (registrations.some(item => item.id === spec)) return evaluate(spec, undefined)
      return nodeRequire(spec)
    }
    const inner = evaluate(pkg, spec.replace(/^\.\//, ''))
    if (inner !== undefined) return inner
    throw new Error(`no registration for chunk ${spec} of ${pkg}`)
  }
}

/** Evaluate one registration of a package.
 * @param pkg - the package the registration belongs to.
 * @param chunk - the chunk name, or undefined for the exports registration.
 * @returns the module's exports.
 */
function evaluate(pkg: string, chunk: string | undefined): unknown {
  const key = `${pkg}#${chunk ?? ''}`
  const cached = modules.get(key)
  if (cached !== undefined || modules.has(key)) return cached
  const registration = registrations.find(item => item.id === pkg && item.chunk === chunk)
  if (registration === undefined) throw new Error(`no loader registration for ${key}`)
  const value = registration.factory(requireOf(pkg))
  modules.set(key, value)
  return value
}

/**
 * Import the browser halves of the named packages and evaluate their exports.
 * @param ids - package names to load, imported together because one package's
 * factory may require another's.
 * @returns the exports of each package, in the same order.
 */
export async function loadBrowserModules<T extends readonly string[]>(ids: T): Promise<{ [K in keyof T]: Record<string, unknown> }> {
  for (const id of ids) {
    let value: unknown
    try {
      await import(`${id}/client`)
      value = evaluate(id, undefined)
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('not defined by "exports"')) throw error
      // No loader-form artifact: the plain module entry is the same code.
      value = await import(id)
    }
    loaded.set(id, value)
  }
  return ids.map(id => loaded.get(id) as Record<string, unknown>) as { [K in keyof T]: Record<string, unknown> }
}
