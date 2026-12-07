/**
 * The configuration card's staged form over the `deciloop` settings namespace,
 * and the key control over the credentials domain.
 *
 * The card stages what is typed and writes on save. The shared form model
 * addresses fields by single-segment paths only, and this section nests its
 * knobs (`tools.keepAt`, `skills.enabled`), so the form below is the plugin's
 * own: same staging semantics — drafts, override badges from user-layer
 * presence, one revision-fenced mutation per save — over dotted paths. The
 * key itself is written through the credentials domain under the reference
 * its control addressed, so the literal never rides a settings document; the
 * badge reads back from the domain, and the card refreshes when the Host
 * reports a change to that reference.
 * @module deciloop/client/settings-controller
 */

import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsFieldState, SettingsFormScope, SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ClientContext, ConfigFormLike, CredentialsRemote } from './kit.ts'
import { INTERFACE_DEFAULTS, isDecisionKind, type DecisionKind } from '../shared/interfaces.ts'
import { DEFAULT_THRESHOLDS } from '../shared/thresholds.ts'

/** The settings namespace this plugin serves. */
export const SETTINGS_NS = 'deciloop'

/** Namespace carrying the global default model the follow preview reads. */
const MAIN_MODEL_NS = 'agent-default-model'

/** Reference the key control resolves when the section names none. */
const DEFAULT_KEY_REF = 'DECISION_API_KEY'

/**
 * What the key control shows while a credential is configured and no draft is
 * staged: a visible placeholder proving a key is stored, never the literal.
 */
export const KEY_MASK = '********'

/**
 * Strip the display mask out of an edit, so the mask itself never rides a
 * draft. Typing behind the mask keeps what follows it; any other edit keeps
 * the characters the user actually entered.
 */
function unmaskKey(text: string): string {
  if (!text.includes('*')) return text
  return text.startsWith(KEY_MASK) ? text.slice(KEY_MASK.length) : text.replaceAll('*', '')
}

/** Every section field the card edits, by its dotted path in the section. */
export const FIELD_NAMES = [
  'interface', 'endpoint', 'model', 'mode',
  'timeoutMs', 'maxAttempts', 'maxConcurrent',
  'tools.surface', 'tools.keepAt', 'tools.revealAt', 'tools.maxQuestions',
  'skills.enabled', 'skills.minProbability', 'skills.maxCandidates',
  'mcp.enabled', 'mcp.minProbability', 'askRisk',
] as const

/** A section field the card edits, named by its dotted path. */
export type DeciLoopConfigField = typeof FIELD_NAMES[number]

/** Field the key control stages under. */
export type DeciLoopKeyField = 'apiKey'

/** Any control the card stages. */
export type DeciLoopCardField = DeciLoopConfigField | DeciLoopKeyField

/** The write one field's staged text performs when the card is saved. */
export type FieldWrite = { kind: 'set'; value: unknown } | { kind: 'clear' }

/** How one field converts between its stored value and its draft text. */
export interface FieldSpec {
  /** Where the field lives, as the mutation API addresses it. */
  readonly path: readonly string[]
  /** Render a stored value as draft text; the empty string when the section carries none. */
  format(value: unknown): string
  /**
   * The write this draft text stages, or undefined when the text is not a
   * value this field accepts — which blocks the save rather than discarding it.
   */
  parse(text: string): FieldWrite | undefined
}

/** Read one dotted path out of a JSON value, or undefined when it is absent. */
function readPath(value: unknown, path: readonly string[]): unknown {
  let node: unknown = value
  for (const segment of path) {
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return undefined
    node = (node as Record<string, unknown>)[segment]
  }
  return node
}

/** Whether a JSON value carries one dotted path. */
function hasPath(value: unknown, path: readonly string[]): boolean {
  let node: unknown = value
  for (const segment of path) {
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return false
    if (!(segment in (node as Record<string, unknown>))) return false
    node = (node as Record<string, unknown>)[segment]
  }
  return true
}

