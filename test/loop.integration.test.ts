/**
 * Integration tests: DeciLoop driving the real agent loop it ships, with a
 * scripted model and a scripted decision service. They check what the model
 * was allowed to see at each step — the first of a turn included — what each
 * decision was asked, and what the session and its projection recorded.
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, StreamChunk, ToolUpdate } from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime, { defineTool, type ToolRegistry } from '@deepseek-ai/dsh-tools'
import type { DeciloopView } from '../src/shared/contract.ts'
import { DECISION_RECORD_TYPE } from '../src/shared/contract.ts'
import { recordOf } from '../src/host/record.ts'
import type { SystemOneAnswer, SystemOneRequest } from '../src/protocol/index.ts'
import { DECISION_SYSTEM_PROMPT, FOLLOW_DECISION_SYSTEM_PROMPT } from '../src/protocol/index.ts'
import * as DeciLoop from '../src/index.ts'
import { TOOL_ROUTER_NAME } from '../src/host/settings.ts'
import { ScriptedAdapter, textResponse, toolCallResponse } from './support/scripted-adapter.ts'

const TOOLS = ['alpha', 'beta', 'gamma'] as const

/** What the decision service answers, as a raw HTTP response. */
type Decider = (request: SystemOneRequest) => Response

/** Relevance the scripted service gives each name, one table per decision in order. */
type Tables = readonly Record<string, number>[]

const ENDPOINT = 'https://decision.invalid/v1/systemone'

/** A tool that reports its name. */
const probe = (name: string) => defineTool({
  name,
  description: `${name} does one thing.`,
  parameters: {},
  output: { schema: { type: 'array', items: { type: 'json' } }, render: (_args, value) => value as unknown as ContentBlock[] },
  async execute() { return [{ type: 'text', text: `${name} says hi` }] },
})

/** A successful response with the given answers. */
const ok = (answers: Record<string, SystemOneAnswer>): Response =>
  new Response(JSON.stringify({ answers, model: 'test/decider', usage: { input_tokens: 120, output_tokens: 0 } }), {
    status: 200, headers: { 'content-type': 'application/json', 'x-ratelimit-limit-requests': '540', 'x-ratelimit-remaining-requests': '500' },
  })

/** An error response in the service's envelope. */
const refused = (status: number, code: string): Response =>
  new Response(JSON.stringify({ error: { code, message: `${code}: scripted`, type: 'systemone_error' } }), {
    status, headers: { 'content-type': 'application/json' },
  })

const SCORE_LEVELS = ['read-only inspection', 'edits inside the workspace', 'runs commands or installs', 'acts on outside systems', 'deletes or rewrites data']

/**
 * A service that gives each yes/no question the relevance its table names, and
 * answers every other question with a harmless middle value.
 */
const byTables = (tables: Tables, skill?: string): Decider => {
  let decision = 0
  return request => {
    const table = tables[Math.min(decision, tables.length - 1)] ?? {}
    decision += 1
    const answers: Record<string, SystemOneAnswer> = {}
    for (const [id, question] of Object.entries(request.questions)) {
      if (question.type === 'noul') {
        answers[id] = { type: 'noul', noul: table[id] ?? 0 }
      } else if (question.type === 'score') {
        answers[id] = { type: 'score', score: 1, probabilities: { '0': 0.2, '1': 0.6, '2': 0.2 }, legend: Object.fromEntries(SCORE_LEVELS.map((level, index) => [String(index), level])), confidence: 0.4 }
      } else {
        const names = Object.keys(question.criteria)
        const picked = skill !== undefined && names.includes(skill) ? skill : names[names.length - 1]!
        answers[id] = { type: 'choice', choice: picked, probabilities: Object.fromEntries(names.map(name => [name, name === picked ? 0.8 : 0.2 / (names.length - 1)])), confidence: 0.6 }
      }
    }
    return ok(answers)
  }
}

interface Mounted {
  readonly ctx: Context;
  readonly adapter: ScriptedAdapter;
  readonly decisions: SystemOneRequest[];
  readonly urls: string[];
  /** The model id each remote decision request named, as the chat transports sent them. */
  readonly models: string[];
  /** The `provider/model` route each followed decision asked, in order. */
  readonly routes: string[];
}

interface MountOptions {
  readonly script: readonly (readonly StreamChunk[])[];
  readonly decider: Decider;
  readonly config?: Record<string, unknown>;
  readonly toolUpdate?: ToolUpdate;
  /** Serve the scripted decider behind one of the remote transports, as the `completion`/`responses` interfaces send them. */
  readonly wire?: 'chat' | 'responses';
  /** The provider route the scripted adapter serves; the follow interface asks it directly. */
  readonly provider?: string;
  readonly withoutRouter?: boolean;
}

/** Contexts whose agents hide the router, as a registry without the fixed entry would. */
const noRouter = new WeakSet<Context>()

/** An agent setup that denies the router for this agent only. */
function mountNativeWithoutRouter(ctx: Context): void {
  ctx.tools.restrict({ deny: [TOOL_ROUTER_NAME] })
}

/**
 * Rebuild the decision request out of one remote request body and answer it
 * inside the same wire's envelope: what the adapter sends, played back through it.
 */
