/**
 * Tests of the configuration card: the staged form over the `deciloop`
 * settings namespace — dotted paths included — and the key control over the
 * credentials domain. The primitives run through test/support/primitives-shim.mjs,
 * so the real shared components stand behind the card.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DeciLoopConfigController, KEY_MASK } from '../src/client/settings-controller.ts'
import { DeciLoopConfigCard, type DeciLoopConfigCardProps } from '../src/client/settings.tsx'
import { zh } from '../src/client/locales.ts'
import type { CredentialsRemote } from '../src/client/kit.ts'

/** The section as a schema-resolved snapshot would carry it. */
const SECTION: Record<string, unknown> = {
  interface: 'systemone',
  endpoint: 'https://decision.example/v1/systemone',
  model: 'decision-model',
  mode: 'adaptive',
  timeoutMs: 20_000,
  maxAttempts: 3,
  maxConcurrent: 4,
  tools: { keepAt: 0.4, revealAt: 0.35, maxQuestions: 48 },
  skills: { enabled: true, minProbability: 0.5, maxCandidates: 40 },
  mcp: { enabled: true, minProbability: 0.2 },
  askRisk: true,
}

/** One settings namespace the tests drive by hand. */
class FakeScope {
  private readonly listeners = new Set<() => void>()
  private revision = 4
  private snapshot: Record<string, unknown>
  private readonly userLayer: unknown
  constructor(snapshot: Record<string, unknown> = {}, user: unknown = undefined) {
    this.snapshot = snapshot
    this.userLayer = user
  }
  getSnapshot() {
    return {
      status: 'ready' as const,
      value: this.snapshot,
      base: {},
      user: this.userLayer,
      revision: this.revision,
      writable: true,
    }
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  written: { op: string; path: readonly string[]; value?: unknown }[] = []
  async mutate(ops: readonly { op: string; path: readonly string[]; value?: unknown }[]): Promise<boolean> {
    this.written.push(...ops.map(op => ({ ...op })))
    for (const op of ops) this.applyOp(op)
    this.revision += 1
    this.publish()
    return true
  }
  /** Apply one op at its dotted path, cloning the layers it crosses. */
  private applyOp(op: { op: string; path: readonly string[]; value?: unknown }): void {
    const object = (node: unknown): Record<string, unknown> => (typeof node === 'object' && node !== null && !Array.isArray(node) ? { ...(node as Record<string, unknown>) } : {})
    const root = object(this.snapshot)
    let node = root
    for (const segment of op.path.slice(0, -1)) {
      const child = object(node[segment])
      node[segment] = child
      node = child
    }
    const last = op.path[op.path.length - 1]!
    if (op.op === 'set') node[last] = op.value
    else delete node[last]
    this.snapshot = root
  }
  /** The Host accepted a write from elsewhere. */
  accept(snapshot: Record<string, unknown>): void {
    this.snapshot = snapshot
    this.revision += 1
    this.publish()
  }
  private publish(): void {
    for (const listener of this.listeners) listener()
  }
}

/** The credentials domain as the tests drive it. */
class FakeCredentials {
  stored = new Map<string, string>()
  configured = new Set<string>()
  describeCalls = 0
  setCalls: { ref: string; value: string }[] = []
  private readonly writable: boolean
  constructor(writable = true) { this.writable = writable }
  readonly remote: CredentialsRemote = {
    describe: async (names: readonly string[]) => {
      this.describeCalls += 1
      return {
        ok: true as const,
        value: Object.fromEntries(names.map(name => [name, { configured: this.configured.has(name), writable: this.writable }])),
      }
    },
    set: async (ref: string, value: string) => {
      this.setCalls.push({ ref, value })
      this.stored.set(ref, value)
      this.configured.add(ref)
      return { ok: true as const }
    },
  }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, ms) })

/** Let queued microtasks (the credential read) and timers settle. */
const settle = async (): Promise<void> => { await sleep(5) }