/** A free-text field; an empty draft clears it, which re-inherits the composition layer. */
function textField(name: string): FieldSpec {
  return {
    path: name.split('.'),
    format: value => (typeof value === 'string' ? value : ''),
    parse: text => {
      const trimmed = text.trim()
      return trimmed === '' ? { kind: 'clear' } : { kind: 'set', value: trimmed }
    },
  }
}

/** A probability field between 0 and 1, staged as its plain decimal text. */
function percentField(name: keyof typeof DEFAULT_THRESHOLDS): FieldSpec {
  return {
    path: name.split('.'),
    format: value => String(typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_THRESHOLDS[name]),
    parse: text => {
      const trimmed = text.trim()
      if (trimmed === '') return { kind: 'clear' }
      const parsed = Number(trimmed)
      const hundredths = Math.round(parsed * 100)
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1 || Math.abs(parsed * 100 - hundredths) > 1e-9) return undefined
      return { kind: 'set', value: hundredths / 100 }
    },
  }
}

/** A whole-number field; the Host's schema owns the bounds, so any integer stages. */
function naturalField(name: string, fallback?: number): FieldSpec {
  return {
    path: name.split('.'),
    format: value => (typeof value === 'number' && Number.isInteger(value) ? String(value) : fallback === undefined ? '' : String(fallback)),
    parse: text => {
      const trimmed = text.trim()
      if (trimmed === '') return { kind: 'clear' }
      const parsed = Number(trimmed)
      return Number.isInteger(parsed) && parsed >= 0 ? { kind: 'set', value: parsed } : undefined
    },
  }
}

/** A boolean field staged as `true`/`false` text, so switches ride the same drafts. */
function boolField(name: string, fallback = false): FieldSpec {
  return {
    path: name.split('.'),
    format: value => (typeof value === 'boolean' ? String(value) : String(fallback)),
    parse: text => (text === 'true' ? { kind: 'set', value: true } : text === 'false' ? { kind: 'set', value: false } : undefined),
  }
}

/** One of a fixed set of strings, staged verbatim so segmented controls ride the same drafts. */
function enumField<T extends string>(name: string, values: readonly T[], fallback: T): FieldSpec {
  return {
    path: name.split('.'),
    format: value => (typeof value === 'string' && (values as readonly string[]).includes(value) ? value : fallback),
    parse: text => ((values as readonly string[]).includes(text) ? { kind: 'set', value: text } : undefined),
  }
}

/** Every section field the card stages, with how each converts its drafts. */
const FIELD_SPECS: readonly FieldSpec[] = [
  enumField('interface', ['follow', 'systemone', 'chat_completions', 'responses'], 'follow'),
  textField('endpoint'),
  textField('model'),
  enumField('mode', ['adaptive', 'turn'], 'adaptive'),
  enumField('tools.surface', ['cache', 'filter'], 'cache'),
  naturalField('timeoutMs', 20_000),
  naturalField('maxAttempts', 3),
  naturalField('maxConcurrent', 4),
  percentField('tools.keepAt'),
  percentField('tools.revealAt'),
  naturalField('tools.maxQuestions', 48),
  boolField('skills.enabled', true),
  percentField('skills.minProbability'),
  naturalField('skills.maxCandidates', 40),
  boolField('mcp.enabled', true),
  percentField('mcp.minProbability'),
  boolField('askRisk', true),
]

/** One staged edit: its draft text, or the clear a reset stages. */
interface Draft {
  readonly text: string
  readonly clear: boolean
}

/** One planned write of a save: a section mutation, or the key's own write. */
interface PlannedWrite {
  readonly op?: { op: 'set'; path: readonly string[]; value: unknown } | { op: 'unset'; path: readonly string[] }
  readonly run?: () => Promise<boolean>
}

/**
 * Stages the card's edits over the settings namespace and writes them on
 * save, mirroring the shared form model's semantics over dotted paths.
 */