async function remoteTransport(decisions: SystemOneRequest[], decider: Decider, wire: 'chat' | 'responses', init?: RequestInit, models?: string[]): Promise<Response> {
  const body = JSON.parse(String(init?.body)) as { model?: string; messages?: { role: string; content: string }[]; input?: { role: string; content: string }[] }
  if (models !== undefined && typeof body.model === 'string') models.push(body.model)
  const items = wire === 'responses' ? body.input : body.messages
  const user = (items ?? []).find(message => message.role === 'user')?.content ?? ''
  const mark = user.indexOf('\n\nContext:\n')
  const questions = JSON.parse(user.slice('Questions:\n'.length, mark)) as SystemOneRequest['questions']
  const state = user.slice(mark + '\n\nContext:\n'.length)
  const request: SystemOneRequest = { state, questions }
  decisions.push(request)
  const service = await decider(request).json() as { answers: Record<string, SystemOneAnswer>; usage: { input_tokens: number } }
  const content = JSON.stringify({ answers: service.answers })
  return wire === 'responses'
    ? new Response(JSON.stringify({
        id: 'resp-test', object: 'response', created_at: 1, model: 'local-model', status: 'completed',
        output: [{ type: 'message', id: 'msg-test', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: content, annotations: [] }] }],
        usage: { input_tokens: service.usage.input_tokens, output_tokens: 8, total_tokens: service.usage.input_tokens + 8 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    : new Response(JSON.stringify({
        id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'local-model',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
        usage: { prompt_tokens: service.usage.input_tokens, completion_tokens: 8 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
}

/** Rebuild the decision request out of the one-shot prompt a followed main model receives. */
function followedRequestOf(options: GenerateOptions): SystemOneRequest {
  const user = options.messages.find(message => message.role === 'user')
  const text = (user?.content ?? []).flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  const mark = '\n\nContext:\n'
  const at = text.indexOf(mark)
  const rawState = text.slice(at + mark.length)
  let state: SystemOneRequest['state'] = rawState
  try { state = JSON.parse(rawState) as SystemOneRequest['state'] } catch { /* a plain-text state stays as sent */ }
  const encoded = JSON.parse(text.slice('Questions:\n'.length, at))
  const questions = Array.isArray(encoded) ? Object.fromEntries(encoded.map(([_row, type, id, instructions, criteria]) => [
    id, {
      type: { n: 'noul', c: 'choice', s: 'score' }[type as 'n' | 'c' | 's'],
      instructions,
      ...(criteria === undefined ? {} : { criteria: type === 'c' ? Object.fromEntries(criteria) : criteria }),
    },
  ])) : encoded
  return {
    questions,
    state,
  }
}

/**
 * Answer one followed decision the way the scripted service would: replay the
 * decider's answers as assistant text, or translate its refusal into the
 * Harness stream's terminal error.
 */
async function followedChunks(request: SystemOneRequest, decider: Decider): Promise<StreamChunk[]> {
  const response = decider(request)
  const body = await response.json() as { answers?: Record<string, SystemOneAnswer>; error?: { code?: string; message?: string } }
  if (!response.ok) {
    const code = response.status === 401 || response.status === 403 ? 'AUTH'
      : response.status === 429 ? 'RATE_LIMIT'
        : response.status >= 500 ? 'SERVER' : body.error?.code ?? 'UNKNOWN'
    return [{ type: 'finish', reason: { kind: 'error', failure: { code, message: body.error?.message ?? `HTTP ${response.status}` } } }]
  }
  return textResponse(JSON.stringify({ answers: body.answers ?? {} }))
}

/** The core spine, three probe tools, a scripted model, and DeciLoop — whose own driver replaces the stock loop — against a scripted service. */
async function mount(t: TestContext, options: MountOptions): Promise<Mounted> {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  if (options.withoutRouter) noRouter.add(ctx)
  await ctx.plugin(AgentRegistry)
  for (const name of TOOLS) ctx.tools.register(probe(name))
  const adapter = new ScriptedAdapter([...options.script], options.toolUpdate)
  const provider = options.provider ?? 'mock'
  ctx.llm.registerAdapter([provider], adapter)
  const decisions: SystemOneRequest[] = []
  const urls: string[] = []
  const models: string[] = []
  const routes: string[] = []
  // Following the main model means the decision is a one-shot request through
  // the same LLM service; answer it here so the scripted adapter's step list
  // stays exactly the main model's conversation.
  const followed = (options.config?.interface ?? 'follow') === 'follow'
  if (followed) {
    ctx.on('llm/stream', (request, next) => {
      if (request.system !== DECISION_SYSTEM_PROMPT && request.system !== FOLLOW_DECISION_SYSTEM_PROMPT) return next()
      return (async function* (): AsyncGenerator<StreamChunk> {
        const decision = followedRequestOf(request)
        decisions.push(decision)
        routes.push(`${request.provider}/${request.model}`)
        for (const chunk of await followedChunks(decision, options.decider)) yield chunk
      })()
    })
  }
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    urls.push(String(input))
    if (options.wire !== undefined) return remoteTransport(decisions, options.decider, options.wire, init, models)
    const request = JSON.parse(String(init?.body)) as SystemOneRequest
    decisions.push(request)
    return options.decider(request)
  })
  await ctx.plugin(DeciLoop, {
    apiKey: 'test-key', endpoint: ENDPOINT, model: 'test/decider', followPolicy: 'always', tools: { surface: 'filter' }, ...options.config,
  })
  return { ctx, adapter, decisions, urls, models, routes }
}

/** Reject if a promise does not settle in time. */
function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/** Run one turn to completion and return the agent. */
async function run(ctx: Context, text: string, provider = 'mock'): Promise<Agent> {
  const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider, model: 'mock' })
  if (noRouter.has(ctx)) agent.ctx.tools.restrict({ deny: [TOOL_ROUTER_NAME] })
  return send(ctx, agent, text)
}

/** Send one human message and wait until the agent is idle again. */
async function send(ctx: Context, agent: Agent, text: string): Promise<Agent> {
  const idle = new Promise<void>(resolve => {
    const stop = ctx.on('agent/status', ({ agent: current, status }) => {
      if (current !== agent || status !== 'idle') return
      stop()
      resolve()
    })
  })
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await within(idle, 15_000, 'the agent did not go idle')
  return agent
}

/** The questions of each decision, in order. */
const questionLists = (decisions: readonly SystemOneRequest[]): string[][] =>
  decisions.map(request => Object.keys(request.questions))

/** The state of a decision, read as the object DeciLoop sent. */
function stateOf(request: SystemOneRequest): {
  task: string;
  recent: readonly { role: string; text: string }[];
  hidden_tools?: string[];
  previous_step?: { plan?: string; calls: readonly { tool: string; args: string; status: string; result: string }[] };
} {
  return request.state as {
    task: string;
    recent: readonly { role: string; text: string }[];
    hidden_tools?: string[];
    previous_step?: { plan?: string; calls: readonly { tool: string; args: string; status: string; result: string }[] };
  }
}

/** DeciLoop's persisted audit records. */
const recordsOf = (agent: Agent) => agent.session.snapshotEvents().flatMap(event => {
  if (pluginRecordOf(event)?.type !== DECISION_RECORD_TYPE) return []
  const record = recordOf(event)
  assert.ok(record)
  assert.equal(event.ignorable, true)
  assert.equal(event.surfaceOp, undefined)
  return [record]
})

/** The published view of the agent's session. */
function viewOf(ctx: Context, agent: Agent): DeciloopView {
  return ctx.sessionProjections.snapshot(agent.session).values.deciloop as DeciloopView
}

/** The text of one model-visible message. */
function textOf(message: unknown): string {
  const content = (message as { content: readonly { type: string; text?: string }[] }).content
  return content.flatMap(block => block.type === 'text' && block.text !== undefined ? [block.text] : []).join('\n')
}

const call = (id: string, name: string) => toolCallResponse([{ id, name }])

/** A completion with no text and no tool call, as some providers return on a hiccup. */
const emptyResponse = (): StreamChunk[] => [{ type: 'finish', reason: { kind: 'stop' } }]

test('an intent decision narrows the very first step, and a step boundary may widen them again', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    script: [call('c1', 'alpha'), call('c2', 'beta'), textResponse('done')],
    decider: byTables([{ alpha: 0.9, beta: 0.05, gamma: 0.05 }, { beta: 0.9, gamma: 0.05 }, { gamma: 0.1 }]),
  })
  const agent = await run(ctx, 'sort the widgets')

  // The policy runs in preStep, before the surface is assembled: the first request already carries the kept list.
  assert.deepEqual(adapter.toolLists, [['alpha'], ['alpha', 'beta'], ['alpha', 'beta']])
  assert.deepEqual(questionLists(decisions), [['alpha', 'beta', 'gamma', 'risk'], ['beta', 'gamma'], ['gamma']])
  assert.equal(stateOf(decisions[0]!).task, 'sort the widgets')
  assert.equal(stateOf(decisions[1]!).hidden_tools?.join(), 'beta,gamma')
  // The boundary decision reads the history the previous step left, results included.
  assert.equal(stateOf(decisions[1]!).recent.at(-1)?.text, 'alpha says hi')
  // The focus question is grounded in that executed call, not asked in the abstract.
  const previous = stateOf(decisions[1]!).previous_step
  assert.equal(previous?.calls.length, 1)
  assert.equal(previous?.calls[0]?.tool, 'alpha')
  assert.equal(previous?.calls[0]?.status, 'ok')
  assert.equal(previous?.calls[0]?.result, 'alpha says hi')
  const betaQuestion = decisions[1]!.questions['beta']
  assert.ok(betaQuestion?.type === 'noul')
  assert.match(betaQuestion.instructions, /previous_step/u)

  const kinds = recordsOf(agent).map(record => ({
    kind: record.kind, hidden: record.toolSet?.hidden ?? [],
    effects: record.effects.map(item => `${item.kind}:${item.names.join('+')}`),
  }))
  assert.deepEqual(kinds, [
    { kind: 'intent', hidden: ['beta', 'gamma'], effects: ['tools-kept:alpha'] },
    { kind: 'focus', hidden: ['gamma'], effects: ['tools-revealed:beta'] },
    { kind: 'focus', hidden: ['gamma'], effects: ['unchanged:'] },
  ])
  assert.ok(adapter.requests.every(request => request.messages.every(message => !textOf(message).includes('DeciLoop decision note'))))

  const view = viewOf(ctx, agent)
  assert.deepEqual(view.decisions.map(record => record.kind), ['intent', 'focus', 'focus'])
  assert.equal(view.active, null)
  assert.equal(view.decisions[0]?.threshold, 0.4)
  assert.equal(view.decisions[1]?.threshold, 0.35)
  assert.equal(view.decisions[1]?.relevance[0]?.name, 'beta')
  assert.equal(view.decisions[0]?.questions[0]?.picked, 'edits inside the workspace')
  assert.equal(view.stats.toolsRevealed, 1)
  assert.equal(view.stats.hiddenShare, (2 / 3 + 1 / 3 + 1 / 3) / 3)
  // The registry itself was never restricted.
  assert.equal(agent.ctx.tools.getAll(agent).filter(tool => tool.name !== TOOL_ROUTER_NAME).length, TOOLS.length)
})