/** A controller over one fake namespace, with its face and disposal. */
function card(scope: FakeScope, context: { mainModel?: FakeScope } = {}): { face: ReturnType<DeciLoopConfigController['inject']>; dispose: () => void } {
  const credentials = new FakeCredentials()
  const controller = new DeciLoopConfigController(
    scope as never,
    { $on: () => () => {}, credentials: credentials.remote },
    context.mainModel as never,
  )
  return { face: controller.inject(), dispose: () => { controller.dispose() } }
}

test('the controller builds without throwing and seeds its fields from the namespace', async (t) => {
  const { face, dispose } = card(new FakeScope(SECTION))
  t.after(dispose)
  await settle()

  const state = face.hooks.deciloopConfig.getSnapshot()
  assert.equal(state.available, true)
  assert.equal(state.fields.endpoint.text, 'https://decision.example/v1/systemone')
  assert.equal(state.fields.model.text, 'decision-model')
  // Nested knobs read by dotted path.
  assert.equal(state.fields.interface.text, 'systemone')
  assert.equal(state.fields['tools.keepAt'].text, '0.4')
  assert.equal(state.fields['mcp.minProbability'].text, '0.2')
  assert.equal(state.fields.askRisk.text, 'true')
  // The default reference, because the section names none.
  assert.equal(state.key.ref, 'DECISION_API_KEY')
  assert.equal(state.key.configured, false)
})

test('missing thresholds show built-in values and switching interfaces preserves saved thresholds', async (t) => {
  const scope = new FakeScope({ tools: { keepAt: 0 } }, { tools: { keepAt: 0 } })
  const { face, dispose } = card(scope)
  t.after(dispose)

  const state = face.hooks.deciloopConfig.getSnapshot()
  assert.equal(state.fields['tools.keepAt'].text, '0')
  assert.equal(state.fields['tools.keepAt'].overridden, true)
  assert.equal(state.fields['tools.revealAt'].text, '0.35')
  assert.equal(state.fields['tools.revealAt'].overridden, false)
  assert.equal(state.fields['skills.minProbability'].text, '0.5')
  assert.equal(state.fields['mcp.minProbability'].text, '0.2')
  assert.equal(state.dirty, false)

  face.edit('interface', 'chat_completions')
  await face.save()
  assert.deepEqual(scope.written, [{ op: 'set', path: ['interface'], value: 'chat_completions' }])
  assert.equal(face.hooks.deciloopConfig.getSnapshot().fields['tools.keepAt'].text, '0')
})

test('boolean switches and numeric limits default to enabled/built-in values when absent', async (t) => {
  const scope = new FakeScope({})
  const { face, dispose } = card(scope)
  t.after(dispose)

  const state = face.hooks.deciloopConfig.getSnapshot()
  assert.equal(state.fields['skills.enabled'].text, 'true')
  assert.equal(state.fields['mcp.enabled'].text, 'true')
  assert.equal(state.fields.askRisk.text, 'true')
  assert.equal(state.fields.timeoutMs.text, '20000')
  assert.equal(state.fields.maxAttempts.text, '3')
  assert.equal(state.fields.maxConcurrent.text, '4')
  assert.equal(state.fields['tools.maxQuestions'].text, '48')
  assert.equal(state.fields['skills.maxCandidates'].text, '40')

  face.edit('skills.enabled', 'false')
  await face.save()
  assert.deepEqual(scope.written, [{ op: 'set', path: ['skills', 'enabled'], value: false }])
})

test('an absent interface follows the main model, the first and default choice', async (t) => {
  const scope = new FakeScope({})
  const { face, dispose } = card(scope)
  t.after(dispose)

  // Nothing stored reads as the follow default, so choosing it stages no write.
  const state = face.hooks.deciloopConfig.getSnapshot()
  assert.equal(state.fields.interface.text, 'follow')
  assert.equal(state.fields.interface.invalid, false)
  face.edit('interface', 'follow')
  assert.equal(face.hooks.deciloopConfig.getSnapshot().dirty, false)

  // A stored interface switches to follow, and back again.
  const stored = new FakeScope(SECTION)
  const switching = card(stored)
  t.after(switching.dispose)
  switching.face.edit('interface', 'follow')
  await switching.face.save()
  assert.deepEqual(stored.written, [{ op: 'set', path: ['interface'], value: 'follow' }])
})

