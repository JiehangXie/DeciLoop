/**
 * DeciLoop's per-step decision policy, consulted by the vendored agent loop in
 * preStep, before the step's surface is assembled.
 *
 * Intent and focus decisions use the captured tools and admitted history.
 * The driver commits the resulting context and audit only when a step enters.
 * @module deciloop/host/step-policy
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Message, UserMessage } from '@deepseek-ai/dsh-llm'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { renderSkillContent } from '@deepseek-ai/dsh-skill'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { declarationsOf, type ToolSet } from './tool-set.ts'
export { narrowToolSet } from './tool-set.ts'
import {
  DecisionError, isDecisionError, isRecord,
  type DecisionClient, type DecisionResult,
} from '../protocol/index.ts'
import {
  DECISION_RECORD_TYPE,
  type DecisionKind, type EffectRecord, type QuestionRecord, type RelevanceScope, type ToolScore,
} from '../shared/contract.ts'
import { readCatalog, type Catalog } from './catalog.ts'
import { DecisionGate } from './gate.ts'
import {
  applyFocus, applyIntent, focusPlan, intentPlan, requestPlan,
  type Answers, type DecisionPlan, type FocusOutcome, type IntentOutcome,
} from './questions.ts'
import { effect, questionRecord, recordOf, type UnplacedRecord } from './record.ts'
import { FOCUS_MAX_CHARS, focusBudget, PROTECTED_TOOLS, TOOL_ROUTER_NAME, type Settings } from './settings.ts'
import {
  buildState, capabilityRequestOf, directlyCalledTools, fitState, injectedContextOf, isHumanMessage,
  latestBatchHasEvidence, previousStepOf, stateChars, type CapabilityRequest,
  type DecisionState, type StepPosition,
} from './state.ts'
import { routedToolGuidance, type ToolRouter } from './tool-router.ts'

/** What the per-step policy needs from the plugin. */
export interface DecisionDeps {
  /** Plugin context, which reaches the optional skill and working-directory services. */
  readonly ctx: Context;
  /**
   * The decision client for the current endpoint and model; live settings may
   * swap it between decisions. `follow` asks the model route the selection
   * names through the Harness LLM service.
   */
  readonly client: (selection?: Readonly<ModelSelection>) => DecisionClient;
  /** The configured key, resolved fresh per decision; empty when none is set. */
  readonly key: () => Promise<string>;
  /**
   * Whether that key is required before a decision runs. `follow` borrows the
   * main route's credential through the LLM service and is always ready.
   */
  readonly requiresKey: boolean;
  readonly budgetedFollow: boolean;
  readonly settings: Settings;
  /** Deadline of one routing-side lookup, so a stuck provider cannot hold a step. */
  readonly timeoutMs: () => number;
  /** Shared by every agent: caps concurrent requests and pauses optional ones after a rate-limit refusal. */
  readonly gate: DecisionGate;
  /** Reports a fault without disturbing the turn. */
  readonly warn: (message: string) => void;
  /** Reports the idle state; the plugin throttles it, since a missing key would otherwise repeat per step. */
  readonly idle: (message: string) => void;
}

/** The runtime face the plugin row provides on its context. */
export interface DecisionRuntime extends DecisionDeps {
  readonly router: ToolRouter;
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * DeciLoop's decision runtime, provided by the plugin while it runs. The
     * vendored loop reaches it through `ctx.get('deciloop')`; declaring the key
     * keeps that read typed instead of casting at the call site.
     */
    deciloop?: DecisionRuntime
  }
}

/** What one preStep does with the step it is preparing. */
export interface StepPolicy {
  /** Model-facing additions that carry instructions. */
  readonly notes: readonly UserMessage[];
  readonly keep: ReadonlySet<string> | undefined;
  readonly startsRequestSeries?: true;
  /**
   * Omit optional runtime-context contributions from this step's assembly.
   * DeCiLoop sets it when no decidable tool remains, so sandbox/approval/
   * harness-development prose cannot tax a step that cannot act.
   */
  readonly suppressRuntimeContext?: boolean;
  /** Commit the policy state and audit after request preparation and message admission. */
  commit(toolSet: ToolSet): void;
}

/** Shown when a turn would have asked but no key is configured. */
const IDLE_MESSAGE = 'DeciLoop is idle: no API key is configured. Set it on the plugin\'s configuration page (Plugins > DeciLoop) or under DECISION_API_KEY'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'deciloop-guidance': { readonly kind: 'deciloop-guidance'; readonly form: 'notice'; readonly summary: string };
  }
}

/** What a decision concluded; every record carries it. */
interface Outcome {
  readonly relevance: readonly ToolScore[];
  readonly effects: readonly EffectRecord[];
}