test('a step with no decidable tool suppresses optional runtime context', async (t) => {
  const { ctx, adapter } = await mount(t, {
    script: [textResponse('done')],
    decider: byTables([{ alpha: 0.01, beta: 0.01, gamma: 0.01 }]),
  })
  ctx.systemPrompt.context({ name: 'test:optional', order: 0, text: 'OPTIONAL_CONTEXT_SENTINEL' })
  await run(ctx, 'answer without tools')
  assert.equal(adapter.requests[0]!.messages.some(message => textOf(message).includes('OPTIONAL_CONTEXT_SENTINEL')), false)
})

test('a step that keeps a tool carries optional runtime context', async (t) => {
  const { ctx, adapter } = await mount(t, {
    script: [textResponse('done')],
    decider: byTables([{ alpha: 0.9, beta: 0.01, gamma: 0.01 }]),
  })
  ctx.systemPrompt.context({ name: 'test:optional', order: 0, text: 'OPTIONAL_CONTEXT_SENTINEL' })
  await run(ctx, 'use the alpha tool')
  assert.equal(adapter.requests[0]!.messages.some(message => textOf(message).includes('OPTIONAL_CONTEXT_SENTINEL')), true)
})

test('the completion interface drives the same narrowing over a chat-completions endpoint', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    script: [call('c1', 'alpha'), textResponse('done')],
    decider: byTables([{ alpha: 0.9, beta: 0.05, gamma: 0.05 }]),
    wire: 'chat',
    config: { interface: 'chat_completions', endpoint: 'http://127.0.0.1:30000/v1/chat/completions', model: 'local-model' },
  })
  const agent = await run(ctx, 'sort the widgets')

  // The adapter carries the same questions and state, and the loop narrows exactly as with the native interface.
  assert.deepEqual(adapter.toolLists, [['alpha'], ['alpha']])
  assert.deepEqual(questionLists(decisions), [['alpha', 'beta', 'gamma', 'risk'], ['beta', 'gamma']])
  const state = JSON.parse(String(decisions[0]!.state)) as { task: string }
  assert.equal(state.task, 'sort the widgets')
  const view = viewOf(ctx, agent)
  assert.equal(view.decisions.length, 2)
  assert.equal(view.decisions[0]?.model, 'local-model')
  assert.equal(view.decisions[0]?.toolSet?.kept.join(), 'alpha')
})

test('the responses interface drives the same narrowing over a Responses endpoint', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    script: [call('c1', 'alpha'), textResponse('done')],
    decider: byTables([{ alpha: 0.9, beta: 0.05, gamma: 0.05 }]),
    wire: 'responses',
    config: { interface: 'responses', endpoint: 'http://127.0.0.1:30000/v1/responses', model: 'local-model' },
  })
  const agent = await run(ctx, 'sort the widgets')

  assert.deepEqual(adapter.toolLists, [['alpha'], ['alpha']])
  assert.deepEqual(questionLists(decisions), [['alpha', 'beta', 'gamma', 'risk'], ['beta', 'gamma']])
  const view = viewOf(ctx, agent)
  assert.equal(view.decisions.length, 2)
  assert.equal(view.decisions[0]?.model, 'local-model')
  assert.equal(view.decisions[0]?.toolSet?.kept.join(), 'alpha')
})

test('the follow interface asks a DeepSeek route through the main model instead of a separate endpoint', async (t) => {
  const { ctx, urls, routes, decisions, adapter } = await mount(t, {
    script: [textResponse('done')],
    decider: byTables([{ alpha: 0.9, beta: 0.05, gamma: 0.05 }]),
    config: { interface: 'follow', endpoint: '', model: '' },
    provider: 'deepseek',
  })
  const agent = await run(ctx, 'sort the widgets', 'deepseek')

  // No decision endpoint is contacted: the selected route and model answer through the LLM service.
  assert.deepEqual(urls, [])
  assert.deepEqual(routes, ['deepseek/mock'])
  assert.equal(decisions.length, 1)
  assert.equal(adapter.requests.length, 1)
  assert.equal(viewOf(ctx, agent).decisions.length, 1)
})

test('the follow interface asks any user-defined route directly, without protocol detection', async (t) => {
  const { ctx, urls, routes, decisions } = await mount(t, {
    script: [textResponse('done')],
    decider: byTables([{ alpha: 0.9, beta: 0.05, gamma: 0.05 }]),
    config: { interface: 'follow', endpoint: '', model: '' },
    provider: 'my-gateway',
  })
  const agent = await run(ctx, 'sort the widgets', 'my-gateway')

  // The route's own adapter and credential serve the decision; the plugin reads no profile protocol.
  assert.deepEqual(urls, [])
  assert.deepEqual(routes, ['my-gateway/mock'])
  assert.equal(decisions.length, 1)
  assert.equal(viewOf(ctx, agent).decisions.length, 1)
})

test('the follow interface never falls back to a separate endpoint for an unknown route', async (t) => {
  const { ctx, urls, routes, decisions } = await mount(t, {
    script: [textResponse('done')],
    decider: byTables([{ alpha: 0.9, beta: 0.05, gamma: 0.05 }]),
    config: { interface: 'follow', endpoint: '', model: '' },
  })
  const agent = await run(ctx, 'sort the widgets')

  // The mock route has no catalog entry or declared protocol; it still answers because follow asks it.
  assert.deepEqual(urls, [])
  assert.deepEqual(routes, ['mock/mock'])
  assert.equal(decisions.length, 1)
  assert.equal(viewOf(ctx, agent).decisions.length, 1)
})

test('budgeted follow keeps cheap native declarations across tool results and resume', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    script: [call('c1', 'alpha'), textResponse('done')],
    decider: () => assert.fail('a native session spent a decision'),
    config: { followPolicy: 'budgeted', tools: { surface: 'cache' } },
  })
  const sessionId = brandString<SessionId>('native-budget')
  const agentOptions = { provider: 'mock', model: 'mock' }
  const handle = await ctx.agents.create({ sessionId, agentOptions })
  await send(ctx, handle.agent, 'use alpha')
  assert.deepEqual(adapter.toolLists, [TOOLS, TOOLS])
  const seed = handle.agent.session.snapshotEvents()
  await handle.dispose()
  for (let i = 0; i < 40; i++) ctx.tools.register(probe(`new_catalog_tool_with_long_name_${i}`))
  const resumed = await ctx.agents.create({ sessionId, agentOptions, seed })
  adapter.enqueue(textResponse('resumed'))
  await send(ctx, resumed.agent, 'continue after the catalog grew')
  assert.equal(decisions.length, 0)
  assert.equal(adapter.toolLists.at(-1)?.length, 43)
  assert.doesNotMatch((adapter.toolLists.at(-1) ?? []).join(' '), /deciloop_tools/u)
})