test('the follow preview shows the selected main route instead of a separate endpoint', async (t) => {
  // The stock profile: the API-key DeepSeek route, reused whole by follow.
  const mainModel = new FakeScope({ provider: 'deepseek-official', model: 'deepseek-flash' })
  const { face, dispose } = card(new FakeScope({ interface: 'follow', endpoint: '', model: '' }), { mainModel })
  t.after(dispose)

  const state = face.hooks.deciloopConfig.getSnapshot()
  assert.equal(state.fields.interface.text, 'follow')
  assert.equal(state.fields.endpoint.text, '')
  assert.deepEqual(state.effective, {
    kind: undefined, matched: true,
    endpoint: '', model: 'deepseek-flash', route: 'deepseek-official / deepseek-flash',
  })
  // Any user-added route is followed the same way; no protocol lookup decides.
  const gateway = card(new FakeScope({ interface: 'follow' }), {
    mainModel: new FakeScope({ provider: 'gateway', model: 'main-model' }),
  })
  t.after(gateway.dispose)
  assert.deepEqual(gateway.face.hooks.deciloopConfig.getSnapshot().effective, {
    kind: undefined, matched: true,
    endpoint: '', model: 'main-model', route: 'gateway / main-model',
  })
  // Without a served model selection the preview waits rather than inventing one.
  const unsettled = card(new FakeScope({ interface: 'follow' }))
  t.after(unsettled.dispose)
  assert.deepEqual(unsettled.face.hooks.deciloopConfig.getSnapshot().effective, {
    kind: undefined, matched: false, endpoint: '', model: '', route: '',
  })
})

test('a user-layer entry marks its field overridden, at any depth', async (t) => {
  const { face, dispose } = card(new FakeScope(SECTION, { tools: { keepAt: 0.9 }, mode: 'turn' }))
  t.after(dispose)
  await settle()
  const state = face.hooks.deciloopConfig.getSnapshot()
  assert.equal(state.fields['tools.keepAt'].overridden, true)
  assert.equal(state.fields.mode.overridden, true)
  assert.equal(state.fields['tools.revealAt'].overridden, false)
})

test('staged edits write dotted paths in one mutation', async (t) => {
  const scope = new FakeScope(SECTION)
  const { face, dispose } = card(scope)
  t.after(dispose)
  await settle()

  face.edit('interface', 'chat_completions')
  face.edit('tools.keepAt', '0.55')
  face.edit('askRisk', 'false')
  face.edit('skills.enabled', 'false')
  await face.save()
  await settle()

  assert.deepEqual(scope.written, [
    { op: 'set', path: ['interface'], value: 'chat_completions' },
    { op: 'set', path: ['tools', 'keepAt'], value: 0.55 },
    { op: 'set', path: ['askRisk'], value: false },
    { op: 'set', path: ['skills', 'enabled'], value: false },
  ])
  // The accepted write is what the fields read afterwards.
  const state = face.hooks.deciloopConfig.getSnapshot()
  assert.equal(state.dirty, false)
  assert.equal(state.fields['tools.keepAt'].text, '0.55')
  assert.equal(state.fields.interface.text, 'chat_completions')
})

test('a reset stages an unset, so the field re-inherits', async (t) => {
  const scope = new FakeScope(SECTION)
  const { face, dispose } = card(scope)
  t.after(dispose)
  await settle()

  face.resetField('tools.keepAt')
  assert.equal(face.hooks.deciloopConfig.getSnapshot().fields['tools.keepAt'].text, '0.4')
  await face.save()
  await settle()
  assert.deepEqual(scope.written, [{ op: 'unset', path: ['tools', 'keepAt'] }])
  assert.equal('keepAt' in (scope.getSnapshot().value as { tools?: Record<string, unknown> }).tools!, false)
  assert.equal(face.hooks.deciloopConfig.getSnapshot().fields['tools.keepAt'].text, '0.4')
})

