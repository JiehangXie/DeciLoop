/**
 * Schema-guided argument reconciliation for tools called through the router.
 *
 * A main model that sees only argument names can still hand them over in the
 * wrong shape: a plural key for a singular property, a natural-language key
 * for the one argument a tool requires, a scalar where the schema wants an
 * array, or the whole object as a JSON string. Repairing that from the tool's
 * own JSON Schema keeps every tool — including MCP tools this plugin has never
 * seen — callable without a per-tool argument table here.
 * @module deciloop/host/tool-args
 */

/** A plain JSON object, or undefined for anything else. */
export function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** Parse a JSON object string; undefined when the text is not one. */
function parseObject(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{')) return undefined
  try {
    return recordOf(JSON.parse(trimmed))
  } catch {
    return undefined
  }
}

/** A key reduced to its letters and digits, so separators and casing do not distinguish names. */
function canonicalKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/gu, '')
}

/** Singular and plural forms of a key, used only to match two declared names. */
function inflections(name: string): readonly string[] {
  if (name.endsWith('ies') && name.length > 3) return [name, `${name.slice(0, -3)}y`]
  if (name.endsWith('es') && name.length > 2) return [name, name.slice(0, -2)]
  if (name.endsWith('s') && name.length > 1) return [name, name.slice(0, -1)]
  return [name, `${name}s`]
}

/** Whether two different spellings plausibly name the same property. */
function sameProperty(left: string, right: string): boolean {
  const leftForms = inflections(canonicalKey(left))
  const rightForms = new Set(inflections(canonicalKey(right)))
  return leftForms.some(form => rightForms.has(form))
}

/** A compact type name for one argument schema. */
function typeHint(schema: unknown): string {
  const node = recordOf(schema)
  if (node === undefined) return 'any'
  if (Array.isArray(node.enum)) return node.enum.map(String).join('|')
  const type = node.type
  if (type === 'array') {
    const items = recordOf(node.items)
    return `array<${typeof items?.type === 'string' ? items.type : 'any'}>`
  }
  return typeof type === 'string' ? type : 'any'
}

/**
 * Argument names a tool accepts, with `*` marking a required one. The main
 * model reaches tools only through this router, so a list result must carry
 * enough shape to call one without guessing its argument names.
 */
export function parameterHint(parameters: Record<string, unknown>): string {
  const properties = recordOf(parameters.properties)
  if (properties === undefined || Object.keys(properties).length === 0) return ''
  const required = new Set(Array.isArray(parameters.required)
    ? parameters.required.filter((name): name is string => typeof name === 'string')
    : [])
  return Object.entries(properties)
    // Required names come first so a budgeted hint that is truncated never
    // hides the arguments a call cannot omit.
    .sort(([left], [right]) => Number(required.has(right)) - Number(required.has(left)))
    .map(([name, schema]) => `${name}${required.has(name) ? '*' : ''}:${typeHint(schema)}`)
    .join(', ')
}

/** Levenshtein distance between two short option names. */
function editDistance(left: string, right: string): number {
  if (left === right) return 0
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row]
    for (let column = 1; column <= right.length; column += 1) {
      const substitution = previous[column - 1]! + (left[row - 1] === right[column - 1] ? 0 : 1)
      current[column] = Math.min(previous[column]! + 1, current[column - 1]! + 1, substitution)
    }
    previous.splice(0, previous.length, ...current)
  }
  return previous[right.length]!
}

/**
 * Option names a schema declares as `enum`, or names in its description
 * ("One of 1m 5m ... (default 1d)", "valid: a, b"). A tool that validates a
 * closed vocabulary in its body often publishes the same list only in prose;
 * reading it here keeps that vocabulary usable without a per-tool table.
 */
function choicesOf(node: Record<string, unknown>): readonly string[] {
  if (Array.isArray(node.enum)) return node.enum.map(String)
  const description = typeof node.description === 'string' ? node.description : ''
  if (description === '') return []
  const match = /one of\s*(?:the following\s*)?[:：]?\s*([^().;]+)/iu.exec(description)
    ?? /valid(?: values)?\s*[:：]\s*([^();\n]+)/iu.exec(description)
  if (match === null) return []
  // A prose lead-in ("one of the supported modes: fast slow") keeps only the
  // list after its last colon.
  const listed = match[1]!
  const tail = listed.includes(':') ? listed.slice(listed.lastIndexOf(':') + 1) : listed
  return tail.split(/[\s,|/]+/u).filter(token => token !== '' && token !== '...')
}

/** The nearest declared option for a mistyped value, when the choice is unambiguous. */
function nearestChoice(choices: readonly string[], value: string): string | undefined {
  if (choices.includes(value)) return undefined
  const insensitive = choices.filter(choice => choice.toLowerCase() === value.toLowerCase())
  if (insensitive.length === 1) return insensitive[0]
  let best: string | undefined
  let distance = Number.POSITIVE_INFINITY
  let ambiguous = false
  for (const choice of choices) {
    const candidate = editDistance(value, choice)
    if (candidate < distance) {
      best = choice
      distance = candidate
      ambiguous = false
    } else if (candidate === distance) {
      ambiguous = true
    }
  }
  // `1wk` is one edit from `1w`; a wholly unrelated token is no suggestion.
  return best !== undefined && !ambiguous && distance <= Math.max(1, Math.floor(value.length / 3))
    ? best
    : undefined
}