test('budgeted follow gives the main model a shortlist and spends again on an explicit request', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    script: [
      routeCall('search', { operation: 'list', query: 'alpha tracking identifier' }),
      routeCall('alpha', { operation: 'call', name: 'alpha' }),
      routeCall('reveal', { operation: 'request', need: 'a capability supplied by beta' }),
      routeCall('beta', { operation: 'call', name: 'beta' }),
      textResponse('done'),
    ],
    decider: byTables([{ alpha: 0.9 }, { beta: 0.9 }]),
    config: { mode: 'turn', followPolicy: 'budgeted', tools: { surface: 'cache', maxQuestions: 8 } },
  })
  for (let i = 0; i < 40; i++) ctx.tools.register(probe(`new_catalog_tool_with_long_name_${i}`))
  const agent = await run(ctx, 'use alpha and then beta if needed')
  assert.deepEqual(adapter.toolLists, Array.from({ length: 5 }, () => [TOOL_ROUTER_NAME]))
  assert.equal(decisions.length, 2)
  assert.equal(decisions[0]?.questions.alpha?.type, 'noul')
  assert.doesNotMatch(JSON.stringify(decisions[0]?.questions.alpha), /criteria/u)
  assert.deepEqual(recordsOf(agent).map(record => [record.step, record.kind, record.trigger]), [[1, 'intent', undefined], [4, 'focus', 'request']])
  assert.match(adapter.requests[0]!.messages.map(textOf).join('\n'), /Suggested tools.*"name":"alpha"/u)
  const searchResult = adapter.requests[1]!.messages.find(message => message.role === 'tool')!
  assert.deepEqual(JSON.parse(textOf(searchResult)).tools.map((tool: { name: string }) => tool.name), ['alpha'])
  assert.match(adapter.requests[3]!.messages.map(textOf).join('\n'), /Suggested tools.*"name":"beta"/u)
})

test('budgeted follow decides again at a step boundary with fresh tool evidence', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    script: [
      routeCall('alpha-call', { operation: 'call', name: 'alpha' }),
      routeCall('beta-call', { operation: 'call', name: 'beta' }),
      textResponse('done'),
    ],
    decider: byTables([{ alpha: 0.9, beta: 0.05, gamma: 0.01 }, { beta: 0.9 }]),
    config: { followPolicy: 'budgeted', tools: { surface: 'cache', maxQuestions: 8 } },
  })
  for (let i = 0; i < 40; i++) ctx.tools.register(probe(`new_catalog_tool_with_long_name_${i}`))
  const agent = await run(ctx, 'use alpha, then beta when the result needs it')

  const records = recordsOf(agent)
  assert.deepEqual(records.map(record => record.kind), ['intent', 'focus'])
  assert.equal(records[1]?.step, 2)
  assert.equal(decisions.length, 2)
  // The fixed router still carries every main-model step.
  assert.ok(adapter.toolLists.length >= 3)
  assert.ok(adapter.toolLists.every(names => names.length === 1 && names[0] === TOOL_ROUTER_NAME))
})

test('an initial budgeted decision failure keeps native tool declarations in the new session', async (t) => {
  const { ctx, adapter } = await mount(t, {
    script: [call('c1', 'alpha'), textResponse('done')],
    decider: () => refused(401, 'credential rejected'),
    config: { followPolicy: 'budgeted', tools: { surface: 'cache' } },
  })
  for (let i = 0; i < 40; i++) ctx.tools.register(probe(`new_catalog_tool_with_long_name_${i}`))
  const agent = await run(ctx, 'use alpha')
  assert.ok(adapter.toolLists.every(names => names.length === 43 && names.includes('alpha') && !names.includes(TOOL_ROUTER_NAME)))
  assert.deepEqual(recordsOf(agent).map(record => [record.error?.code, record.toolRouting]), [['AUTH', undefined]])
})

test('a later turn asks the decision service again after the first turn fell back to native tools', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    script: [textResponse('first done'), textResponse('second done')],
    decider: () => refused(401, 'credential rejected'),
    config: { followPolicy: 'budgeted', tools: { surface: 'cache' } },
  })
  for (let i = 0; i < 40; i++) ctx.tools.register(probe(`new_catalog_tool_with_long_name_${i}`))
  const agent = await run(ctx, 'first request')
  assert.equal(decisions.length, 1)
  assert.equal(recordsOf(agent).length, 1)

  const second = await send(ctx, agent, 'second request')
  assert.ok(second === agent)
  // The failed first turn must not latch the session into native-only mode:
  // a new human turn asks System One again and may rebuild the router.
  assert.equal(decisions.length, 2)
  assert.equal(recordsOf(agent).length, 2)
  assert.equal(recordsOf(agent)[1]?.turn, 2)
  assert.ok(adapter.toolLists.at(-1)?.includes(TOOL_ROUTER_NAME))
})

test('turn mode decides once per human input and never widens mid-turn', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    script: [call('c1', 'alpha'), call('c2', 'beta'), textResponse('done')],
    decider: byTables([{ alpha: 0.9, beta: 0.05, gamma: 0.05 }, { beta: 1 }]),
    config: { mode: 'turn' },
  })
  const agent = await run(ctx, 'sort the widgets')
  assert.equal(decisions.length, 1)
  assert.deepEqual(adapter.toolLists, [['alpha'], ['alpha'], ['alpha']])
  assert.equal(recordsOf(agent).length, 1)
  // A second human input is a second intent decision, from the full list again.
  const second = await send(ctx, agent, 'now list them')
  assert.ok(second === agent)
  assert.equal(decisions.length, 2)
  assert.equal(recordsOf(agent).length, 2)
  assert.equal(viewOf(ctx, agent).decisions[1]?.turn, 2)
  // The scripted model answers the second turn's first step directly.
  assert.deepEqual(adapter.toolLists.slice(3), [['beta']])
})

test('a protected tool stays visible whatever the decision says', async (t) => {
  const { ctx, adapter } = await mount(t, {
    script: [call('c1', 'alpha'), textResponse('done')],
    decider: byTables([{ alpha: 0.9, beta: 0.01 }]),
    config: { mode: 'turn' },
  })
  // A tool from the fixed protection list: never scored, so never hidden.
  ctx.tools.register(probe('todo_write'))
  await run(ctx, 'sort the widgets')
  assert.deepEqual(adapter.toolLists, [['alpha', 'todo_write'], ['alpha', 'todo_write']])
})

test('a failed decision leaves every tool in place and records why', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    script: [call('c1', 'alpha'), textResponse('done')],
    decider: () => refused(401, 'auth_missing'),
    config: { mode: 'turn' },
  })
  const agent = await run(ctx, 'sort the widgets')
  assert.equal(decisions.length, 1)
  assert.deepEqual(adapter.toolLists, [['alpha', 'beta', 'gamma'], ['alpha', 'beta', 'gamma']])
  const view = viewOf(ctx, agent)
  assert.equal(view.decisions.length, 1)
  assert.equal(view.decisions[0]?.error?.code, 'AUTH')
  assert.equal(view.decisions[0]?.toolSet, null)
  assert.deepEqual(view.decisions[0]?.effects.map(item => item.kind), ['failed'])
  assert.equal(view.stats.failures, 1)
})

test('a decided skill is loaded before the first step, the way the skill tool loads one', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    script: [textResponse('done')],
    decider: byTables([{ alpha: 0.9 }], 'widgets'),
  })
  const registry = {
    snapshot: async () => ({ skills: [{ name: 'widgets', description: 'How widgets are sorted', invocation: { modelInvocable: true } }], complete: true }),
    get: async (name: string) => ({ name, description: 'How widgets are sorted', provider: 'test', content: 'Sort widgets by width.' }),
  }
  ctx.provide('skills', registry as never)
  const agent = await run(ctx, 'sort the widgets')
  assert.deepEqual(questionLists(decisions), [['alpha', 'beta', 'gamma', 'skill', 'risk']])
  const messages = adapter.requests[0]!.messages
  const loaded = messages.filter(message => textOf(message).includes('Sort widgets by width.'))
  assert.equal(loaded.length, 1)
  const skills = agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'skill-invocation')
  assert.equal(skills.length, 1)
  const view = viewOf(ctx, agent)
  assert.deepEqual(view.decisions[0]?.effects.map(item => item.kind), ['skill-preloaded', 'tools-kept'])
  assert.equal(view.stats.skillsPreloaded, 1)
})