class PathFormModel {
  private readonly scope: SettingsFormScope<Record<string, unknown>>
  private readonly specs = new Map<string, FieldSpec>(FIELD_SPECS.map(spec => [spec.path.join('.'), spec]))
  private readonly staged = new Map<string, Draft>()
  private readonly keyWrite: (text: string) => Promise<boolean>
  private readonly listeners = new Set<() => void>()
  private readonly unsubscribe: () => void
  private baseline: { revision: number | undefined } | undefined
  private saving = false
  private failed = false

  constructor(scope: SettingsFormScope<Record<string, unknown>>, keyWrite: (text: string) => Promise<boolean>) {
    this.scope = scope
    this.keyWrite = keyWrite
    this.unsubscribe = scope.subscribe(() => { this.publish() })
  }

  /** Observe restagings and Host-side snapshot changes. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish(): void {
    for (const listener of this.listeners) listener()
  }

  private spec(name: string): FieldSpec {
    const spec = this.specs.get(name)
    if (spec === undefined) throw new Error(`plugin card has no field ${name}`)
    return spec
  }

  /** Read the card-level state: what the Host serves, and what a save would do. */
  shell(): SettingsFormShell {
    const snapshot = this.scope.getSnapshot()
    const plan = this.plan()
    return {
      available: snapshot.status === 'ready',
      writable: snapshot.writable,
      dirty: plan.length > 0,
      invalid: plan.some(item => item.op === undefined && item.run === undefined),
      saving: this.saving,
      failed: this.failed,
    }
  }

  /** Read one control's state: its draft text, an override preview, and whether the draft is acceptable. */
  field(name: string): SettingsFieldState {
    if (name === 'apiKey') {
      const staged = this.staged.get(name)
      return { text: staged === undefined || staged.clear ? '' : staged.text, overridden: false, invalid: false }
    }
    const spec = this.spec(name)
    const staged = this.staged.get(name)
    if (staged === undefined) {
      return { text: spec.format(readPath(this.scope.getSnapshot().value, spec.path)), overridden: hasPath(this.scope.getSnapshot().user, spec.path), invalid: false }
    }
    const write = staged.clear ? ({ kind: 'clear' } as const) : spec.parse(staged.text)
    return { text: staged.text, overridden: write?.kind === 'set', invalid: write === undefined }
  }

  /** Every staged write a save would send, in staging order. */
  private plan(): PlannedWrite[] {
    const snapshot = this.scope.getSnapshot()
    const plan: PlannedWrite[] = []
    for (const [name, staged] of this.staged) {
      if (name === 'apiKey') {
        if (staged.text.trim() !== '') plan.push({ run: () => this.keyWrite(staged.text.trim()) })
        continue
      }
      const spec = this.spec(name)
      if (staged.clear) {
        plan.push({ op: { op: 'unset', path: spec.path } })
        continue
      }
      if (staged.text === spec.format(readPath(snapshot.value, spec.path))) continue
      const write = spec.parse(staged.text)
      if (write === undefined) plan.push({})
      else if (write.kind === 'clear') plan.push({ op: { op: 'unset', path: spec.path } })
      else plan.push({ op: { op: 'set', path: spec.path, value: write.value } })
    }
    return plan
  }

  /** Stage draft text for one field. */
  edit(name: string, text: string): void {
    this.baseline ??= this.scope.getSnapshot()
    this.staged.set(name, { text, clear: false })
    this.failed = false
    this.publish()
  }

  /** Stage a clear, so saving lets the field re-inherit the composition layer. */
  resetField(name: string): void {
    const spec = this.spec(name)
    this.baseline ??= this.scope.getSnapshot()
    this.staged.set(name, { text: spec.format(readPath(this.scope.getSnapshot().base, spec.path)), clear: true })
    this.failed = false
    this.publish()
  }

  /** Drop every staged edit. */
  discard(): void {
    if (this.staged.size === 0 && !this.failed) return
    this.staged.clear()
    this.baseline = undefined
    this.failed = false
    this.publish()
  }