/** Whether a value can satisfy a property schema without further guessing. */
function acceptsValue(schema: unknown, value: unknown): boolean {
  const node = recordOf(schema)
  if (node === undefined || value === undefined || value === null) return true
  const type = node.type
  if (type === 'array') return Array.isArray(value) || acceptsValue(node.items, value)
  if (type === 'object') return recordOf(value) !== undefined || (typeof value === 'string' && parseObject(value) !== undefined)
  if (type === 'string') return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || (Array.isArray(value) && value.length === 1)
  if (type === 'integer' || type === 'number') return typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))
  if (type === 'boolean') return typeof value === 'boolean' || value === 'true' || value === 'false'
  return true
}

/** Coerce one value to the shape its schema declares, without inventing content. */
function coerce(schema: unknown, value: unknown): unknown {
  const node = recordOf(schema)
  if (node === undefined || value === undefined) return value
  const choices = choicesOf(node)
  if (choices.length > 0 && typeof value === 'string') {
    const nearest = nearestChoice(choices, value)
    if (nearest !== undefined) return nearest
  }
  const type = node.type
  if (type === 'array') {
    if (Array.isArray(value)) {
      const items = node.items
      return items === undefined ? value : value.map(item => coerce(items, item))
    }
    return value === null ? value : [coerce(node.items, value)]
  }
  // A decoder may hand a single value through an array; unwrap it when the
  // property itself is scalar.
  if (Array.isArray(value) && value.length === 1 && typeof type === 'string') {
    return coerce(node, value[0])
  }
  if (type === 'object') {
    const record = typeof value === 'string' ? parseObject(value) : recordOf(value)
    return record === undefined ? value : reconcileObject(node, record)
  }
  if (type === 'string' && typeof value !== 'string') {
    return typeof value === 'number' || typeof value === 'boolean' ? String(value) : value
  }
  if (type === 'string') return value
  if ((type === 'integer' || type === 'number') && typeof value === 'string') {
    const trimmed = value.trim()
    const numeric = Number(trimmed)
    if (trimmed !== '' && Number.isFinite(numeric)) return numeric
  }
  if (type === 'boolean' && typeof value === 'string') {
    if (value === 'true') return true
    if (value === 'false') return false
  }
  return value
}

/** Reconcile one object against an object schema: rename near-misses, then fill one unambiguous gap. */
function reconcileObject(schema: Record<string, unknown>, input: Record<string, unknown>): Record<string, unknown> {
  const properties = recordOf(schema.properties) ?? {}
  const declared = Object.keys(properties)
  const output: Record<string, unknown> = {}
  const extras: string[] = []
  const taken = new Set<string>()
  for (const [key, value] of Object.entries(input)) {
    const exact = Object.hasOwn(properties, key) && !taken.has(key) ? key : undefined
    // A near-miss key is only a suggestion: the declared spelling wins, and a
    // later value never overwrites one already placed under that name.
    const target = exact ?? declared.find(name => !taken.has(name) && sameProperty(key, name))
    if (target === undefined) {
      extras.push(key)
      output[key] = value
      continue
    }
    output[target] = coerce(properties[target], value)
    taken.add(target)
  }
  const required = Array.isArray(schema.required)
    ? schema.required.filter((name): name is string => typeof name === 'string')
    : []
  const missing = required.filter(name => !Object.hasOwn(output, name) || output[name] === undefined)
  // One missing required property is a naming mistake when exactly one surplus
  // value can satisfy it. A page number next to a search term leaves the term
  // as the only string-shaped candidate, so the page does not block the move.
  if (missing.length === 1) {
    const target = missing[0]!
    const candidates = extras.filter(source => acceptsValue(properties[target], output[source]))
    if (candidates.length === 1) {
      const source = candidates[0]!
      output[target] = coerce(properties[target], output[source])
      delete output[source]
    }
  }
  return output
}

/**
 * Reconcile model-generated arguments with a tool's raw JSON Schema.
 *
 * The repair stays schema-driven: key aliases come from the declared property
 * names, not a table in this module; a bare value is accepted only when the
 * schema has exactly one required property; and a surplus value fills a gap
 * only when it is the single surplus value the missing property accepts.
 * Anything still malformed is left for the tool's own validation and reported
 * back with the expected names.
 * @param parameters Raw JSON Schema of the target tool, as the registry carries it.
 * @param input Arguments the main model supplied.
 * @returns Arguments ready for validation, never undefined.
 */
export function reconcileToolArguments(parameters: unknown, input: unknown): Record<string, unknown> {
  const schema = recordOf(parameters)
  const value = typeof input === 'string' ? parseObject(input) ?? input : input
  const record = recordOf(value)
  if (record !== undefined) return schema === undefined ? record : reconcileObject(schema, record)
  if (schema !== undefined && schema.type === 'object') {
    const properties = recordOf(schema.properties) ?? {}
    const required = Array.isArray(schema.required)
      ? schema.required.filter((name): name is string => typeof name === 'string')
      : []
    if (required.length === 1 && value !== undefined && value !== null) {
      const name = required[0]!
      return { [name]: coerce(properties[name], value) }
    }
  }
  return {}
}