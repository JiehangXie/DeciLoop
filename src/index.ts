/**
 * DeciLoop: a System One decision model chooses, for every step of an agent,
 * which tools stay in reach, which MCP server the task needs, and which
 * skill to load; each decision is written to the session and shown live.
 *
 * The vendored driver consults the policy before assembling each step and
 * uses DSH's native request, tool update, and admission paths.
 * @module deciloop
 */

import Schema from '@deepseek-ai/schemastery'
import type { Context, Volatile } from '@deepseek-ai/cordis'
// Type-only: pulls in the official Context.agentLoop declaration the vendored
// loop satisfies, so the service's context type has one source of truth. The
// import is erased at build time; the bundle stays self-contained.
import type {} from '@deepseek-ai/dsh-agent-loop'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import AgentLoop from './vendor/dsh-loop/index.ts'
import { DecisionGate } from './host/gate.ts'
import { deciloopProjection } from './host/projection.ts'
import type { DecisionRuntime } from './host/step-policy.ts'
import { DEFAULT_SETTINGS, resolveSettings, type Settings } from './host/settings.ts'
import { createToolRouter } from './host/tool-router.ts'
import { toolResultsProjection } from './host/tool-results.ts'
import { CompletionDecisionClient, HarnessDecisionClient, SystemOneClient, type DecisionClient } from './protocol/index.ts'
import { INTERFACE_DEFAULTS, type DecisionKind } from './shared/interfaces.ts'

export const name = 'deciloop'
export const inject = ['sessionProjections', 'tools', 'llm'] as const

/** The part of the credentials service the key lookup needs. */
interface CredentialsFace {
  resolve(ref: string): Promise<{ value: string; source: string } | undefined>;
}

/** A configuration value the deployment may edit while the plugin runs. */
type Live<T> = Volatile<T> | T;
/** `follow` asks the selected main model itself; the other values name a concrete wire. */
type DecisionInterface = 'follow' | DecisionKind;

/** The plugin's configuration; every field has a default. Fields marked live apply without a restart. */
export interface Config {
  /** Run decisions at all; the vendored loop still drives the agent while disabled. */
  enabled?: boolean;
  /** `adaptive` considers fresh tool evidence; `turn` decides once per human input; live. */
  mode?: Live<Settings['mode']>;
  /** Decision backend; `follow` asks the selected main model through the Harness LLM service, live. */
  interface?: Live<DecisionInterface>;
  /** Decide selectively on the follow/cache path, or evaluate every eligible step. */
  followPolicy?: 'budgeted' | 'always';
  /** System One reasoning effort; empty defaults to `off`, so decisions never spend their answer budget thinking. */
  decisionReasoning?: Live<string>;
  /** Deprecated alias of `decisionReasoning`; kept so older profiles keep their exact choice. */
  followDecisionReasoning?: import('@deepseek-ai/dsh-llm').GenerateOptions['reasoningEffort'];
  /** Endpoint of a fixed decision interface; ignored while following the main model. */
  endpoint?: Live<string>;
  /** Model of a fixed decision interface; ignored while following the main model. */
  model?: Live<string>;
  /** Bearer token of a fixed decision interface; `follow` reuses the main route's credential. */
  apiKey?: string;
  /** Ceiling on one decision request, retries included per attempt; live. */
  timeoutMs?: Live<number>;
  /** Requests one decision sends at most; live. */
  maxAttempts?: Live<number>;
  /** Decision requests in flight at most, across every agent; live. */
  maxConcurrent?: Live<number>;
  /** Maximum parallel-safe tool calls per agent step, passed to the loop driver. */
  maxParallelToolCalls?: number;
  /** Tool routing knobs; live. */
  tools?: {
    surface?: Live<Settings['tools']['surface']>;
    keepAt?: Live<number>;
    revealAt?: Live<number>;
    maxQuestions?: Live<number>;
  };
  /** Skill routing knobs; live. */
  skills?: {
    enabled?: Live<boolean>;
    minProbability?: Live<number>;
    maxCandidates?: Live<number>;
  };
  /** MCP routing knobs; live. */
  mcp?: {
    enabled?: Live<boolean>;
    minProbability?: Live<number>;
  };
  /** Ask how consequential the requested work is; live. */
  askRisk?: Live<boolean>;
  state?: {
    taskChars?: number;
    itemChars?: number;
    recentItems?: number;
    recentChars?: number;
    maxChars?: number;
    descriptionChars?: number;
  };
}