test('without an API key a fixed decision interface stays idle and the model sees every tool', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    script: [call('c1', 'alpha'), textResponse('done')],
    decider: () => refused(500, 'unavailable'),
    config: { apiKey: '', interface: 'systemone' },
  })
  const agent = await run(ctx, 'sort the widgets')
  assert.equal(decisions.length, 0)
  assert.deepEqual(adapter.toolLists, [['alpha', 'beta', 'gamma'], ['alpha', 'beta', 'gamma']])
  assert.equal(recordsOf(agent).length, 0)
  assert.deepEqual(viewOf(ctx, agent).decisions, [])
})

test('following the main model needs no decision key: it borrows the route credential', async (t) => {
  const { ctx, decisions, routes } = await mount(t, {
    script: [textResponse('done')],
    decider: byTables([{ alpha: 0.9, beta: 0.05, gamma: 0.05 }]),
    config: { apiKey: '' },
  })
  const agent = await run(ctx, 'sort the widgets')
  assert.deepEqual(routes, ['mock/mock'])
  assert.equal(decisions.length, 1)
  assert.equal(viewOf(ctx, agent).decisions.length, 1)
})

test('without a router entry, cache-first preserves leading-only declarations and adds guidance', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    withoutRouter: true,
    script: [call('c1', 'alpha'), textResponse('done'), textResponse('second turn')],
    decider: byTables([{ alpha: 0.9 }, {}, { beta: 0.9 }]),
    config: { tools: { surface: 'cache' } },
  })
  const agent = await run(ctx, 'sort the widgets')
  await send(ctx, agent, 'list the widgets')
  assert.deepEqual(adapter.toolLists, [TOOLS, TOOLS, TOOLS])
  assert.equal(decisions.length, 3)
  for (let index = 1; index < adapter.requests.length; index++) {
    const before = adapter.requests[index - 1]!
    const after = adapter.requests[index]!
    assert.deepEqual(after.tools, before.tools)
    assert.deepEqual(after.messages.slice(0, before.messages.length), before.messages)
  }
  const guidanceAt = (index: number) => adapter.requests[index]!.messages
    .filter(message => message.source?.kind === 'deciloop-guidance').map(textOf)
  assert.deepEqual(guidanceAt(0), ['For the current task, consider these tools: \`alpha\`.'])
  assert.deepEqual(guidanceAt(1), guidanceAt(0))
  assert.deepEqual(guidanceAt(2), [...guidanceAt(0), 'For the current task, consider these tools: \`beta\`.'])
  assert.deepEqual(recordsOf(agent).map(record => record.toolRouting), ['advice', 'advice', 'advice'])
})

test('addition-only routes defer widening and keep the initial tool prefix across turns', async (t) => {
  const { ctx, adapter } = await mount(t, {
    withoutRouter: true,
    script: [call('c1', 'alpha'), textResponse('done'), call('c2', 'gamma'), textResponse('second turn')],
    decider: byTables([{ alpha: 0.9 }, { beta: 0.9 }, { gamma: 0.9 }]),
    toolUpdate: 'addition-only',
    config: { tools: { surface: 'cache' } },
  })
  const agent = await run(ctx, 'use alpha')
  await send(ctx, agent, 'use gamma')
  assert.deepEqual(adapter.toolLists, [['alpha'], ['alpha', 'beta'], TOOLS, TOOLS])
  assert.deepEqual(adapter.requests.map(request => request.tools?.filter(tool => tool.deferLoading).map(tool => tool.name)),
    [[], ['beta'], ['beta', 'gamma'], ['beta', 'gamma']])
  for (let index = 1; index < adapter.requests.length; index++) {
    const before = adapter.requests[index - 1]!
    const after = adapter.requests[index]!
    assert.deepEqual(after.tools?.filter(tool => !tool.deferLoading), before.tools?.filter(tool => !tool.deferLoading))
    assert.deepEqual(after.messages.slice(0, before.messages.length), before.messages)
  }
  assert.deepEqual(recordsOf(agent).map(record => record.toolSet?.hidden), [['beta', 'gamma'], ['gamma'], []])
  const updateBlocks = adapter.requests.at(-1)!.messages.filter(message => message.role === 'developer').flatMap(message => message.content)
  assert.deepEqual(updateBlocks, [{ type: 'tool-addition', toolName: 'beta' }, { type: 'tool-addition', toolName: 'gamma' }])
  assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'tool/result').length, 2)
})

test('in-history routes express tool removals as appended updates', async (t) => {
  const { ctx, adapter } = await mount(t, {
    withoutRouter: true,
    script: [textResponse('first turn'), call('c1', 'beta'), textResponse('second turn')],
    decider: byTables([{ alpha: 0.9 }, { beta: 0.9 }, { gamma: 0.05 }]),
    toolUpdate: 'in-history',
    config: { tools: { surface: 'cache' } },
  })
  const agent = await run(ctx, 'use alpha')
  await send(ctx, agent, 'use beta')
  const first = adapter.requests[0]!
  const second = adapter.requests[1]!
  assert.deepEqual(second.tools?.filter(tool => !tool.deferLoading), first.tools)
  assert.deepEqual(second.messages.slice(0, first.messages.length), first.messages)
  assert.deepEqual(second.messages.filter(message => message.role === 'developer').flatMap(message => message.content), [
    { type: 'tool-addition', toolName: 'beta' }, { type: 'tool-removal', toolName: 'alpha' },
  ])
  assert.deepEqual(recordsOf(agent)[1]?.toolSet?.kept, ['beta'])
})

test('identical tool calls and results do not spend another focus request', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    script: [call('c1', 'alpha'), call('c2', 'alpha'), textResponse('done')],
    decider: byTables([{ alpha: 0.9 }, {}]),
  })
  const agent = await run(ctx, 'check twice')
  assert.equal(adapter.requests.length, 3)
  assert.equal(decisions.length, 2)
  assert.equal(recordsOf(agent).length, 2)
})

test('an empty main completion is retried instead of ending the turn', async (t) => {
  const { ctx, adapter } = await mount(t, {
    script: [emptyResponse(), call('c1', 'alpha'), textResponse('done')],
    decider: byTables([{ alpha: 0.9 }]),
  })
  const agent = await run(ctx, 'use alpha')

  // The empty attempt is abandoned, the same step is asked again, and the turn
  // continues through the tool result to its final answer.
  assert.equal(adapter.requests.length, 3)
  assert.equal(adapter.requests[2]!.messages.filter(message => message.role === 'tool').length, 1)
  const assistants = agent.session.snapshotEvents().filter(event => event.type === 'assistant/message')
  assert.equal(assistants.length, 2)
})

test('repeated empty main completions fail the turn instead of completing it', async (t) => {
  const { ctx, adapter } = await mount(t, {
    script: [emptyResponse(), emptyResponse()],
    decider: byTables([{ alpha: 0.9 }]),
  })
  const agent = await run(ctx, 'use alpha')

  assert.equal(adapter.requests.length, 2)
  const ended = agent.session.snapshotEvents().find(event => event.type === 'turn/end') as
    { data?: { reason?: { kind: string; error?: { message?: string } } } } | undefined
  assert.equal(ended?.data?.reason?.kind, 'error')
  assert.match(String(ended?.data?.reason?.error?.message), /empty response/u)
})

test('a pre-step hook that clears the first input cannot be undone by DeciLoop guidance', async (t) => {
  const { ctx, adapter } = await mount(t, {
    script: [],
    decider: byTables([{ alpha: 0.9 }]),
    config: { tools: { surface: 'cache' } },
  })
  ctx.on('agent/pre-step', async (_payload, next) => {
    const decision = await next()
    return decision.kind === 'enter' ? { ...decision, messages: [] } : decision
  })
  const agent = await run(ctx, 'this input is intercepted')
  assert.equal(adapter.requests.length, 0)
  assert.equal(recordsOf(agent).length, 0)
})