/** A decision that answered. */
interface Answered<T extends Outcome> {
  readonly record: UnplacedRecord;
  readonly outcome: T;
}

/** A decision that failed. */
interface Failed {
  readonly record: UnplacedRecord;
  readonly error: DecisionError;
}

/** The part of the working-directory service the skill lookup needs. */
interface WorkingDirectoryLike {
  ensure(agent: Agent, signal?: AbortSignal): Promise<string>;
}

/** Decision state DeciLoop keeps for one agent's current turn. */
interface TurnState {
  /** The turn being tracked. */
  turn: number;
  /** Every tool the agent can see while no decision narrows the list. */
  unrestricted: readonly string[];
  declarations: readonly ToolDefinition[];
  /** Tools the current decision hides from the model. */
  hidden: ReadonlySet<string>;
  /** Names and on-demand MCP services chosen by the first decision of this task. */
  pool?: { readonly names: ReadonlySet<string>; readonly servers: ReadonlySet<string> };
  catalog?: Catalog;
  routing: NonNullable<UnplacedRecord['toolRouting']>;
  route: string;
  /** Previous distinct tool evidence considered by focus. */
  focusEvidence?: string;
  /** The capability request already answered for this turn. */
  lastRequest?: string;
  /** On-demand MCP servers the model was told to load. */
  readonly steered: Set<string>;
}

/** Decision state per agent; the turn's, discarded when a new turn opens. */
const states = new WeakMap<Agent, TurnState>()

type PolicyResult = Omit<StepPolicy, 'commit' | 'startsRequestSeries'> & { readonly record?: UnplacedRecord }

/** Whether a failure is the caller's cancellation rather than a fault. */
function cancelled(error: unknown, signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true || (isDecisionError(error) && error.code === 'ABORTED')
}

/** The decision error behind any thrown value. */
function failureOf(error: unknown): DecisionError {
  if (isDecisionError(error)) return error
  return new DecisionError('BAD_RESPONSE', error instanceof Error ? error.message : String(error), { cause: error })
}

/**
 * Run one routing-side lookup under the decision deadline. Scoring clients
 * already time their own attempts; catalog discovery and skill loading are
 * local provider calls that could otherwise hold a step indefinitely.
 * @param deps - plugin services.
 * @param signal - the step's cancellation.
 * @param work - the lookup, given the combined signal.
 * @returns what the lookup returned.
 */
async function bounded<T>(
  deps: DecisionDeps,
  signal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = new AbortController()
  const ms = Math.max(1, deps.timeoutMs())
  const timer = setTimeout(() => {
    deadline.abort(new DecisionError('TIMEOUT', `routing lookup exceeded ${ms} ms`))
  }, ms)
  const combined = signal === undefined ? deadline.signal : AbortSignal.any([signal, deadline.signal])
  let rejectAbort: ((reason: unknown) => void) | undefined
  const aborted = new Promise<never>((_, reject) => { rejectAbort = reject })
  const abort = (): void => { rejectAbort?.(combined.reason) }
  combined.addEventListener('abort', abort, { once: true })
  try {
    // Race the lookup rather than only aborting its signal: a provider that
    // ignores cancellation must not hold the step past the deadline either.
    combined.throwIfAborted()
    return await Promise.race([work(combined), aborted])
  } finally {
    clearTimeout(timer)
    combined.removeEventListener('abort', abort)
  }
}

/**
 * Ask the decision model one plan and record what came back.
 * @param deps - plugin services.
 * @param selection - the selected main model route, which the `follow` interface matches.
 * @param kind - which decision point ran.
 * @param position - the step the decision belongs to.
 * @param scope - which tools were scored.
 * @param threshold - probability a scored tool had to clear.
 * @param state - what the questions are about.
 * @param plan - the questions.
 * @param signal - cancels the decision.
 * @param interpret - turns the answers into effects and relevance.
 * @returns the answered decision, the failure, or undefined when idle or cancelled.
 */