  /**
   * Write every staged edit as one revision-fenced mutation, then the key
   * through the credentials domain. The Host is the only authority on whether
   * a value was accepted, and a save that did not land keeps its drafts.
   */
  async save(): Promise<void> {
    const plan = this.plan()
    if (plan.length === 0 || this.saving) return
    const snapshot = this.scope.getSnapshot()
    if (!snapshot.writable || plan.some(item => item.op === undefined && item.run === undefined)) return
    this.saving = true
    this.failed = false
    this.publish()
    try {
      const ops = plan.flatMap(item => (item.op === undefined ? [] : [item.op]))
      let landed = ops.length === 0 || await this.scope.mutate(ops, this.baseline?.revision)
      if (!landed) {
        this.failed = true
        return
      }
      for (const item of plan) {
        if (item.run !== undefined) landed = await item.run() && landed
      }
      if (landed) {
        this.staged.clear()
        this.baseline = undefined
      }
      this.failed = !landed
    } catch {
      this.failed = true
    } finally {
      this.saving = false
      this.publish()
    }
  }

  /** Release the scope subscription. */
  dispose(): void {
    this.unsubscribe()
    this.listeners.clear()
  }
}

/** The key control. */
export interface DeciLoopKeyState extends SettingsFieldState {
  /** The reference the control writes and reads back from. */
  readonly ref: string
  /** Whether the Host reports a credential configured for the reference. */
  readonly configured: boolean
  /** Whether the credentials domain accepts a write for it; false disables the control. */
  readonly writable: boolean
}

/** The endpoint and model a blank field actually resolves to, for the form to show filled. */
export interface DeciLoopEffective {
  /** The concrete interface the section names; undefined while the main model is followed. */
  readonly kind: DecisionKind | undefined
  /** Whether the follow preview found a selected main model. */
  readonly matched: boolean
  /** Endpoint a fixed interface falls back to; empty while following. */
  readonly endpoint: string
  /** Model a fixed interface falls back to; the main model id while following. */
  readonly model: string
  /** `provider / model` while following, empty for a fixed interface. */
  readonly route: string
}

/** What the configuration card renders. */
export interface DeciLoopConfigState extends SettingsFormShell {
  /** Whether the latest credential read failed, so the badge may lag. */
  readonly credentialFailed: boolean
  /** Every section control's state, by dotted path. */
  readonly fields: Readonly<Record<DeciLoopConfigField, SettingsFieldState>>
  /** The fixed interface's defaults, or the main route the follow preview names. */
  readonly effective: DeciLoopEffective
  readonly key: DeciLoopKeyState
}

/** What the configuration card's slot entry injects. */
export interface DeciLoopConfigFace {
  hooks: {
    /** The card snapshot, bound by the renderer as useDeciloopConfig. */
    readonly deciloopConfig: SnapshotStore<DeciLoopConfigState>
  }
  /** Stage draft text for one control. */
  edit: (field: DeciLoopCardField, text: string) => void
  /** Stage a clear for one section field. */
  resetField: (field: DeciLoopConfigField) => void
  /** Re-read the credential after a failed read. */
  retryCredential: () => void
  /** Write every staged edit. */
  save: () => void
  /** Drop every staged edit. */
  discard: () => void
}

/** What the card reads of the remote gateway. */
interface RemoteFace {
  $on(event: 'credentials/reference-updated', listener: (ref: string) => void): () => void
  readonly credentials: CredentialsRemote
}

/** What a credential read last answered, by reference. */
type CredentialViews = Record<string, { configured: boolean; writable: boolean } | undefined>

/** Bridges the settings scope and the credentials domain onto the card. */
export class DeciLoopConfigController {
  private readonly form: PathFormModel
  private readonly store: SnapshotStore<DeciLoopConfigState>
  private readonly unsubscribe: () => void
  private readonly remote: RemoteFace | undefined
  /** The global default model the follow preview reads, when the settings surface serves it. */
  private readonly mainModel: ConfigFormLike<Record<string, unknown>> | undefined
  private readonly contextUnsubscribes: (() => void)[]
  private credential: { ref: string; configured: boolean; writable: boolean; failed: boolean }
  private credentialReadSequence = 0
  private credentialReadQueued = false
  /** The reference the key draft was typed for; read only while the draft is non-empty. */
  private draftRef: string
  /** The reference the running save writes the key under. */
  private savingRef: string
  private disposed = false