test('the native interface uses the configured endpoint and defaults the model', async (t) => {
  const { ctx, decisions, urls } = await mount(t, {
    script: [textResponse('done')],
    decider: byTables([{ alpha: 0.9 }]),
    config: { interface: 'systemone', endpoint: 'https://decision.example/v1/systemone', model: '' },
  })
  await run(ctx, 'use alpha')
  assert.deepEqual(urls, ['https://decision.example/v1/systemone'])
  assert.equal(decisions[0]?.model, 'local-model')
})

test('resuming a seeded log recovers the audit and addition-only tool baseline', async (t) => {
  const { ctx, adapter } = await mount(t, {
    withoutRouter: true,
    script: [textResponse('first turn'), textResponse('resumed')],
    decider: byTables([{ alpha: 0.9 }, { beta: 0.9 }]),
    toolUpdate: 'addition-only',
    config: { tools: { surface: 'cache' } },
  })
  const agent = await run(ctx, 'use alpha')
  const { agent: resumed } = await ctx.agents.create({
    sessionId: brandString<SessionId>('resumed'),
    agentOptions: { provider: 'mock', model: 'mock' },
    seed: [...agent.session.snapshotEvents()],
    setup: mountNativeWithoutRouter,
  })
  assert.deepEqual(viewOf(ctx, resumed).decisions, viewOf(ctx, agent).decisions)
  await send(ctx, resumed, 'use beta')
  assert.deepEqual(adapter.requests[1]?.tools?.map(tool => [tool.name, tool.deferLoading]), [['alpha', undefined], ['beta', true]])
  assert.deepEqual(recordsOf(resumed).map(record => record.toolSet?.kept), [['alpha'], ['alpha', 'beta']])
})

function routeCall(id: string, args: object): StreamChunk[] {
  return toolCallResponse([{ id, name: TOOL_ROUTER_NAME, args }])
}

test('cache-first narrows candidates while the full tool scope stays searchable', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    config: { tools: { surface: 'cache' } },
    toolUpdate: 'addition-only',
    script: [
      routeCall('initial-list', { operation: 'list' }),
      routeCall('call-alpha', { operation: 'call', name: 'alpha' }),
      routeCall('list-beta', { operation: 'list' }),
      routeCall('describe-beta', { operation: 'describe', name: 'beta' }),
      routeCall('call-beta', { operation: 'call', name: 'beta' }),
      routeCall('search-excluded', { operation: 'list', query: 'gamma' }),
      routeCall('call-excluded', { operation: 'call', name: 'gamma', fallback: true }),
      textResponse('done'),
    ],
    decider: byTables([{ alpha: 0.9, beta: 0.9 }, { beta: 0.9, gamma: 0.9 }, { beta: 0.9 }], 'ordering'),
  })
  ctx.provide('skills', {
    snapshot: async () => ({ skills: [
      { name: 'ordering', description: 'Order the tools', invocation: { modelInvocable: true } },
      { name: 'other', description: 'Other instructions', invocation: { modelInvocable: true } },
    ] }),
    get: async (name: string) => ({ name, description: 'Order the tools', provider: 'test', content: 'Use the tools in order.' }),
  } as never)
  const dispatched: { name: string; root: string }[] = []
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.parent !== undefined) dispatched.push({ name: exec.name, root: exec.rootCallId })
    return next()
  })
  const agent = await run(ctx, 'use the right tools in order')
  assert.deepEqual(dispatched, [
    { name: 'alpha', root: 'call-alpha' },
    { name: 'beta', root: 'call-beta' },
    { name: 'gamma', root: 'call-excluded' },
  ])
  assert.deepEqual(adapter.toolLists, Array.from({ length: 8 }, () => [TOOL_ROUTER_NAME]))
  assert.match(adapter.requests[0]!.messages.map(textOf).join('\n'), /Suggested tools.*"name":"alpha"/u)
  assert.match(adapter.requests[0]!.messages.map(textOf).join('\n'), /Call a matching tool directly/u)
  for (let index = 1; index < adapter.requests.length; index++) {
    const before = adapter.requests[index - 1]!
    const after = adapter.requests[index]!
    assert.deepEqual(after.tools, before.tools)
    assert.deepEqual(after.messages.slice(0, before.messages.length), before.messages)
  }
  const results = adapter.requests.at(-1)!.messages.filter(message => message.role === 'tool').map(textOf)
  assert.deepEqual(JSON.parse(results[0]!).tools.map((tool: { name: string }) => tool.name), ['alpha', 'beta'])
  assert.match(results[1]!, /alpha says hi/)
  assert.deepEqual(JSON.parse(results[2]!).tools.map((tool: { name: string }) => tool.name), ['beta'])
  assert.equal(JSON.parse(results[3]!).name, 'beta')
  assert.match(results[4]!, /beta says hi/)
  // The hidden tool is outside the candidates but inside the task scope:
  // a query finds it and a named call runs it.
  assert.deepEqual(JSON.parse(results[5]!).tools.map((tool: { name: string }) => tool.name), ['gamma'])
  assert.match(results[6]!, /gamma says hi/)
  assert.deepEqual(recordsOf(agent).slice(0, 3).map(record => record.toolSet?.kept), [['alpha', 'beta'], ['beta'], ['beta']])
  assert.ok(recordsOf(agent).every(record => record.toolRouting === 'router'))
  assert.deepEqual(questionLists(decisions), [['alpha', 'beta', 'gamma', 'skill', 'risk'], ['alpha', 'beta'], ['beta'], ['beta']])
  assert.equal(adapter.requests[0]!.messages.filter(message => textOf(message).includes('Use the tools in order.')).length, 1)
  assert.match(JSON.stringify(stateOf(decisions[1]!).recent), /"tool":"alpha"/)
})

test('routed fallback stays inside Harness policy and scope', async (t) => {
  const { ctx, adapter } = await mount(t, {
    config: { tools: { surface: 'cache' } },
    script: [
      routeCall('initial', { operation: 'call', name: 'alpha' }),
      call('forged-direct', 'beta'),
      routeCall('not-selected', { operation: 'call', name: 'beta' }),
      routeCall('fallback-policy', { operation: 'call', name: 'beta', fallback: true }),
      routeCall('fallback-scope', { operation: 'call', name: 'gamma', fallback: true }),
      textResponse('done'),
    ],
    decider: byTables([{ alpha: 0.9, beta: 0.9 }, { alpha: 0.9 }]),
  })
  const denied: string[] = []
  ctx.tools.guard(exec => {
    if (exec.name !== 'beta' || exec.parent === undefined) return undefined
    denied.push(exec.name)
    return 'blocked by Harness guard'
  })
  const { agent } = await ctx.agents.create({
    sessionId: brandString<SessionId>('restricted'),
    agentOptions: { provider: 'mock', model: 'mock' },
    setup: agentCtx => { agentCtx.tools.restrict({ deny: ['gamma'] }) },
  })
  await send(ctx, agent, 'try the tools')
  const results = adapter.requests.at(-1)!.messages.filter(message => message.role === 'tool').slice(1)
  assert.equal(results.every(message => message.role === 'tool' && message.isError === true), true)
  assert.match(textOf(results[0]!), /unknown tool "beta"/)
  // A pool tool outside the current candidates runs; the Harness guard, not the router, refuses it.
  assert.match(textOf(results[1]!), /blocked by Harness guard/)
  assert.match(textOf(results[2]!), /blocked by Harness guard/)
  assert.match(textOf(results[3]!), /unknown tool "gamma"/)
  assert.deepEqual(denied, ['beta', 'beta'])
})