async function decide<T extends Outcome>(
  deps: DecisionDeps,
  selection: Readonly<ModelSelection> | undefined,
  kind: DecisionKind,
  position: StepPosition,
  scope: RelevanceScope,
  threshold: number,
  state: DecisionState,
  plan: DecisionPlan,
  signal: AbortSignal | undefined,
  interpret: (answers: Answers) => T,
): Promise<Answered<T> | Failed | undefined> {
  const client = deps.client(selection)
  const startedAt = Date.now()
  const head = {
    v: 1 as const,
    id: randomUUID(),
    kind,
    turn: position.turn,
    step: position.step,
    seq: 0,
    time: 0,
    model: client.model,
    stateChars: stateChars(state),
    relevanceOf: scope,
    threshold,
  }
  const questionRecords = (answers: Answers): readonly QuestionRecord[] =>
    plan.specs.map(spec => questionRecord(spec.id, spec.domain, spec.question, answers[spec.id], spec.labels))
  try {
    const result: DecisionResult = await deps.gate.run(() => client.decide({ state, questions: plan.questions }, signal), signal)
    const outcome = interpret(result.answers)
    return {
      record: {
        ...head,
        model: result.model,
        elapsedMs: Date.now() - startedAt,
        attempts: result.attempts,
        inputTokens: result.usage?.input_tokens ?? null,
        ...(result.usage?.cache_read_tokens === undefined ? {} : { cacheReadTokens: result.usage.cache_read_tokens }),
        relevance: outcome.relevance,
        questions: questionRecords(result.answers),
        effects: outcome.effects,
        toolSet: null,
        exchange: result.exchange,
        error: null,
      },
      outcome,
    }
  } catch (error: unknown) {
    if (cancelled(error, signal)) return undefined
    const failure = failureOf(error)
    if (failure.code === 'RATE_LIMITED') deps.gate.throttle(failure.retryAfterMs)
    return {
      record: {
        ...head,
        threshold: null,
        elapsedMs: Date.now() - startedAt,
        attempts: failure.attempt ?? 0,
        inputTokens: null,
        relevance: [],
        questions: questionRecords({}),
        effects: [effect('failed', `The decision failed (${failure.code}); the full tool list stays visible`)],
        toolSet: null,
        error: { code: failure.code, message: failure.message },
      },
      error: failure,
    }
  }
}

/** How the model loads an on-demand server's tools; empty when none was picked. */
function steerInstruction(servers: readonly string[], routed: boolean): string {
  if (servers.length === 0) return ''
  const loaders = servers.map(name => `\`mcp__${name}__load_tools\``).join(' and ')
  if (routed) return `To load the selected MCP tools, use ${TOOL_ROUTER_NAME} to describe and call ${loaders}.`
  return `To use ${servers.map(name => `MCP server ${name}`).join(', ')}, call ${loaders} with the names of the tools the task needs.`
}

/** Skills with instructions still present on the current turn's surface. */
function visibleSkills(agent: Agent): ReadonlySet<string> {
  const session = agent.session
  const events = session.snapshotEvents()
  const surface = new Set(session.surface.nodes)
  const names = new Set<string>()
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!
    if (event.type === 'turn/start') break
    if (event.type !== 'user/message' || !surface.has(event.seq)) continue
    const source: unknown = event.data.source
    if (isRecord(source) && source.kind === 'skill-invocation'
      && source.form === 'instructions' && typeof source.name === 'string') names.add(source.name)
  }
  return names
}

/**
 * Load the instructions of each skill the same way the `skill` tool does, as messages for the step.
 * @param deps - plugin services.
 * @param agent - the agent whose turn loads the skills.
 * @param visible - skills with instructions already admitted.
 * @param names - skills the decision picked.
 * @param signal - cancels the lookup.
 * @returns one message per skill loaded now; a skill already in view adds none.
 */
async function loadSkills(
  deps: DecisionDeps,
  agent: Agent,
  visible: ReadonlySet<string>,
  names: readonly string[],
  signal: AbortSignal | undefined,
): Promise<UserMessage[]> {
  const registry = deps.ctx.get('skills')
  if (registry === undefined || names.length === 0) return []
  const messages: UserMessage[] = []
  for (const name of names) {
    if (visible.has(name)) continue
    const skill = await (async () => {
      try {
        return await bounded(deps, signal, async runSignal => {
          const cwd = await (deps.ctx.get('workingDirectory') as WorkingDirectoryLike | undefined)?.ensure(agent, runSignal)
          return await registry.get(name, { cwd, signal: runSignal, scope: agent })
        })
      } catch (error: unknown) {
        signal?.throwIfAborted()
        deps.warn(`skill "${name}" could not be loaded: ${error instanceof Error ? error.message : String(error)}`)
        return undefined
      }
    })()
    if (skill === undefined) {
      deps.warn(`skill "${name}" was decided but not found; nothing was loaded`)
      continue
    }
    messages.push(createUserMessage({
      content: [{ type: 'text', text: renderSkillContent(skill) }],
      source: { kind: 'skill-invocation', name, form: 'instructions' },
    }))
  }
  return messages
}

const noPolicy: PolicyResult = { notes: [], keep: undefined }

/** The actual tool set in force, independent of the shortlist used for advice. */
function toolSetOf(state: TurnState): NonNullable<UnplacedRecord['toolSet']> {
  const hidden = state.routing === 'advice' ? new Set<string>() : state.hidden
  return {
    total: state.unrestricted.length,
    kept: state.unrestricted.filter(name => !hidden.has(name)),
    hidden: [...hidden],
    pinned: PROTECTED_TOOLS.filter(name => state.unrestricted.includes(name)),
  }
}