test('a draft no field accepts blocks the save', async (t) => {
  const scope = new FakeScope(SECTION)
  const { face, dispose } = card(scope)
  t.after(dispose)
  await settle()

  face.edit('tools.keepAt', 'a lot')
  const state = face.hooks.deciloopConfig.getSnapshot()
  assert.equal(state.invalid, true)
  assert.equal(state.dirty, true)
  await face.save()
  await settle()
  assert.equal(scope.written.length, 0)
  face.edit('tools.keepAt', '0.555')
  assert.equal(face.hooks.deciloopConfig.getSnapshot().fields['tools.keepAt'].invalid, true)
})

test('the key control writes the key under the fixed reference', async (t) => {
  const credentials = new FakeCredentials()
  const scope = new FakeScope(SECTION)
  const controller = new DeciLoopConfigController(scope as never, { $on: () => () => {}, credentials: credentials.remote })
  t.after(() => { controller.dispose() })
  await settle()
  const face = controller.inject()

  // No reference field exists; the control always addresses DECISION_API_KEY.
  assert.equal(face.hooks.deciloopConfig.getSnapshot().key.ref, 'DECISION_API_KEY')
  face.edit('apiKey', 'sk-decision')
  await settle()
  assert.equal(face.hooks.deciloopConfig.getSnapshot().dirty, true)

  await face.save()
  await settle()
  // The key write addresses the fixed reference; the section carries nothing about it.
  assert.deepEqual(credentials.setCalls, [{ ref: 'DECISION_API_KEY', value: 'sk-decision' }])
  assert.deepEqual(scope.written, [])
  assert.equal(face.hooks.deciloopConfig.getSnapshot().dirty, false)
})

test('a key written elsewhere refreshes the badge without a settings write', async (t) => {
  const credentials = new FakeCredentials()
  const scope = new FakeScope(SECTION)
  const controller = new DeciLoopConfigController(scope as never, { $on: () => () => {}, credentials: credentials.remote })
  t.after(() => { controller.dispose() })
  await settle()
  assert.equal(controller.inject().hooks.deciloopConfig.getSnapshot().key.configured, false)

  // The Host reports the reference changed — a write from another surface. The
  // client wiring relays that event into this call.
  credentials.configured.add('DECISION_API_KEY')
  controller.refreshCredential('DECISION_API_KEY')
  await settle()
  assert.equal(controller.inject().hooks.deciloopConfig.getSnapshot().key.configured, true)
  assert.equal(scope.written.length, 0)
  // A report about another reference changes nothing.
  controller.refreshCredential('SOMEWHERE_ELSE')
  await settle()
  assert.equal(controller.inject().hooks.deciloopConfig.getSnapshot().key.configured, true)
})

test('the card renders its sections and controls over the real shared components', async (t) => {
  const { face, dispose } = card(new FakeScope(SECTION))
  t.after(dispose)
  await settle()
  const translate = (key: string, params?: Record<string, string | number>) => {
    let text: string = (zh as Record<string, string>)[key] ?? key
    for (const [name, value] of Object.entries(params ?? {})) text = text.replace(`{${name}}`, String(value))
    return text
  }
  const bind: Omit<DeciLoopConfigCardProps, 'view'> = {
    t: translate,
    useDeciloopConfig: selector => selector(face.hooks.deciloopConfig.getSnapshot()),
    save: face.save, discard: face.discard, edit: face.edit, resetField: face.resetField, retryCredential: face.retryCredential,
  }

  const summary = renderToStaticMarkup(createElement(DeciLoopConfigCard, { view: 'summary', ...bind }))
  assert.equal(summary, zh['settings.summary'])

  const page = renderToStaticMarkup(createElement(DeciLoopConfigCard, { view: 'page', ...bind }))
  // Every section stands.
  for (const key of ['settings.modelSection', 'settings.keySection', 'settings.behaviorSection', 'settings.limitsSection'] as const) {
    assert.ok(page.includes(zh[key]), `renders the ${key} section`)
  }
  // All four interfaces share one native, labeled single-choice dropdown, follow first.
  const dropdown = /<select\b[^>]*id="dlcfg-interface-ctl"[^>]*>[\s\S]*?<\/select>/u.exec(page)?.[0]
  assert.ok(dropdown)
  assert.doesNotMatch(dropdown, /\bmultiple\b/u)
  assert.match(dropdown, /aria-labelledby="dlcfg-interface-label"/u)
  assert.match(dropdown, /<option value="systemone" selected="">/u)
  const positions = ['follow', 'systemone', 'chat_completions', 'responses']
    .map(value => dropdown.indexOf(`<option value="${value}"`))
  assert.ok(positions.every(position => position >= 0), 'every interface is offered')
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), 'follow leads the dropdown')
  assert.ok(page.includes(zh['settings.interfaceFollow']), 'names the follow option')
  assert.ok(page.includes(zh['settings.endpointChatCompletionsHint']) === false, 'the chat completions hint waits for its interface')
  assert.ok(page.includes(zh['settings.followHint']) === false, 'the follow notice waits for the follow interface')
  // Thresholds and switches render with their staged values.
  assert.ok(page.includes('dlcfg-keepat') && page.includes('0.4'), 'renders the keep threshold')
  assert.ok(page.includes('dlcfg-mode') && page.includes(zh['settings.modeAdaptive']), 'renders the mode choice')
  assert.ok(page.includes('dlcfg-askrisk'), 'renders the risk switch')
  assert.ok(page.includes('dlcfg-key'), 'renders the key control')
  assert.ok(page.includes('DECISION_API_KEY'), 'names the reference in the hint')
  assert.ok(page.includes(zh['settings.save']), 'carries the save control')
})