test('a hidden task-pool tool still runs when the model calls it without fallback', async (t) => {
  const { ctx, adapter } = await mount(t, {
    config: { tools: { surface: 'cache' } },
    script: [
      routeCall('first-alpha', { operation: 'call', name: 'alpha' }),
      routeCall('hidden-beta', { operation: 'call', name: 'beta' }),
      routeCall('second-alpha', { operation: 'call', name: 'alpha' }),
      textResponse('done'),
    ],
    decider: byTables([{ alpha: 0.9, beta: 0.9 }, { alpha: 0.9 }]),
  })
  const agent = await run(ctx, 'use the pool')
  const results = adapter.requests.at(-1)!.messages.filter(message => message.role === 'tool').map(textOf)
  // The second step hides beta, yet the model's explicit call runs it instead of failing.
  assert.deepEqual(results, ['alpha says hi', 'beta says hi', 'alpha says hi'])
  assert.deepEqual(viewOf(ctx, agent).decisions[1]?.toolSet?.hidden, ['gamma', 'beta'])
})

test('the router reconciles argument spellings against the target schema', async (t) => {
  const { ctx, adapter } = await mount(t, {
    config: { tools: { surface: 'cache' } },
    script: [
      routeCall('quoted', { operation: 'call', name: 'quote', args: { symbols: ['ADBE'], query: 'AI' } }),
      routeCall('spread', { operation: 'call', name: 'quote', args: { symbols: ['MSFT'] }, query: 'cloud' }),
      textResponse('done'),
    ],
    decider: byTables([{ quote: 0.9 }]),
  })
  ctx.tools.register(defineTool({
    name: 'quote',
    description: 'Quote one ticker by keyword.',
    parameters: {
      symbol: { type: 'string', required: true },
      keyword: { type: 'string', required: true },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    async execute(args) { return `${args.symbol}|${args.keyword}` },
  }))
  await run(ctx, 'quote ADBE news')
  const results = adapter.requests.at(-1)!.messages.filter(message => message.role === 'tool').map(textOf)
  // The second call splits the target arguments between `args` and the router
  // call itself; the router's own `query` control must not swallow the keyword.
  assert.deepEqual(results.slice(-2), ['ADBE|AI', 'MSFT|cloud'])
})

test('a malformed routed call names the target schema and what arrived', async (t) => {
  const { ctx, adapter } = await mount(t, {
    config: { tools: { surface: 'cache' } },
    script: [
      routeCall('ambiguous', { operation: 'call', name: 'needs_two', args: { foo: 1, bar: 2 } }),
      textResponse('done'),
    ],
    decider: byTables([{ needs_two: 0.9 }]),
  })
  ctx.tools.register(defineTool({
    name: 'needs_two',
    description: 'Need two declared arguments.',
    parameters: {
      alpha: { type: 'string', required: true },
      beta: { type: 'string', required: true },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    async execute() { return 'unused' },
  }))
  await run(ctx, 'call needs_two')
  const results = adapter.requests.at(-1)!.messages.filter(message => message.role === 'tool').map(textOf)
  const failure = results.at(-1)!
  assert.match(failure, /missing required property "alpha"/u)
  assert.match(failure, /missing required property "beta"/u)
  assert.match(failure, /expects \{alpha\*:string, beta\*:string\}/u)
  assert.match(failure, /received \{foo, bar\}/u)
})

test('an unavailable tool names the tools that are callable', async (t) => {
  const { ctx, adapter } = await mount(t, {
    config: { tools: { surface: 'cache' } },
    script: [
      // A PTC entry the profile does not expose; the model should learn which
      // tools this step actually declares instead of guessing again.
      routeCall('missing', { operation: 'call', name: 'run_code', code: 'print(1)' }),
      textResponse('done'),
    ],
    decider: byTables([{ alpha: 0.9 }]),
  })
  await run(ctx, 'run the program')
  const results = adapter.requests.at(-1)!.messages.filter(message => message.role === 'tool').map(textOf)
  const failure = results.at(-1)!
  assert.match(failure, /unknown tool "run_code"/u)
  assert.match(failure, /tools you can call directly: .*alpha/u)
})

test('an explicit capability request reopens hidden tools even in turn mode', async (t) => {
  const { ctx, adapter, decisions } = await mount(t, {
    config: { tools: { surface: 'cache' }, mode: 'turn' },
    toolUpdate: 'addition-only',
    script: [
      routeCall('request-beta', { operation: 'request', need: 'the beta tool for the second half' }),
      routeCall('list-after-request', { operation: 'list' }),
      textResponse('done'),
    ],
    decider: byTables([{ alpha: 0.9 }, { beta: 0.9 }]),
  })
  const agent = await run(ctx, 'start with alpha, then beta')
  // The request is the only step-boundary decision this turn mode runs.
  assert.deepEqual(questionLists(decisions), [['alpha', 'beta', 'gamma', 'risk'], ['beta', 'gamma']])
  const record = recordsOf(agent)[1]
  assert.equal(record?.kind, 'focus')
  assert.equal(record?.trigger, 'request')
  assert.equal(record?.request, 'the beta tool for the second half')
  assert.equal(record?.relevanceOf, 'hidden')
  assert.deepEqual(record?.toolSet?.kept, ['alpha', 'beta'])
  assert.deepEqual(record?.effects.map(item => `${item.kind}:${item.names.join('+')}`), ['tools-revealed:beta'])
  const results = adapter.requests.at(-1)!.messages.filter(message => message.role === 'tool').map(textOf)
  assert.match(results[0]!, /"requested":"the beta tool for the second half"/u)
  assert.deepEqual(JSON.parse(results[1]!).tools.map((tool: { name: string }) => tool.name), ['alpha', 'beta'])
})

test('a tool called outside the candidates keeps its place in the next shortlist', async (t) => {
  const { ctx, decisions } = await mount(t, {
    config: { tools: { surface: 'cache' } },
    script: [
      routeCall('first-alpha', { operation: 'call', name: 'alpha' }),
      routeCall('hidden-beta', { operation: 'call', name: 'beta' }),
      textResponse('done'),
    ],
    decider: byTables([{ alpha: 0.9 }, { alpha: 0.9 }, { alpha: 0.1 }]),
  })
  const agent = await run(ctx, 'use the pool')
  // Beta was outside the candidates, but the call itself kept it; the boundary
  // asked only about the remaining candidate alpha.
  assert.deepEqual(questionLists(decisions)[2], ['alpha'])
  const record = recordsOf(agent)[2]
  assert.deepEqual(record?.toolSet?.kept, ['beta'])
  assert.deepEqual(record?.effects.map(item => `${item.kind}:${item.names.join('+')}`), ['tools-revealed:beta'])
})

test('a plugin tool registered after the first step joins the task scope and stays callable', async (t) => {
  const { ctx, adapter } = await mount(t, {
    config: { tools: { surface: 'cache' } },
    script: [
      routeCall('enable', { operation: 'call', name: 'enable_plugin' }),
      routeCall('search', { operation: 'list', query: 'plugin' }),
      routeCall('call-plugin', { operation: 'call', name: 'plugin_manager' }),
      textResponse('done'),
    ],
    decider: byTables([{ alpha: 0.9 }, { alpha: 0.9 }]),
  })
  ctx.tools.register(defineTool({
    name: 'enable_plugin',
    description: 'Enable a plugin that contributes its own tools.',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    async execute() {
      ctx.tools.register(probe('plugin_manager'))
      return 'plugin enabled'
    },
  }))
  const agent = await run(ctx, 'enable and use the plugin')
  const results = adapter.requests.at(-1)!.messages.filter(message => message.role === 'tool').map(textOf)
  // The intent decision hid the enabler, but the task scope still runs it.
  assert.match(results[0]!, /plugin enabled/u)
  assert.ok(recordsOf(agent).every(record => record.toolRouting === 'router'))
  // The tool the plugin registered is searchable even when the step decision
  // did not select it, and a named call runs it.
  const found = (JSON.parse(results[1]!) as { tools: { name: string }[] }).tools.map(tool => tool.name)
  assert.ok(found.includes('plugin_manager'), found.join(', '))
  assert.match(results[2]!, /plugin_manager says hi/u)
})

test('the router list carries each tool argument shape', async (t) => {
  const { ctx, adapter } = await mount(t, {
    config: { tools: { surface: 'cache' } },
    script: [routeCall('list', { operation: 'list' }), textResponse('done')],
    decider: byTables([{ needs_queries: 0.9 }]),
  })
  ctx.tools.register(defineTool({
    name: 'needs_queries',
    description: 'Search something by a list of queries.',
    parameters: {
      queries: { type: 'array', items: { type: 'string' }, required: true },
      limit: { type: 'integer' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    async execute() { return 'ok' },
  }))
  await run(ctx, 'search for widgets')
  const output = adapter.requests.at(-1)!.messages.filter(message => message.role === 'tool').map(textOf).at(-1)!
  const payload = JSON.parse(output) as { tools: { name: string; args?: string }[]; scope_total?: number; hint?: string }
  const item = payload.tools.find(entry => entry.name === 'needs_queries')
  assert.equal(item?.args, 'queries*:array<string>, limit:integer')
  // The default list shows candidates, and says how many further tools the
  // task scope holds so hidden plugin tools stay findable.
  assert.equal(payload.scope_total, 4)
  assert.match(payload.hint ?? '', /more tools/u)
})

test('only a first-step selected on-demand MCP service can add its deferred tools to the task pool', async (t) => {
  const loader = 'mcp__chosen__load_tools'
  const selected = 'mcp__chosen__widget'
  const excluded = 'mcp__unrelated__widget'
  const { ctx, adapter, decisions } = await mount(t, {
    config: { tools: { surface: 'cache' } },
    script: [
      routeCall('load', { operation: 'call', name: loader }),
      routeCall('search', { operation: 'list', query: 'widget' }),
      routeCall('selected', { operation: 'call', name: selected }),
      routeCall('excluded', { operation: 'call', name: excluded, fallback: true }),
      textResponse('done'),
    ],
    decider: byTables([{}, { chosen: 0.9 }], 'chosen'),
  })
  ctx.tools.register(probe('mcp__unrelated__load_tools'))
  ctx.tools.register(defineTool({
    name: loader, description: 'Load widget tools.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() {
      ctx.tools.register(probe(selected))
      ctx.tools.register(probe(excluded))
      return 'Tools loaded'
    },
  }))
  await run(ctx, 'inspect a widget from the chosen service')
  const results = adapter.requests.at(-1)!.messages.filter(message => message.role === 'tool').map(textOf)
  assert.deepEqual(JSON.parse(results[1]!).tools.map((tool: { name: string }) => tool.name), [loader, selected])
  assert.match(results[2]!, /mcp__chosen__widget says hi/)
  assert.match(results[3]!, /unknown tool "mcp__unrelated__widget"/)
  assert.deepEqual(questionLists(decisions).slice(1), [['chosen'], ['chosen']])
  assert.ok(adapter.toolLists.every(names => names.length === 1 && names[0] === TOOL_ROUTER_NAME))
})

test('default routing keeps a stable short result and pages the archive after the session is reconstructed', async (t) => {
  const payload = 'start ' + '.'.repeat(4700) + 'middle marker ' + '.'.repeat(4700) + ' end'
  const { ctx, adapter, decisions } = await mount(t, {
    config: { tools: { surface: 'cache' } },
    script: [routeCall('large', { operation: 'call', name: 'large_output' }), textResponse('first turn')],
    decider: byTables([{ large_output: 0.9 }, {}]),
  })
  let executed = 0
  ctx.tools.register(defineTool({
    name: 'large_output', description: 'Return a long report.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() { executed++; return payload },
  }))
  const sessionId = brandString<SessionId>('archive')
  const agentOptions = { provider: 'mock', model: 'mock' }
  const handle = await ctx.agents.create({ sessionId, agentOptions })
  await send(ctx, handle.agent, 'read the report')
  const first = adapter.requests[1]!.messages.find(message => message.role === 'tool')!
  const short = textOf(first)
  const ref = Number(/result_ref (\d+)/u.exec(short)?.[1])
  assert.ok(Number.isSafeInteger(ref))
  assert.ok(short.length < 6000)
  assert.doesNotMatch(short, /middle marker/)
  const seed = [...handle.agent.session.snapshotEvents()]
  const archive = seed.find(event => Number(event.seq) === ref)!
  assert.equal(pluginRecordOf(archive)?.type, 'plugin:deciloop/tool-result')
  assert.equal(archive.surfaceOp, undefined)
  await handle.dispose()

  adapter.enqueue(routeCall('page', { operation: 'read_result', result_ref: ref, offset: 4500 }), textResponse('done'))
  const resumed = await ctx.agents.create({ sessionId, agentOptions, seed })
  await send(ctx, resumed.agent, 'find the middle of the saved report')
  const results = adapter.requests.at(-1)!.messages.filter(message => message.role === 'tool').map(textOf)
  assert.equal(results[0], short)
  assert.match(results[1]!, /middle marker/)
  assert.equal(executed, 1)
  assert.equal(decisions.length, 3)
})

test('cache-first preserves the run_code surface for a program root', async (t) => {
  const { ctx, adapter } = await mount(t, {
    config: { tools: { surface: 'cache' } },
    script: [call('program', 'run_code'), textResponse('done')],
    decider: byTables([{}]),
  })
  const { agent } = await ctx.agents.create({
    sessionId: brandString<SessionId>('program-root'),
    agentOptions: { provider: 'mock', model: 'mock' },
    setup: agentCtx => {
      const program = defineTool({
        name: 'run_code',
        description: 'Run a program.',
        parameters: { code: { type: 'string' }, description: { type: 'string' } },
        output: { schema: { type: 'array', items: { type: 'json' } }, render: (_args, value) => value as unknown as ContentBlock[] },
        async execute() { return [{ type: 'text', text: 'run_code says hi' }] },
      })
      const registry: ToolRegistry = {
        register: () => () => {},
        include: () => () => {},
        get: name => name === 'run_code' ? program : undefined,
        getAll: () => [program],
      }
      agentCtx.tools.setRoot(registry)
    },
  })
  await send(ctx, agent, 'run the program')
  assert.deepEqual(adapter.toolLists, [['run_code'], ['run_code']])
  assert.match(textOf(adapter.requests[1]!.messages.find(message => message.role === 'tool')!), /run_code says hi/)
})

test('adopting the fixed router drops the old declaration baseline once', async (t) => {
  const { ctx, adapter } = await mount(t, {
    config: { tools: { surface: 'cache' } },
    toolUpdate: 'in-history',
    script: [textResponse('before'), routeCall('list', { operation: 'list' }), textResponse('after')],
    decider: byTables([{ alpha: 0.9 }, { beta: 0.9 }]),
  })
  const sessionId = brandString<SessionId>('upgrade')
  const agentOptions = { provider: 'mock', model: 'mock' }
  const old = await ctx.agents.create({ sessionId, agentOptions, setup: mountNativeWithoutRouter })
  await send(ctx, old.agent, 'use alpha')
  const seed = [...old.agent.session.snapshotEvents()]
  await old.dispose()
  const current = await ctx.agents.create({ sessionId, agentOptions, seed })
  await send(ctx, current.agent, 'use beta')
  assert.deepEqual(adapter.toolLists, [['alpha'], [TOOL_ROUTER_NAME], [TOOL_ROUTER_NAME]])
  const headers = current.agent.session.snapshotEvents().filter(event => event.type === 'request/header')
  assert.equal(headers.filter(event => event.data.startsSeries === true).length, 1)
  assert.deepEqual(current.agent.session.toolHistory().tools.map(tool => tool.name), [TOOL_ROUTER_NAME])
})