function keepOf(state: TurnState): ReadonlySet<string> | undefined {
  if (state.routing === 'advice' || state.hidden.size === 0) return undefined
  return new Set(state.unrestricted.filter(name => !state.hidden.has(name)))
}

function toolsInPool(state: TurnState | undefined, available: readonly string[]): readonly string[] {
  const pool = state?.pool
  if (pool === undefined) return available
  const names = new Set(pool.names)
  // Plugin tools and tools a loaded skill enables register during the turn.
  // They join the task scope even though the first decision could not see
  // them; only MCP tools stay gated by their server's first-step selection.
  for (const name of available) if (!name.startsWith('mcp__')) names.add(name)
  // An on-demand service selected at intent first exposes a loader, then its definitions.
  for (const tool of state?.catalog?.tools ?? []) {
    if (tool.server !== undefined && pool.servers.has(tool.server)) names.add(tool.name)
  }
  return available.filter(name => names.has(name))
}

function alreadyAdmitted(agent: Agent, state: TurnState): readonly string[] {
  if (state.routing !== 'additions') return []
  const header = agent.session.requestHeader()
  if (header === undefined || JSON.stringify([header.config.provider, header.config.model]) !== state.route) return []
  return (header.tools ?? []).map(tool => tool.name)
}

async function resultOf(
  deps: DecisionDeps,
  agent: Agent,
  state: TurnState,
  decided: Answered<IntentOutcome | FocusOutcome> | Failed | undefined,
  skills: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<PolicyResult> {
  if (decided === undefined || 'error' in decided) {
    state.hidden = new Set()
    if (decided === undefined) return noPolicy
    deps.warn(`${decided.record.kind} decision failed: ${decided.error.message}`)
    return {
      ...noPolicy,
      record: { ...decided.record, toolRouting: state.routing, toolSet: state.routing === 'router' ? toolSetOf(state) : null },
    }
  }
  const { outcome, record } = decided
  const steer = outcome.steer.filter(name => !state.steered.has(name))
  for (const name of steer) state.steered.add(name)
  const loaded = await loadSkills(deps, agent, skills, outcome.skills, signal)
  const loadedNames = new Set(loaded.flatMap(message => message.source.kind === 'skill-invocation' ? [message.source.name] : []))
  const effects = outcome.effects.filter(item =>
    (item.kind !== 'skill-preloaded' || item.names.some(name => loadedNames.has(name)))
    && (item.kind !== 'mcp-steered' || steer.length > 0))
  let recommendation = ''
  if (state.routing === 'advice') {
    const recommended = effects.flatMap(item => {
      if (item.kind === 'tools-kept' || item.kind === 'tools-revealed') return item.names
      if (item.kind === 'mcp-activated') {
        return state.catalog?.servers.filter(server => item.names.includes(server.name)).flatMap(server => server.toolNames) ?? []
      }
      return []
    }).slice(0, 8)
    for (let index = effects.length - 1; index >= 0; index--) {
      const item = effects[index]!
      if (item.kind === 'tools-kept' || item.kind === 'tools-revealed' || item.kind === 'mcp-activated') effects.splice(index, 1)
    }
    if (recommended.length > 0) {
      recommendation = `For the current task, consider these tools: ${recommended.map(name => `\`${name}\``).join(', ')}.`
      effects.push(effect('tools-recommended', recommendation, recommended))
    }
  }
  const keep = keepOf(state)
  const shortlist = state.routing === 'router'
    ? routedToolGuidance(state.declarations, outcome.relevance
      .filter(item => item.kind === 'tool' && item.pYes >= (record.threshold ?? 1) && (keep?.has(item.name) ?? true))
      .map(item => item.name))
    : ''
  const guidance = [recommendation, steerInstruction(steer, state.routing === 'router'), shortlist].filter(Boolean).join(' ')
  const notes = guidance === '' ? loaded : [...loaded, createUserMessage({
    content: [{ type: 'text', text: guidance }],
    source: { kind: 'deciloop-guidance', form: 'notice', summary: 'DeciLoop tool guidance' },
  })]
  // With no decidable tool left, the optional runtime-context snapshot (sandbox,
  // approval, harness-development, web-surface prose) cannot guide any action.
  const kept = keep ?? new Set(state.unrestricted)
  const suppressRuntimeContext = [...kept].every(name => PROTECTED_TOOLS.includes(name))
  return {
    notes,
    keep,
    ...(suppressRuntimeContext ? { suppressRuntimeContext: true } : {}),
    record: {
      ...record,
      toolRouting: state.routing,
      toolSet: toolSetOf(state),
      effects: effects.length === 0 ? [effect('unchanged', 'No change')] : effects,
    },
  }
}

/**
 * The intent decision: what this turn needs, decided before the model's first step.
 * @param deps - plugin services.
 * @param agent - the agent whose turn opens.
 * @param state - the fresh turn state.
 * @param selection - the selected main model route.
 * @param position - the step the decision precedes.
 * @param claimed - messages admitted at this step.
 * @param signal - the step's cancellation.
 * @param declarations - tools captured for this step.
 * @returns the applied routing and its audit.
 */
async function runIntent(
  deps: DecisionDeps,
  agent: Agent,
  state: TurnState,
  selection: Readonly<ModelSelection>,
  position: StepPosition,
  claimed: readonly Message[],
  signal: AbortSignal,
  declarations: readonly ToolDefinition[],
): Promise<PolicyResult> {
  const catalog = await bounded(deps, signal, runSignal => readCatalog(deps.ctx, agent, declarations, runSignal))
  state.catalog = catalog
  state.hidden = new Set()
  delete state.focusEvidence
  const skills = visibleSkills(agent)
  const budget = deps.settings.state
  const messages = agent.session.deriveMessages()
  const injected = injectedContextOf(messages, budget)
  const built = buildState(agent, position, claimed, {
    visible: state.unrestricted.length,
    total: state.unrestricted.length,
    loadedSkills: [...skills],
    ...(injected === undefined ? {} : { injected }),
  }, budget, messages)
  const plan = intentPlan(catalog, deps.settings)
  if (plan.scored.length === 0 && plan.specs.length === 0) return noPolicy
  const decided = await decide(deps, selection, 'intent', position, 'all', deps.settings.tools.keepAt, fitState(built, budget.maxChars), plan, signal,
    answers => applyIntent(answers, plan, catalog, deps.settings))
  if (decided !== undefined && 'outcome' in decided) {
    const keep = new Set([...decided.outcome.kept, ...alreadyAdmitted(agent, state)])
    if (state.routing === 'router') {
      const deferred = new Set(deps.settings.mcp.enabled
        ? decided.outcome.steer
        : catalog.servers.filter(server => server.onDemand).map(server => server.name))
      const activated = new Set(decided.outcome.effects.filter(item => item.kind === 'mcp-activated').flatMap(item => item.names))
      for (const tool of catalog.tools) {
        if (tool.loader === true && tool.server !== undefined && !deferred.has(tool.server) && !activated.has(tool.server)) keep.delete(tool.name)
      }
      // The decision narrows the next step's candidates; it does not cut the
      // non-MCP capability scope. Plugin- and skill-provided tools that
      // appear later, or that the initial decision hid, stay discoverable and
      // callable. MCP tools keep their server-selection gate.
      const scope = [...state.unrestricted].filter(name => !name.startsWith('mcp__') || keep.has(name))
      state.pool = { names: new Set(scope), servers: deferred }
    }
    // An addition-only route would have to rebuild when adding to an empty baseline.
    if (state.routing !== 'additions' || state.unrestricted.some(name => keep.has(name))) {
      state.hidden = new Set(state.unrestricted.filter(name => !keep.has(name)))
    }
  }
  return resultOf(deps, agent, state, decided, skills, signal)
}

/**
 * The step-boundary decision: what the results so far call back into reach. The
 * previous step's results are already in the history this preStep reads.
 * @param deps - plugin services.
 * @param agent - the agent mid-turn.
 * @param state - the agent's turn state.
 * @param selection - the selected main model route.
 * @param position - the step the decision precedes.
 * @param signal - the step's cancellation.
 * @param promoted - hidden tools the previous step called directly.
 * @returns the policy for the coming step.
 */
async function runFocus(
  deps: DecisionDeps,
  agent: Agent,
  state: TurnState,
  selection: Readonly<ModelSelection>,
  position: StepPosition,
  signal: AbortSignal,
  promoted: readonly string[] = [],
): Promise<PolicyResult> {
  const currentCatalog = state.catalog
  const unchanged = { notes: [], keep: keepOf(state) }
  if (currentCatalog === undefined || !deps.gate.spare) return unchanged
  const replace = state.routing === 'router'
  const messages = agent.session.deriveMessages()
  const pool = new Set(state.unrestricted)
  if (replace && !latestBatchHasEvidence(messages, pool)) return unchanged
  const skills = visibleSkills(agent)
  const catalog = replace ? {
    tools: currentCatalog.tools.filter(tool => pool.has(tool.name)),
    servers: currentCatalog.servers.filter(server => !server.onDemand)
      .map(server => ({ ...server, toolNames: server.toolNames.filter(name => pool.has(name)) }))
      .filter(server => server.toolNames.length > 0),
    skills: [],
  } : currentCatalog
  const eligible = replace
    ? new Set(state.unrestricted.filter(name =>
      !PROTECTED_TOOLS.includes(name) && !state.hidden.has(name) && !promoted.includes(name)))
    : state.hidden
  const budget = focusBudget(deps.settings.state)
  // The previous step's actual calls and bounded results are shared by the questions.
  const previous = previousStepOf(messages, budget)
  const injected = injectedContextOf(messages, budget)
  const plan = focusPlan(catalog, deps.settings, eligible, skills, state.steered, replace)
  if (plan.scored.length === 0 && plan.specs.length === 0) return unchanged
  const built = buildState(agent, position, [], {
    visible: state.routing === 'advice' ? state.unrestricted.length : state.unrestricted.length - state.hidden.size,
    total: state.unrestricted.length,
    hidden: state.routing === 'advice' ? [] : [...state.hidden],
    loadedSkills: [...skills],
    ...(previous === undefined ? {} : { previous }),
    ...(injected === undefined ? {} : { injected }),
  }, budget, messages)
  const recentToolResults = []
  for (let index = built.recent.length - 1; index >= 0; index--) {
    const item = built.recent[index]!
    if (item.role !== 'tool') break
    recentToolResults.unshift(item)
  }
  if (recentToolResults.length === 0) return unchanged
  const latestCall = built.recent.at(-recentToolResults.length - 1)
  const evidence = JSON.stringify([latestCall?.calls, recentToolResults])
  if (evidence === state.focusEvidence) return unchanged
  state.focusEvidence = evidence
  const decided = await decide(deps, selection, 'focus', position, replace ? 'all' : 'hidden', deps.settings.tools.revealAt, fitState(built, Math.min(FOCUS_MAX_CHARS, deps.settings.state.maxChars)), plan, signal,
    answers => applyFocus(answers, plan, catalog, deps.settings, eligible, replace))
  if (decided !== undefined && 'outcome' in decided) {
    // A tool the model called directly is kept for the coming step without
    // being asked about again: the call is stronger evidence than an estimate,
    // so the shortlist starts from the call instead of re-scoring it.
    const marks = promoted.length === 0 ? decided.outcome.effects : [
      ...decided.outcome.effects.filter(item => item.kind !== 'unchanged'
        && !(item.kind === 'tools-kept' && item.names.length === 0)),
      effect('tools-revealed', `Kept ${promoted.join(', ')} because the model called it directly`, promoted),
    ]
    const revealed = new Set(decided.outcome.reveal)
    const reassessed = replace ? new Set([...state.hidden, ...eligible]) : state.hidden
    state.hidden = new Set([...reassessed].filter(name => !revealed.has(name)))
    return resultOf(deps, agent, state, { ...decided, outcome: { ...decided.outcome, reveal: [...revealed], effects: marks } }, skills, signal)
  }
  // A failed or cancelled decision leaves the hidden set as it was, including
  // any direct-call promotions already applied before this boundary.
  return resultOf(deps, agent, state, decided, skills, signal)
}

/**
 * The decision an explicit capability request triggers: score only what is
 * still hidden against the need the main model stated. This runs even in
 * `turn` mode, because a request is the model's own signal that the fixed
 * per-turn shortlist no longer covers the work.
 * @param deps - plugin services.
 * @param agent - the agent mid-turn.
 * @param state - the agent's turn state.
 * @param selection - the selected main model route.
 * @param position - the step the decision precedes.
 * @param request - the stated need and the call that carried it.
 * @param signal - the step's cancellation.
 * @returns the policy for the coming step.
 */
async function runRequest(
  deps: DecisionDeps,
  agent: Agent,
  state: TurnState,
  selection: Readonly<ModelSelection>,
  position: StepPosition,
  request: CapabilityRequest,
  signal: AbortSignal,
): Promise<PolicyResult> {
  const catalog = state.catalog
  const unchanged = { notes: [], keep: keepOf(state) }
  // With no catalog or a service that just refused a request for rate
  // limiting, the request stays pending for a later step instead of spending
  // the turn on a decision that cannot answer.
  if (catalog === undefined || !deps.gate.spare) return unchanged
  const messages = agent.session.deriveMessages()
  const skills = visibleSkills(agent)
  const budget = focusBudget(deps.settings.state)
  const previous = previousStepOf(messages, budget)
  const injected = injectedContextOf(messages, budget)
  const plan = requestPlan(catalog, deps.settings, state.hidden, skills, state.steered)
  // The request is answered once, whether it found anything or not: repeating
  // the same failing request every step would only multiply the cost.
  state.lastRequest = request.id
  if (plan.scored.length === 0 && plan.specs.length === 0) return unchanged
  const built = buildState(agent, position, [], {
    visible: state.routing === 'advice' ? state.unrestricted.length : state.unrestricted.length - state.hidden.size,
    total: state.unrestricted.length,
    hidden: state.routing === 'advice' ? [] : [...state.hidden],
    loadedSkills: [...skills],
    request: request.need,
    ...(previous === undefined ? {} : { previous }),
    ...(injected === undefined ? {} : { injected }),
  }, budget, messages)
  const decided = await decide(deps, selection, 'focus', position, 'hidden', deps.settings.tools.revealAt,
    fitState(built, Math.min(FOCUS_MAX_CHARS, deps.settings.state.maxChars)), plan, signal,
    answers => applyFocus(answers, plan, catalog, deps.settings, state.hidden))
  if (decided !== undefined && 'outcome' in decided) {
    const revealed = new Set(decided.outcome.reveal)
    state.hidden = new Set([...state.hidden].filter(name => !revealed.has(name)))
  }
  const policy = await resultOf(deps, agent, state, decided, skills, signal)
  if (policy.record === undefined) return policy
  // The audit names why this boundary ran and what the model said it needed.
  return { ...policy, record: { ...policy.record, trigger: 'request' as const, request: request.need } }
}

async function routingOf(deps: DecisionDeps, agent: Agent, selection: Readonly<ModelSelection>, signal: AbortSignal): Promise<TurnState['routing']> {
  if (deps.settings.tools.surface === 'filter') return 'filter'
  try {
    const model = await agent.ctx.llm.resolveModelInfo(selection.provider, selection.model, signal)
    if (model.toolUpdate === 'in-history') return 'filter'
    if (model.toolUpdate === 'addition-only') return 'additions'
  } catch (error: unknown) {
    signal.throwIfAborted()
    deps.warn(`tool update capability unavailable: ${error instanceof Error ? error.message : String(error)}`)
  }
  return 'advice'
}

/** Whether the session's latest admitted decision ended in an error. */
function lastDecisionFailed(agent: Agent): boolean {
  let failed = false
  for (const event of agent.session.snapshotEvents()) {
    if (pluginRecordOf(event)?.type !== DECISION_RECORD_TYPE) continue
    const record = recordOf(event)
    if (record !== undefined && record !== null) failed = record.error !== null
  }
  return failed
}

export function captureDecisionTools(
  captured: ToolSet,
  agent: Agent,
  claimed: readonly UserMessage[] = [],
): { step: ToolSet; skipDecision: boolean } {
  const deps = agent.ctx.get('deciloop')
  if (deps === undefined) return { step: captured, skipDecision: false }
  const settings = deps.settings
  const budget = deps.budgetedFollow ? { needsSkillTool: settings.skills.enabled && deps.ctx.get('skills') !== undefined } : undefined
  const freshTurn = claimed.some(isHumanMessage)
  // A native surface chosen after a decision error is a fallback, not a
  // deliberate cheap-catalog choice: a new human turn may try the router again.
  const retryNative = freshTurn && lastDecisionFailed(agent)
  const mode = !settings.enabled ? 'off' : settings.tools.surface === 'filter' ? 'filter' : 'cache'
  return deps.router.capture(captured, agent, mode, budget, freshTurn, retryNative)
}

/**
 * Decide what the step being prepared carries. Called by the vendored agent
 * loop in preStep, before the step's surface is assembled.
 * @param agent - the agent whose step is being prepared.
 * @param claimed - messages this step claims from the inbox.
 * @param position - the turn and step being prepared.
 * @param signal - cancels the decision together with the step.
 * @param captured - the root's entries before applying the step policy.
 * @param selection - the selected main model route.
 * @returns the policy for the step, or undefined to leave the step untouched.
 */
export async function prepareDecisionStep(
  agent: Agent,
  claimed: readonly UserMessage[],
  position: { turn: number; step: number },
  signal: AbortSignal,
  captured: ToolSet,
  selection: Readonly<ModelSelection>,
): Promise<StepPolicy | undefined> {
  const deps = agent.ctx.get('deciloop')
  if (deps === undefined || !deps.settings.enabled) return undefined
  const router = deps.router.hasEntry(captured, agent) ? deps.router : undefined
  const declarations = declarationsOf(captured, agent).filter(definition => router === undefined || definition.name !== TOOL_ROUTER_NAME)
  const available = declarations.map(definition => definition.name)
  const existing = states.get(agent)
  const route = JSON.stringify([selection.provider, selection.model])
  const opens = existing === undefined || existing.turn !== position.turn || existing.route !== route
    || (existing.routing === 'router') !== (router !== undefined)
  const first = opens || claimed.some(isHumanMessage)
  const previousHeader = agent.session.requestHeader()
  const startsRequestSeries = router !== undefined && previousHeader !== undefined
    && previousHeader.tools?.some(tool => tool.name === TOOL_ROUTER_NAME) !== true
  const policyFor = (result: PolicyResult, state?: TurnState, useRouter = router !== undefined): StepPolicy | undefined => {
    if (state === undefined && router === undefined) return undefined
    return {
      notes: result.notes,
      keep: useRouter && router !== undefined ? router.directNames(captured, agent) : result.keep,
      ...(useRouter && startsRequestSeries ? { startsRequestSeries: true } : {}),
      ...(result.suppressRuntimeContext === true ? { suppressRuntimeContext: true } : {}),
      commit(toolSet) {
        if (useRouter) router?.bind(toolSet, captured, new Set(toolsInPool(state, available)), result.keep, deps.budgetedFollow)
        if (state !== undefined) states.set(agent, state)
        if (result.record === undefined) return
        try {
          appendPluginRecord(agent.session, DECISION_RECORD_TYPE, result.record)
        } catch (error: unknown) {
          deps.warn(`decision audit could not be recorded: ${error instanceof Error ? error.message : String(error)}`)
        }
      },
    }
  }
  let prepared: TurnState | undefined
  try {
    // A followed main model carries its own credential; only a fixed decision
    // endpoint waits for the separate key.
    const hasKey = !deps.requiresKey || (await deps.key()) !== ''
    if (!hasKey) {
      deps.idle(IDLE_MESSAGE)
      if (router === undefined) {
        states.delete(agent)
        return undefined
      }
    }
    signal.throwIfAborted()
    const state: TurnState = first
      ? {
        turn: position.turn,
        unrestricted: available,
        declarations,
        hidden: new Set(),
        route,
        routing: router === undefined ? await routingOf(deps, agent, selection, signal) : 'router',
        steered: new Set(),
        ...(router === undefined ? {} : { pool: { names: new Set(available), servers: new Set<string>() } }),
      }
      : { ...existing, declarations, steered: new Set(existing.steered) }
    prepared = state
    if (!first) {
      if ((router !== undefined || deps.settings.mode === 'adaptive')
        && (existing.declarations.length !== declarations.length
          || declarations.some((definition, index) => definition !== existing.declarations[index]))) {
        state.catalog = await bounded(deps, signal, runSignal =>
          readCatalog(deps.ctx, agent, declarations, runSignal, router === undefined))
      }
      state.unrestricted = toolsInPool(state, available)
      const current = new Set(state.unrestricted)
      const admitted = new Set(alreadyAdmitted(agent, state))
      state.hidden = new Set([...state.hidden].filter(name => current.has(name) && !admitted.has(name)))
    }
    const messages = agent.session.deriveMessages()
    // A hidden tool the model called anyway was needed after all. Return it
    // to the candidates before this boundary scores the next step, so the
    // shortlist reflects the call instead of trailing behind it.
    const promoted = first
      ? []
      : directlyCalledTools(messages, new Set(available)).filter(name => state.hidden.has(name))
    if (promoted.length > 0) {
      state.hidden = new Set([...state.hidden].filter(name => !promoted.includes(name)))
    }
    const request = first ? undefined : capabilityRequestOf(messages)
    const result = !hasKey ? noPolicy
      : first
        ? await runIntent(deps, agent, state, selection, position, claimed, signal, declarations)
        : request !== undefined && request.id !== state.lastRequest
          ? await runRequest(deps, agent, state, selection, position, request, signal)
          : deps.settings.mode === 'adaptive'
            ? await runFocus(deps, agent, state, selection, position, signal, promoted)
            : { notes: [], keep: keepOf(state) }
    if (first && previousHeader === undefined && router !== undefined && deps.budgetedFollow && result.record?.error) {
      // No request has used the router yet. Preserve direct tool schemas instead of asking the
      // main model to rediscover the catalog after the preflight decision failed.
      router.disable(agent)
      const { toolRouting: _routing, ...record } = result.record
      return policyFor({ ...result, keep: new Set(available), record: { ...record, toolSet: null } }, undefined, false)
    }
    if (router !== undefined && first) {
      state.unrestricted = toolsInPool(state, available)
      // The hidden set is the candidate difference inside that scope, so it
      // survives the reset and keeps later steps from re-scoring every tool.
    }
    return policyFor(result, state)
  } catch (error: unknown) {
    if (!cancelled(error, signal)) deps.warn(`decision did not run: ${error instanceof Error ? error.message : String(error)}`)
    if (router !== undefined) return policyFor(noPolicy, prepared ?? (first ? undefined : existing))
    states.delete(agent)
    return undefined
  }
}