test('following the main model hides the separate endpoint, model, and key controls', async (t) => {
  const credentials = new FakeCredentials()
  credentials.configured.add('DECISION_API_KEY')
  const controller = new DeciLoopConfigController(
    new FakeScope({ interface: 'follow' }) as never,
    { $on: () => () => {}, credentials: credentials.remote },
    new FakeScope({ provider: 'deepseek-official', model: 'deepseek-flash' }) as never,
  )
  t.after(() => { controller.dispose() })
  await settle()
  const face = controller.inject()
  const translate = (key: string, params?: Record<string, string | number>) => {
    let text: string = (zh as Record<string, string>)[key] ?? key
    for (const [name, value] of Object.entries(params ?? {})) text = text.replace(`{${name}}`, String(value))
    return text
  }
  const page = renderToStaticMarkup(createElement(DeciLoopConfigCard, {
    view: 'page', t: translate,
    useDeciloopConfig: selector => selector(face.hooks.deciloopConfig.getSnapshot()),
    save: face.save, discard: face.discard, edit: face.edit, resetField: face.resetField, retryCredential: face.retryCredential,
  }))

  // Follow reuses the main route whole: no separate endpoint, model, or key form.
  assert.doesNotMatch(page, /id="dlcfg-endpoint"/u)
  assert.doesNotMatch(page, /id="dlcfg-model-field"/u)
  assert.doesNotMatch(page, /id="dlcfg-key"/u)
  // Following copies the main route, so no separate decision provider/model form exists.
  assert.doesNotMatch(page, /dlcfg-decision/u)
  assert.ok(page.includes(zh['settings.keySection']) === false, 'the key section waits for a fixed interface')
  // The dropdown names the live main route instead.
  assert.ok(page.includes(zh['settings.interfaceFollowHint'].replace('{route}', 'deepseek-official / deepseek-flash')))
  assert.ok(page.includes(zh['settings.followHint']))
})