  /**
   * @param scope - the shared settings form for the `deciloop` namespace.
   * @param remote - the remote gateway; the card reports the key without it but cannot read or write credentials.
   * @param mainModel - the global default model form, whose selection the follow preview shows.
   */
  constructor(
    scope: SettingsFormScope<Record<string, unknown>>,
    remote: RemoteFace | undefined,
    mainModel?: ConfigFormLike<Record<string, unknown>>,
  ) {
    this.remote = remote
    this.mainModel = mainModel
    this.form = new PathFormModel(scope, text => this.writeKey(text))
    // The form must exist first: the reference below reads its fields.
    this.draftRef = this.refOf()
    this.savingRef = this.draftRef
    this.credential = { ref: this.draftRef, configured: false, writable: true, failed: false }
    this.store = createSnapshotStore(this.projection())
    this.unsubscribe = this.form.subscribe(() => { this.publish() })
    this.contextUnsubscribes = [mainModel]
      .flatMap(form => (form === undefined ? [] : [form.subscribe(() => { this.publish() })]))
    scope.subscribe(() => { this.queueCredentialRead() })
    void this.readCredential()
  }

  /** The reference the control addresses — fixed, since the reference is no longer configured. */
  private refOf(): string {
    return DEFAULT_KEY_REF
  }

  /** Republish, and re-read the credential when the control began addressing another reference. */
  private publish(): void {
    const ref = this.refOf()
    if (ref !== this.credential.ref) {
      // A new reference knows nothing yet; keeping the old answer would claim a state nobody has checked.
      this.credential = { ref, configured: false, writable: true, failed: false }
      this.store.set(this.projection())
      this.queueCredentialRead()
      return
    }
    this.store.set(this.projection())
  }

  /** Combine publications into one credential read, so a keystroke does not cross the wire per character. */
  private queueCredentialRead(): void {
    if (this.credentialReadQueued) return
    this.credentialReadQueued = true
    queueMicrotask(() => {
      this.credentialReadQueued = false
      void this.readCredential()
    })
  }

  private projection(): DeciLoopConfigState {
    return {
      ...this.form.shell(),
      credentialFailed: this.credential.failed,
      fields: Object.fromEntries(FIELD_NAMES.map(name => [name, this.form.field(name)])) as Record<DeciLoopConfigField, SettingsFieldState>,
      effective: this.effective(),
      key: { ...this.form.field('apiKey'), ...this.credential },
    }
  }

  /** The endpoint/model a fixed interface falls back to, or the main route a follow preview shows. */
  private effective(): DeciLoopEffective {
    const asked = this.form.field('interface').text
    if (asked !== 'follow') {
      const kind = isDecisionKind(asked) ? asked : 'systemone'
      return { kind, matched: true, route: '', ...INTERFACE_DEFAULTS[kind] }
    }
    const selection = this.mainSelection()
    if (selection === undefined) return { kind: undefined, matched: false, endpoint: '', model: '', route: '' }
    return {
      kind: undefined,
      matched: true,
      endpoint: '',
      model: selection.model,
      route: selection.model === '' ? selection.provider : `${selection.provider} / ${selection.model}`,
    }
  }

  /** The global default model's selection, as the settings document carries it. */
  private mainSelection(): { provider: string; model: string } | undefined {
    const value = this.mainModel?.getSnapshot().value
    if (typeof value !== 'object' || value === null) return undefined
    const provider = Reflect.get(value, 'provider')
    if (typeof provider !== 'string' || provider === '') return undefined
    const model = Reflect.get(value, 'model')
    return { provider, model: typeof model === 'string' ? model : '' }
  }