const share = Schema.percent().min(0).max(1)

/**
 * The configuration schema. A live field's wire input is a plain string while
 * the resolved value the plugin reads is a `Volatile` reference, so the pair
 * cannot share one interface; the resolved shape is asserted once here.
 */
export const Config = Schema.object({
  enabled: Schema.boolean().default(true).description('Let the decision model narrow the tools and pick the skills of each turn'),
  mode: Schema.union(['adaptive', 'turn']).default('adaptive').volatile().description('adaptive: consider fresh tool results. turn: decide once per human input'),
  interface: Schema.union(['follow', 'systemone', 'chat_completions', 'responses']).default('follow').volatile().description('Decision backend and protocol: follow the main model, System One, Chat Completions, or Responses'),
  followPolicy: Schema.union(['budgeted', 'always']).default('budgeted').description('Budgeted keeps cheap native tool catalogs and uses compact first-step routing for large ones; adaptive focus still decides at each step with fresh tool evidence. Always runs the selected decision mode'),
  decisionReasoning: Schema.string().min(1).volatile().description('System One reasoning effort; empty means "off" so decision calls keep thinking out of their answer budget'),
  followDecisionReasoning: Schema.string().min(1).description('Deprecated alias of decisionReasoning, read only when decisionReasoning is empty'),
  endpoint: Schema.string().default('').volatile().description('Endpoint override; empty uses the interface default'),
  model: Schema.string().default('').volatile().description('Model override; empty uses the interface default'),
  apiKey: Schema.string().role('secret').default('').description('Bearer token; when empty, the DECISION_API_KEY credential reference supplies it'),
  timeoutMs: Schema.natural().min(500).max(120_000).default(20_000).volatile().description('Ceiling on one request, in milliseconds'),
  maxAttempts: Schema.natural().min(1).max(6).default(3).volatile().description('Requests one decision sends at most'),
  maxConcurrent: Schema.natural().min(1).max(16).default(4).volatile().description('Decision requests in flight at most, across every agent'),
  maxParallelToolCalls: Schema.natural().min(1).default(10).description('Maximum parallel-safe tool calls per agent step'),
  tools: Schema.object({
    surface: Schema.union(['cache', 'filter']).default('cache').volatile().description('cache: route native tools through a fixed entry to preserve the prefix. filter: narrow declarations on every model route'),
    keepAt: share.default(DEFAULT_SETTINGS.tools.keepAt).volatile().description('A tool stays in the list from this probability of being needed'),
    revealAt: share.default(DEFAULT_SETTINGS.tools.revealAt).volatile().description('Minimum relevance for a tool selected or restored at a step boundary'),
    maxQuestions: Schema.natural().min(1).max(56).default(48).volatile().description('Tools scored per decision at most'),
  }).default({}),
  skills: Schema.object({
    enabled: Schema.boolean().default(true).volatile().description('Let the decision model pick one skill to load'),
    minProbability: share.default(DEFAULT_SETTINGS.skills.minProbability).volatile().description('A skill is loaded from this probability'),
    maxCandidates: Schema.natural().min(1).max(200).default(40).volatile().description('Skills offered to the decision model at most'),
  }).default({}),
  mcp: Schema.object({
    enabled: Schema.boolean().default(true).volatile().description('Let the decision model choose the MCP servers of a turn'),
    minProbability: share.default(DEFAULT_SETTINGS.mcp.minProbability).volatile().description('A server stays in reach from this probability'),
  }).default({}),
  askRisk: Schema.boolean().default(true).volatile().description('Include a risk question in first-step decisions'),
  state: Schema.object({
    taskChars: Schema.natural().min(200).max(8000).default(1500).description('Longest human request offered, in characters'),
    itemChars: Schema.natural().min(100).max(2000).default(500).description('Longest tool result offered, in characters'),
    recentItems: Schema.natural().min(0).max(40).default(12).description('Conversation items offered'),
    recentChars: Schema.natural().min(0).max(60_000).default(7000).description('Character budget of the conversation tail'),
    maxChars: Schema.natural().min(2000).max(120_000).default(20_000).description('Hard cap on the state of an intent decision, in characters'),
    descriptionChars: Schema.natural().min(40).max(1000).default(200).description('Length of each tool or skill description offered'),
  }).default({}),
}) as unknown as Schema<Config>