test('a fixed interface fills blank address and model fields, and masks a stored key', async (t) => {
  const credentials = new FakeCredentials()
  credentials.configured.add('DECISION_API_KEY')
  const controller = new DeciLoopConfigController(
    new FakeScope({ interface: 'chat_completions', endpoint: '', model: '' }) as never,
    { $on: () => () => {}, credentials: credentials.remote },
  )
  t.after(() => { controller.dispose() })
  await settle()
  const face = controller.inject()
  const translate = (key: string, params?: Record<string, string | number>) => {
    let text: string = (zh as Record<string, string>)[key] ?? key
    for (const [name, value] of Object.entries(params ?? {})) text = text.replace(`{${name}}`, String(value))
    return text
  }
  const page = renderToStaticMarkup(createElement(DeciLoopConfigCard, {
    view: 'page', t: translate,
    useDeciloopConfig: selector => selector(face.hooks.deciloopConfig.getSnapshot()),
    save: face.save, discard: face.discard, edit: face.edit, resetField: face.resetField, retryCredential: face.retryCredential,
  }))

  // Blank fields show the interface defaults, not empty boxes.
  assert.match(page, /id="dlcfg-endpoint"[^>]*value="http:\/\/127\.0\.0\.1:30000\/v1\/chat\/completions"/u)
  assert.match(page, /id="dlcfg-model-field"[^>]*value="local-model"/u)
  assert.ok(page.includes(zh['settings.keySection']), 'the fixed interface keeps its key control')
  // A stored key renders as a mask, proving one is saved without echoing it.
  assert.match(page, /id="dlcfg-key"[^>]*value="\*{8}"/u)
  // Typing behind the mask stages only the literal; the mask never rides the write.
  face.edit('apiKey', `${KEY_MASK}sk-new`)
  await face.save()
  await settle()
  assert.deepEqual(credentials.setCalls, [{ ref: 'DECISION_API_KEY', value: 'sk-new' }])
})

test('the built client artifact loads and registers every surface', async () => {
  // The page evaluates dist/client.js through the module loader; this does the
  // same under Node, then runs apply against a fake context — the exact path
  // that broke when a constructor threw.
  const { readFile } = await import('node:fs/promises')
  const shim = await import('./support/primitives-shim.mjs')
  const store = await import('@deepseek-ai/dsh-client-store')
  const react = await import('react')
  const jsx = await import('react/jsx-runtime')
  const { createRequire } = await import('node:module')
  const nodeRequire = createRequire(`${process.cwd()}/noop.cjs`)

  const artifact = await readFile(new URL('../dist/client.js', import.meta.url), 'utf8')
  const registration = (globalThis as { window?: { __ModuleLoader__?: { load?: (reg: unknown) => void } } }).window?.__ModuleLoader__
  let captured: { factory: (require: (spec: string) => unknown) => { apply: (ctx: unknown) => void } } | undefined
  const load = (reg: typeof captured): void => {
    if (reg !== null && typeof reg === 'object' && 'factory' in reg && (reg as { id?: string }).id === 'deciloop') captured = reg as typeof captured
  }
  ;(globalThis as { window?: unknown }).window = {
    ...(globalThis as { window?: object }).window,
    __ModuleLoader__: { ...(registration ?? {}), load },
  }
  new Function(artifact)()
  assert.ok(captured !== undefined, 'the artifact registers with the module loader')
  const module = captured.factory((spec: string) => {
    if (spec === 'react') return react
    if (spec === 'react/jsx-runtime') return jsx
    if (spec === '@deepseek-ai/dsh-client-store') return store
    if (spec === '@deepseek-ai/dsh-client-ui-primitives') return shim
    return nodeRequire(spec)
  })

  const registered: { name: string; key?: string; id?: string }[] = []
  let dictionaries = 0
  const ctx = {
    effect: (execute: () => unknown) => { execute(); return () => {} },
    locale: { register: () => { dictionaries += 1; return () => {} }, bind: () => (key: string) => key },
    slots: {
      inject: (_owner: string, setup: () => unknown) => { setup(); return () => {} },
      register: (options: { name: string; key?: string; id?: string }) => { registered.push({ name: options.name, key: options.key, id: options.id }); return () => {} },
    },
    configForms: {
      get: () => new FakeScope(SECTION),
      whileServed: (_namespaces: readonly string[], registerService: () => () => void) => { registerService(); return () => {} },
    },
    remote: { $on: () => () => {}, credentials: new FakeCredentials().remote },
  }
  module.apply(ctx)
  assert.equal(dictionaries, 1)
  assert.deepEqual(
    registered.map(item => `${item.name}:${item.id ?? item.key}`),
    ['conversation.view:deciloop', 'conversation.session.panel.section:deciloop', 'tool.call.toolview:deciloop_tools', 'plugins.bundle.config:deciloop'],
  )
})