  /** Stage a key draft for the reference the control addresses now. */
  private editKey(text: string): void {
    this.draftRef = this.refOf()
    this.form.edit('apiKey', unmaskKey(text))
  }

  /**
   * Ask the credentials domain about the reference the card currently names. Only the
   * latest read publishes; the domain is optional, and a failed read keeps the control usable.
   * @param written - a reference a save just wrote, asked about in the same read.
   */
  private async readCredential(written?: string): Promise<void> {
    if (this.disposed || this.remote === undefined) return
    const ref = this.refOf()
    if (ref !== this.credential.ref) {
      this.credential = { ref, configured: false, writable: true, failed: false }
      this.store.set(this.projection())
    }
    const sequence = ++this.credentialReadSequence
    const names = [...new Set([ref, ...(written === undefined ? [] : [written])])]
    let views: CredentialViews | undefined
    let failed = true
    try {
      const response = await this.remote.credentials.describe(names)
      if (response.ok) {
        views = response.value
        failed = false
      }
    } catch {
      // A transport failure keeps the badge at its last answer.
    }
    if (this.disposed || sequence !== this.credentialReadSequence) return
    const view = views?.[ref]
    const next = {
      ref,
      // An unknown reference is treated as writable: the control stays usable, and the
      // Host is what refuses, rather than the card guessing a refusal.
      configured: view?.configured ?? false,
      writable: view?.writable ?? true,
      failed,
    }
    this.credential = next
    this.publish()
  }

  /** Re-read after the Host reports a change to the reference this card watches. */
  refreshCredential(ref: string): void {
    if (ref !== this.credential.ref) return
    void this.readCredential()
  }

  /** Build the face the card's slot registration injects. */
  inject(): DeciLoopConfigFace {
    return {
      hooks: { deciloopConfig: this.store },
      edit: (field, text) => {
        if (field === 'apiKey') this.editKey(text)
        else this.form.edit(field, text)
      },
      resetField: field => { this.form.resetField(field) },
      retryCredential: () => {
        void this.readCredential()
      },
      save: () => { void this.save() },
      discard: () => { this.form.discard() },
    }
  }

  /**
   * Save the section before the key, so the key lands under the reference the
   * section just stored. A refused section stops the key from saving and keeps
   * every draft for correction.
   */
  private async save(): Promise<void> {
    const shell = this.form.shell()
    if (!shell.available || shell.invalid || shell.saving) return
    this.savingRef = this.draftRef
    await this.form.save()
  }

  /**
   * Write the staged key under the reference its draft belonged to when the save
   * started, then re-read whether the Host now holds it.
   * @param value - the staged credential literal.
   * @returns whether the Host reports a configured credential afterwards.
   */
  private async writeKey(value: string): Promise<boolean> {
    const ref = this.savingRef
    if (this.remote === undefined) return false
    await this.remote.credentials.set(ref, value)
    await this.readCredential(ref)
    return this.credential.configured
  }

  /** Release the form's subscription and stop late answers from publishing. */
  dispose(): void {
    this.disposed = true
    this.unsubscribe()
    for (const unsubscribe of this.contextUnsubscribes) unsubscribe()
    this.form.dispose()
  }
}

/** Read one settings form, tolerating a surface that does not serve the namespace. */
function formOf<T>(ctx: ClientContext, namespace: string): ConfigFormLike<T> | undefined {
  try { return ctx.configForms.get<T>(namespace) } catch { return undefined }
}

/** Read the card's controller services off the client context.
 * @param ctx - the plugin's client context.
 * @returns a controller over the `deciloop` settings namespace.
 */
export function openConfigController(ctx: ClientContext): DeciLoopConfigController {
  return new DeciLoopConfigController(
    ctx.configForms.get(SETTINGS_NS),
    ctx.remote,
    // The follow preview reads the same global model document the Models page edits.
    formOf<Record<string, unknown>>(ctx, MAIN_MODEL_NS),
  )
}