/** The single credential reference the key is stored under. */
const DEFAULT_KEY_REF = 'DECISION_API_KEY'

/** Read a live configuration value that carries a default. */
function current(value: Live<string> | undefined, fallback: string): string {
  const raw = typeof value === 'string' || value === undefined ? value : value.get()
  const text = typeof raw === 'string' ? raw.trim() : ''
  return text === '' ? fallback : text
}

/** Read one live value, or undefined when the reference itself reads so. */
function liveValue<T>(value: Live<T> | undefined): T | undefined {
  if (value === undefined) return undefined
  // Primitives are already resolved; a reference is an object with `get()`.
  if (typeof value !== 'object' || value === null) return value as T
  const getter = (value as { get?: () => unknown }).get
  return typeof getter === 'function' ? getter.call(value) as T | undefined : value as T
}

/** Read the live interface kind, so a remote endpoint and its defaults switch at once. */
function currentInterface(value: Live<DecisionInterface> | undefined): DecisionInterface {
  const raw = typeof value === 'string' || value === undefined ? value : value.get()
  return raw === 'follow' || raw === 'chat_completions' || raw === 'responses' ? raw : 'systemone'
}

/**
 * Start DeciLoop: the projection, the decision runtime the loop reads, and the
 * vendored agent loop that replaces the stock driver.
 * @param ctx - plugin context.
 * @param config - the configuration with defaults applied.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const logger = ctx.logger('deciloop')
  // Every field the configuration card edits is volatile, so a save lands live.
  // Resolving on each read keeps the policy knobs current without remounting the
  // plugin or touching a request already being prepared.
  const settingsOf = (): Settings => resolveSettings({
    enabled: config.enabled,
    mode: liveValue(config.mode),
    tools: {
      surface: liveValue(config.tools?.surface),
      keepAt: liveValue(config.tools?.keepAt),
      revealAt: liveValue(config.tools?.revealAt),
      maxQuestions: liveValue(config.tools?.maxQuestions),
    },
    skills: {
      enabled: liveValue(config.skills?.enabled),
      minProbability: liveValue(config.skills?.minProbability),
      maxCandidates: liveValue(config.skills?.maxCandidates),
    },
    mcp: {
      enabled: liveValue(config.mcp?.enabled),
      minProbability: liveValue(config.mcp?.minProbability),
    },
    askRisk: liveValue(config.askRisk),
    state: config.state,
  })
  // The projection registers even while disabled, so a session keeps showing the decisions it recorded earlier.
  await ctx.sessionProjections.register(deciloopProjection)
  const toolResults = await ctx.sessionProjections.register(toolResultsProjection)
  const warn = (message: string): void => logger.warn(message)
  const budgetedFollow = () => config.followPolicy !== 'always' && currentInterface(config.interface) === 'follow'
    && liveValue(config.tools?.surface) !== 'filter'
  let live: {
    kind: DecisionInterface;
    provider?: string;
    endpoint: string;
    model: string;
    timeoutMs: number | undefined;
    maxAttempts: number | undefined;
    compact?: boolean;
    decisionReasoning?: string;
    client: DecisionClient;
  } | undefined
  const resolveKey = async (): Promise<string> => {
    const own = config.apiKey?.trim()
    if (own !== undefined && own !== '') return own
    const credentials = ctx.get('credentials') as CredentialsFace | undefined
    return (await credentials?.resolve(DEFAULT_KEY_REF))?.value.trim() ?? ''
  }
  const keyOf = (): Promise<string> => resolveKey()
  const clientOf = (selection?: Readonly<ModelSelection>): DecisionClient => {
    const asked = currentInterface(config.interface)
    // Every live knob the client captures belongs in the reuse key, or a timeout
    // edit would keep answering through the stale client.
    const timeoutMs = liveValue(config.timeoutMs)
    const maxAttempts = liveValue(config.maxAttempts)
    if (asked === 'follow') {
      // `follow` copies the selected main route whole: provider, model,
      // credential, and protocol all come from the Harness. Only the decision
      // reasoning level is separate, so System One keeps thinking out of its
      // answer budget without touching System Two's process reasoning.
      const provider = selection?.provider ?? ''
      const model = selection?.model ?? ''
      const decisionReasoning = (() => {
        const requested = (liveValue(config.decisionReasoning) ?? '').trim()
        if (requested !== '') return requested
        return config.followDecisionReasoning ?? 'off'
      })()
      const compact = budgetedFollow()
      if (live !== undefined && live.kind === 'follow' && live.provider === provider && live.model === model
        && live.timeoutMs === timeoutMs && live.maxAttempts === maxAttempts && live.compact === compact
        && live.decisionReasoning === decisionReasoning) return live.client
      // The client name mirrors the route for records; the LLM service does the wire work.
      const client = new HarnessDecisionClient({ llm: ctx.llm, provider, model, timeoutMs, maxAttempts, compact,
        reasoningEffort: decisionReasoning as import('@deepseek-ai/dsh-llm').GenerateOptions['reasoningEffort'] })
      live = { kind: 'follow', provider, endpoint: client.endpoint, model, timeoutMs, maxAttempts, compact, decisionReasoning, client }
      return client
    }
    const kind: DecisionKind = asked
    // Each kind carries its own fallbacks, so an untouched endpoint still lands somewhere sensible after a switch.
    const endpoint = current(config.endpoint, INTERFACE_DEFAULTS[kind].endpoint)
    const model = current(config.model, INTERFACE_DEFAULTS[kind].model)
    if (live !== undefined && live.kind === kind && live.endpoint === endpoint && live.model === model
      && live.timeoutMs === timeoutMs && live.maxAttempts === maxAttempts) return live.client
    const options = {
      endpoint,
      model,
      apiKey: resolveKey,
      apiKeyEnv: DEFAULT_KEY_REF,
      timeoutMs,
      maxAttempts,
    }
    live = {
      kind,
      endpoint,
      model,
      timeoutMs,
      maxAttempts,
      client: kind === 'systemone'
        ? new SystemOneClient(options)
        : new CompletionDecisionClient({
          ...options,
          wire: kind === 'responses' ? 'responses' : 'chat',
        }),
    }
    return live.client
  }
  // One skipped decision per quiet period reports the state; a decision every step would spam the log.
  let lastIdleWarn = 0
  const runtime: DecisionRuntime = {
    ctx,
    router: createToolRouter(ctx, toolResults),
    client: clientOf,
    key: keyOf,
    // A getter, not a snapshot: the card edits live fields, and a decision always
    // sees the values in force when it starts.
    get settings(): Settings { return settingsOf() },
    // Catalog and skill lookups share the decision deadline, so a stuck
    // provider cannot hold a step open after the decision service would have
    // timed out. Read live like every other knob.
    timeoutMs: () => liveValue(config.timeoutMs) ?? 20_000,
    // Only a separately configured decision endpoint needs its own key; `follow`
    // borrows the main route's credential through the LLM service.
    get requiresKey(): boolean { return currentInterface(config.interface) !== 'follow' },
    get budgetedFollow(): boolean { return budgetedFollow() },
    // The cap follows the live reference the same way.
    gate: new DecisionGate(() => liveValue(config.maxConcurrent) ?? 4),
    warn,
    idle: (message) => {
      const now = Date.now()
      if (now - lastIdleWarn < 600_000) return
      lastIdleWarn = now
      warn(message)
    },
  }
  // The vendored loop reads the runtime through the agent's context; a disabled
  // runtime leaves the loop running exactly like the stock one.
  ctx.provide('deciloop', runtime)
  // A fixed decision interface without a key cannot decide; the runtime reports
  // it when a turn would have asked. `follow` needs no separate key.
  if (currentInterface(config.interface) !== 'follow' && (config.apiKey?.trim() ?? '') === '') {
    void keyOf().then((value) => {
      if (value === '') logger.warn(`DeciLoop starts idle: no API key under ${DEFAULT_KEY_REF}. Set it on the plugin's configuration page (Plugins > DeciLoop) or in that environment variable`)
    }).catch(() => {
      // The credentials service is optional; the first decision reports what went wrong.
    })
  }
  await ctx.plugin(AgentLoop, {
    agents: [],
    maxParallelToolCalls: config.maxParallelToolCalls ?? 10,
  })
}
