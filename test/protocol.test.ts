/**
 * Protocol layer tests: request validation, answer normalization, and the
 * retrying client against a scripted transport.
 */
import { test } from 'node:test'
import assert, { AssertionError } from 'node:assert/strict'
import {
  DEFAULT_LIMITS, DEFAULT_REMOTE_MODEL, DECISION_SYSTEM_PROMPT, DecisionError, CompletionDecisionClient,
  HarnessDecisionClient, SystemOneClient, abortableSleep,
  extractJson, isDecisionError, marginConfidence, normalizeAnswers, parseRetryAfter, serializedLength, validateRequest,
  type ChoiceCriterion, type DecisionTrace, type LlmStreamFace, type SystemOneQuestion, type SystemOneRequest,
  type SystemOneResponse,
} from '../src/protocol/index.ts'
import type { GenerateOptions, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'

const ENDPOINT = 'https://decision.invalid/v1/systemone'

type Handler = (url: string, init: RequestInit) => Promise<Response>

/** A transport that answers from a script and records every request. */
function scripted(handlers: Handler[]) {
  const calls: { url: string; init: RequestInit }[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} })
    const handler = handlers[Math.min(calls.length - 1, handlers.length - 1)]!
    return handler(String(input), init ?? {})
  }
  return { fetch, calls }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Handler =>
  async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

const ok = (answers: SystemOneResponse['answers'], headers: Record<string, string> = {}): Handler =>
  json(200, { answers, model: 'decision-model', usage: { input_tokens: 42, output_tokens: 0 } }, headers)

const choice = (criteria: Record<string, ChoiceCriterion>, instructions = 'pick one') => ({ type: 'choice' as const, instructions, criteria })

/** Run a function that must throw a DecisionError, and return it. */
function caught(run: () => unknown): DecisionError {
  try {
    run()
  } catch (error: unknown) {
    assert.ok(error instanceof DecisionError, `expected a DecisionError, got ${String(error)}`)
    return error
  }
  throw new AssertionError({ message: 'expected the call to throw a DecisionError' })
}

/** Await a call that must reject with a DecisionError, and return it. */
async function rejection(run: () => Promise<unknown>): Promise<DecisionError> {
  try {
    await run()
  } catch (error: unknown) {
    assert.ok(error instanceof DecisionError, `expected a DecisionError, got ${String(error)}`)
    return error
  }
  throw new AssertionError({ message: 'expected the call to reject with a DecisionError' })
}
const REQUEST: SystemOneRequest = {
  state: 'The CI build failed after a dependency bump.',
  questions: {
    tool: choice({ read_file: 'Read a file', bash: 'Run a shell command' }),
    urgent: { type: 'noul', instructions: 'Does this block the release?' },
    severity: { type: 'score', instructions: 'How severe is this?', criteria: ['low', 'mid', 'high'] },
  },
}

const ANSWERS: SystemOneResponse['answers'] = {
  tool: { type: 'choice', choice: 'bash', probabilities: { read_file: 0.25, bash: 0.75 }, confidence: 0.5 },
  urgent: { type: 'noul', noul: 0.9 },
  severity: { type: 'score', score: 1.8, probabilities: { 0: 0.05, 1: 0.15, 2: 0.8 }, legend: { 0: 'low', 1: 'mid', 2: 'high' }, confidence: 0.6 },
}

type ClientOptions = ConstructorParameters<typeof SystemOneClient>[0]

/** A client whose waits resolve at once and whose randomness is fixed. */
function client(overrides: Partial<ClientOptions> & { handlers?: Handler[] } = {}) {
  const { handlers = [ok(ANSWERS)], ...options } = overrides
  const transport = scripted(handlers)
  const traces: DecisionTrace[] = []
  const sleeps: number[] = []
  const value = new SystemOneClient({
    endpoint: ENDPOINT,
    model: 'decision-model',
    apiKey: 'secret-key',
    fetch: transport.fetch,
    random: () => 1,
    sleep: async ms => { sleeps.push(ms) },
    onTrace: event => { traces.push(event) },
    baseDelayMs: 100,
    maxDelayMs: 1_000,
    ...options,
  })
  return { value, traces, sleeps, calls: transport.calls }
}

test('validateRequest accepts one request of every question type', () => {
  assert.doesNotThrow(() => validateRequest(REQUEST))
})

test('validateRequest reports each service limit locally', () => {
  const many = Object.fromEntries(Array.from({ length: DEFAULT_LIMITS.maxQuestions + 1 }, (_, index) => [`q${index}`, choice({ a: 'A', b: 'B' })]))
  const options = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`o${index}`, null]))
  const cases: [SystemOneRequest, string][] = [
    [{ state: 'x', questions: {} }, 'invalid_request'],
    [{ state: 'x', questions: many }, 'invalid_request'],
    [{ state: 'x', questions: { q: choice({ a: 'A' }) } }, 'question_malformed'],
    [{ state: 'x', questions: { q: choice(options(256)) } }, 'question_malformed'],
    [{ state: 'x', questions: { q: { type: 'score', instructions: 'rate', criteria: ['only'] } } }, 'question_malformed'],
    [{ state: 'x', questions: { q: { type: 'score', instructions: 'rate', criteria: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'] } } }, 'question_malformed'],
    [{ state: '', questions: { q: choice({ a: 'A', b: 'B' }) } }, 'invalid_request'],
    [{ state: {}, questions: { q: choice({ a: 'A', b: 'B' }) } }, 'invalid_request'],
    [{ state: 'x', questions: { q: { ...choice({ a: 'A', b: 'B' }), instructions: '  ' } } }, 'question_malformed'],
    [{ state: 'x', questions: { q: { type: 'scale', instructions: 'rate', criteria: { a: 'A', b: 'B' } } as unknown as SystemOneQuestion } }, 'type_unsupported'],
    [{ state: 'x', questions: { q: { ...choice({ a: 'A', b: 'B' }), extra: true } as unknown as SystemOneQuestion } }, 'invalid_request'],
    [{ ...REQUEST, metadata: { trace: 'x' } } as SystemOneRequest, 'invalid_request'],
    [{ state: 'x', questions: { q: choice({ '': 'empty name', b: 'B' }) } }, 'question_malformed'],
    [{ state: 'x'.repeat(DEFAULT_LIMITS.maxStateChars + 3), questions: { q: choice({ a: 'A', b: 'B' }) } }, 'state_too_long'],
  ]
  for (const [request, serviceCode] of cases) {
    const error = caught(() => validateRequest(request))
    assert.equal(error.code, 'INVALID_REQUEST', error.message)
    assert.equal(error.serviceCode, serviceCode, error.message)
  }
})

test('validateRequest accepts structured choice criteria', () => {
  const request: SystemOneRequest = {
    state: { ticket: 'blocked' },
    questions: { q: choice({ billing: { what: 'refunds', not_for: 'outages', examples: ['double charge'] }, ops: null }) },
  }
  assert.doesNotThrow(() => validateRequest(request))
  const error = caught(() => validateRequest({ state: 'x', questions: { q: choice({ billing: { what: 7 } as unknown as ChoiceCriterion, ops: null }) } }))
  assert.match(error.message, /"what" must be a description string/)
})

test('serializedLength measures JSON, as the service does', () => {
  assert.equal(serializedLength('abc'), 5)
  assert.equal(serializedLength({ a: 1 }), 7)
  const cycle: Record<string, unknown> = {}
  cycle.self = cycle
  const error = caught(() => serializedLength(cycle))
  assert.equal(error.serviceCode, 'state_unserializable')
  assert.ok(isDecisionError(error))
})

test('normalizeAnswers shapes every answer type', () => {
  const answers = normalizeAnswers(REQUEST, { answers: ANSWERS })
  const tool = answers.tool!
  assert(tool.type === 'choice')
  assert.deepEqual(tool.options.map(option => option.key), ['read_file', 'bash'])
  assert.equal(tool.choice, 'bash')
  assert.equal(tool.confidence, 0.5)
  assert.equal(tool.confidenceSource, 'service')
  const urgent = answers.urgent!
  assert(urgent.type === 'noul')
  assert.equal(urgent.answer, 'yes')
  assert.equal(urgent.pYes, 0.9)
  assert.ok(Math.abs(urgent.pNo - 0.1) < 1e-12)
  assert.ok(Math.abs(urgent.confidence - 0.8) < 1e-12)
  assert.equal(urgent.confidenceSource, 'derived')
  const severity = answers.severity!
  assert(severity.type === 'score')
  assert.equal(severity.score, 1.8)
  assert.equal(severity.nearest, 2)
  assert.deepEqual(severity.labels, ['low', 'mid', 'high'])
  assert.equal(severity.levels[2]!.probability, 0.8)
  assert.equal(severity.confidenceSource, 'service')
})

test('normalizeAnswers fills absent options and renormalizes drift', () => {
  const request: SystemOneRequest = { state: 'x', questions: { q: choice({ a: 'A', b: 'B', c: 'C' }) } }
  const answers = normalizeAnswers(request, { answers: { q: { type: 'choice', choice: 'a', probabilities: { a: 0.5, b: 0.45 } } } })
  const answer = answers.q!
  assert(answer.type === 'choice')
  assert.equal(answer.options[2]!.probability, 0)
  assert.ok(Math.abs(answer.options[0]!.probability - 0.5 / 0.95) < 1e-12)
  // Without a service confidence, the margin of the pick over the average of the others is used.
  assert.ok(Math.abs(answer.confidence - marginConfidence(answer.options, 'a')) < 1e-12)
  assert.equal(answer.confidenceSource, 'derived')
})

test('normalizeAnswers rejects answers that do not fit their questions', () => {
  const request: SystemOneRequest = { state: 'x', questions: { q: choice({ a: 'A', b: 'B' }) } }
  const bad = (answers: SystemOneResponse['answers']): SystemOneResponse => ({ answers })
  const cases = [
    bad({}),
    bad({ q: { type: 'noul', noul: 1 } }),
    bad({ q: { type: 'choice', choice: 'zzz', probabilities: { a: 1, b: 0 } } }),
    bad({ q: { type: 'choice', choice: 'a', probabilities: {} } }),
    bad({ q: { type: 'choice', choice: 'a', probabilities: { a: 7, b: 0 } } }),
  ]
  for (const response of cases) {
    const error = caught(() => normalizeAnswers(request, response))
    assert.equal(error.code, 'BAD_RESPONSE', error.message)
  }
})

test('marginConfidence measures the pick against the average of the rest', () => {
  const options = [{ key: 'a', probability: 0.6 }, { key: 'b', probability: 0.3 }, { key: 'c', probability: 0.1 }]
  assert.ok(Math.abs(marginConfidence(options, 'a') - 0.4) < 1e-12)
  assert.equal(marginConfidence([{ key: 'a', probability: 1 }], 'a'), 1)
})

test('the client sends the wire body with the configured model and key', async () => {
  const { value, calls, traces } = client()
  const result = await value.decide(REQUEST)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.url, ENDPOINT)
  const init = calls[0]!.init
  assert.equal(init.method, 'POST')
  assert.deepEqual({ ...(init.headers as Record<string, string>) }, { Authorization: 'Bearer secret-key', 'Content-Type': 'application/json' })
  assert.deepEqual(JSON.parse(String(init.body)), { model: 'decision-model', state: REQUEST.state, questions: REQUEST.questions })
  assert.equal(result.model, 'decision-model')
  assert.deepEqual(Object.keys(result.answers).sort(), ['severity', 'tool', 'urgent'])
  assert.deepEqual(result.usage, { input_tokens: 42, output_tokens: 0 })
  assert.equal(result.attempts, 1)
  assert.deepEqual(traces.map(trace => trace.kind), ['request', 'response', 'success'])
  // The audit exchange is the exact body sent and the response received.
  assert.equal(result.exchange.wire, 'systemone')
  assert.deepEqual(result.exchange.request, JSON.parse(String(init.body)))
  assert.deepEqual(result.exchange.response, { answers: ANSWERS, model: 'decision-model', usage: { input_tokens: 42, output_tokens: 0 } })
})

test('the client reports the request id and passes rate-limit headers by', async () => {
  const headers = {
    'x-ratelimit-limit-requests': '540', 'x-ratelimit-remaining-requests': '539', 'x-ratelimit-limit-tokens': '450000',
    'x-ratelimit-remaining-tokens': '449892', 'x-ratelimit-reset': '1', 'x-request-id': 'req_1',
  }
  const { value } = client({ handlers: [ok(ANSWERS, headers)] })
  const result = await value.decide(REQUEST)
  assert.equal(result.requestId, 'req_1')
  assert.equal('rateLimit' in result, false)
})

test('a request model overrides the client model', async () => {
  const { value, calls } = client()
  await value.decide({ ...REQUEST, model: 'decision-model-flash' })
  assert.equal((JSON.parse(String(calls[0]!.init.body)) as { model: string }).model, 'decision-model-flash')
})

test('429 waits for Retry-After, then succeeds', async () => {
  const error = { error: { code: 'rate_limit', message: 'slow down', type: 'systemone_error' } }
  const { value, sleeps, traces, calls } = client({ handlers: [json(429, error, { 'retry-after': '2' }), ok(ANSWERS)] })
  const result = await value.decide(REQUEST)
  assert.equal(result.attempts, 2)
  assert.equal(calls.length, 2)
  assert.deepEqual(sleeps, [2_000])
  assert.deepEqual(traces.map(trace => trace.kind), ['request', 'response', 'retry', 'request', 'response', 'success'])
  const retry = traces[2]!
  assert(retry.kind === 'retry')
  assert.equal(retry.error.code, 'RATE_LIMITED')
  assert.equal(retry.error.retryable, true)
})

test('5xx backs off exponentially with jitter', async () => {
  const { value, sleeps } = client({ handlers: [json(503, { error: { message: 'unavailable' } }), json(502, {}), ok(ANSWERS)] })
  const result = await value.decide(REQUEST)
  assert.equal(result.attempts, 3)
  // With random() = 1 the jitter reaches the ceiling: base * 2^(attempt - 1).
  assert.deepEqual(sleeps, [100, 200])
})

test('Retry-After is followed up to maxRetryAfterMs', async () => {
  const { value, sleeps } = client({ handlers: [json(429, {}, { 'retry-after': '120' }), ok(ANSWERS)], maxRetryAfterMs: 5_000 })
  await value.decide(REQUEST)
  assert.deepEqual(sleeps, [5_000])
})

test('a service retry delay is kept only when it is a positive finite number', () => {
  // Mirrors LlmError.providerRetryAfterMs: a delay a caller would wait on is a
  // positive finite number or nothing at all.
  assert.equal(new DecisionError('RATE_LIMITED', 'slow down', { retryAfterMs: 1_500 }).retryAfterMs, 1_500)
  assert.equal(new DecisionError('RATE_LIMITED', 'slow down', { retryAfterMs: Number.NaN }).retryAfterMs, undefined)
  assert.equal(new DecisionError('RATE_LIMITED', 'slow down', { retryAfterMs: Number.POSITIVE_INFINITY }).retryAfterMs, undefined)
  assert.equal(new DecisionError('RATE_LIMITED', 'slow down', { retryAfterMs: 0 }).retryAfterMs, undefined)
  assert.equal(new DecisionError('RATE_LIMITED', 'slow down', { retryAfterMs: -1 }).retryAfterMs, undefined)
})

test('retries stop at maxAttempts and throw the last error', async () => {
  const { value, traces, calls } = client({ handlers: [json(503, { error: { message: 'down' } })], maxAttempts: 2 })
  const error = await rejection(() => value.decide(REQUEST))
  assert.equal(error.code, 'UNAVAILABLE')
  assert.equal(error.attempt, 2)
  assert.equal(calls.length, 2)
  assert.equal(traces.at(-1)?.kind, 'error')
})

test('client and request faults are not retried', async () => {
  const cases: [Handler, string, string | undefined][] = [
    [json(400, { error: { code: 'state_too_long', message: 'too long', type: 'systemone_error' } }), 'BAD_REQUEST', 'state_too_long'],
    [json(422, { error: { code: 'question_failed', message: 'malformed', question: 'tool', reason: 'question_malformed', type: 'systemone_error' } }), 'BAD_REQUEST', 'question_failed'],
    [json(401, { error: { code: 'unauthorized', message: 'send your API key', type: 'systemone_error' } }), 'AUTH', 'unauthorized'],
    [json(403, { error: { code: 'forbidden', message: 'no', type: 'systemone_error' } }), 'AUTH', 'forbidden'],
    [json(403, { error: { code: 'model_not_allowed', message: 'unknown model', type: 'systemone_error' } }), 'MODEL_NOT_ALLOWED', 'model_not_allowed'],
    [json(404, { error: { code: 'not_found', message: 'no route', type: 'systemone_error' } }), 'NOT_FOUND', 'not_found'],
  ]
  for (const [handler, code, serviceCode] of cases) {
    const { value, calls, sleeps } = client({ handlers: [handler] })
    const error = await rejection(() => value.decide(REQUEST))
    assert.equal(error.code, code, error.message)
    assert.equal(error.serviceCode, serviceCode, error.message)
    assert.equal(error.retryable, false)
    assert.equal(calls.length, 1, code)
    assert.deepEqual(sleeps, [], code)
  }
})

test('a refused question is named on the error', async () => {
  const body = { error: { code: 'question_failed', message: 'question "tool" cannot be answered', question: 'tool', reason: 'question_malformed', type: 'systemone_error' } }
  const { value } = client({ handlers: [json(422, body)] })
  const error = await rejection(() => value.decide(REQUEST))
  assert.equal(error.question, 'tool')
  assert.match(error.message, /cannot be answered/)
})

test('a response that is not JSON or lacks answers is a BAD_RESPONSE', async () => {
  const text = async () => new Response('<html>gateway</html>', { status: 200 })
  for (const handler of [text, json(200, { model: 'x' }), ok({ tool: { type: 'noul', noul: 1 } })]) {
    const { value, calls } = client({ handlers: [handler] })
    const error = await rejection(() => value.decide(REQUEST))
    assert.equal(error.code, 'BAD_RESPONSE', error.message)
    assert.equal(calls.length, 1)
  }
})

test('a malformed request or a missing key sends nothing', async () => {
  const invalid = client()
  const error = await rejection(() => invalid.value.decide({ state: '', questions: REQUEST.questions }))
  assert.equal(error.code, 'INVALID_REQUEST')
  assert.equal(invalid.calls.length, 0)
  const keyless = client({ apiKey: () => undefined, apiKeyEnv: 'DECISION_API_KEY' })
  const missing = await rejection(() => keyless.value.decide(REQUEST))
  assert.equal(missing.code, 'AUTH_MISSING')
  assert.match(missing.message, /DECISION_API_KEY/)
  assert.equal(keyless.calls.length, 0)
})

test('cancelling the caller aborts without sending or retrying', async () => {
  const { value, calls } = client()
  const controller = new AbortController()
  controller.abort(new Error('turn cancelled'))
  const error = await rejection(() => value.decide(REQUEST, controller.signal))
  assert.equal(error.code, 'ABORTED')
  assert.equal(calls.length, 0)
})

test('a transport failure is retried as NETWORK, a timeout as TIMEOUT', async () => {
  const network: Handler = async () => { throw new TypeError('fetch failed', { cause: new Error('ECONNRESET') }) }
  const { value } = client({ handlers: [network, ok(ANSWERS)] })
  const result = await value.decide(REQUEST)
  assert.equal(result.attempts, 2)
  const timeout: Handler = (_url, init) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => { reject(new DOMException('aborted', 'TimeoutError')) })
  })
  const slow = client({ handlers: [timeout], timeoutMs: 20 })
  const error = await rejection(() => slow.value.decide(REQUEST))
  assert.equal(error.code, 'TIMEOUT')
  assert.equal(error.retryable, true)
  assert.equal(slow.calls.length, 3)
})

test('cancelling during backoff rejects with ABORTED', async () => {
  const { value } = client({
    handlers: [json(503, {}), ok(ANSWERS)],
    sleep: async (ms, signal) => { controller.abort(); await abortableSleep(ms, signal) },
  })
  const controller = new AbortController()
  const error = await rejection(() => value.decide(REQUEST, controller.signal))
  assert.equal(error.code, 'ABORTED')
})

test('parseRetryAfter reads seconds and HTTP dates', () => {
  assert.equal(parseRetryAfter('3', 0), 3_000)
  assert.equal(parseRetryAfter('2.5', 0), 2_500)
  assert.equal(parseRetryAfter(new Date(10_000).toUTCString(), 4_000), 6_000)
  assert.equal(parseRetryAfter('soon', 0), undefined)
  assert.equal(parseRetryAfter(null, 0), undefined)
})

test('probe lists the models the key may use', async () => {
  const models = { data: [{ id: 'decision-model' }, { alias_of: 'decision-model', id: 'decision-model' }, { object: 'model' }] }
  const { value, calls } = client({ handlers: [json(200, models)] })
  const result = await value.probe()
  assert.ok(result.ok)
  assert.deepEqual(result.models, ['decision-model', 'decision-model'])
  assert.equal(calls[0]!.url, 'https://decision.invalid/v1/models')
  const denied = client({ handlers: [json(401, { error: { code: 'unauthorized', message: 'bad key' } })] })
  const failure = await denied.value.probe()
  assert.equal(failure.ok, false)
  assert.ok(!failure.ok && failure.error.code === 'AUTH')
})

test('probe reads model names from a System One discovery response', async () => {
  const { value } = client({ handlers: [json(200, [{ name: 'systemone-latest', release_date: '2026-09-15' }])] })
  const result = await value.probe()
  assert.ok(result.ok)
  assert.deepEqual(result.models, ['systemone-latest'])
})

const COMPLETION_ENDPOINT = 'http://127.0.0.1:30000/v1/chat/completions'
const RESPONSES_ENDPOINT = 'http://127.0.0.1:30000/v1/responses'

/** Wrap decision answers in one chat-completion response, optionally dressed up by `wrap`. */
const completion = (answers: unknown, wrap: (json: string) => string = text => text): Handler =>
  async () => new Response(JSON.stringify({
    id: 'chatcmpl-1',
    object: 'chat.completion',
    created: 1,
    model: 'local-model',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: wrap(JSON.stringify({ answers })) } }],
    usage: { prompt_tokens: 100, completion_tokens: 12 },
  }), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'chat-req-1' } })

/** Wrap decision answers in one Responses-API response; `parts` splits the text over `output_text` blocks. */
const responses = (answers: unknown, parts = 1): Handler => {
  const text = JSON.stringify({ answers })
  const blocks = parts === 1 ? [text] : [text.slice(0, Math.floor(text.length / 2)), text.slice(Math.floor(text.length / 2))]
  return async () => new Response(JSON.stringify({
    id: 'resp_1',
    object: 'response',
    created_at: 1,
    model: 'local-model',
    status: 'completed',
    output: [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: blocks.map(block => ({ type: 'output_text', text: block, annotations: [] })) }],
    usage: { input_tokens: 90, output_tokens: 10, total_tokens: 100 },
  }), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'resp-req-1' } })
}

type CompletionOptions = ConstructorParameters<typeof CompletionDecisionClient>[0]

/** A completion client whose waits resolve at once and whose randomness is fixed. */
function completionClient(overrides: Partial<CompletionOptions> & { handlers?: Handler[] } = {}) {
  const { handlers = [completion(ANSWERS)], ...options } = overrides
  const transport = scripted(handlers)
  const traces: DecisionTrace[] = []
  const sleeps: number[] = []
  const value = new CompletionDecisionClient({
    endpoint: COMPLETION_ENDPOINT,
    apiKey: 'secret-key',
    fetch: transport.fetch,
    random: () => 1,
    sleep: async ms => { sleeps.push(ms) },
    onTrace: event => { traces.push(event) },
    baseDelayMs: 100,
    maxDelayMs: 1_000,
    ...options,
  })
  return { value, traces, sleeps, calls: transport.calls }
}

test('the completion adapter reads a bare answer map without an answers envelope', async () => {
  const bare = json(200, {
    model: 'local-model',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(ANSWERS) } }],
    usage: { prompt_tokens: 21, completion_tokens: 9 },
  })
  const { value } = completionClient({ handlers: [bare] })
  const result = await value.decide(REQUEST)
  assert.equal(result.attempts, 1)
  assert.equal(result.answers.tool?.type === 'choice' && result.answers.tool.choice, 'bash')
  assert.equal(result.answers.urgent?.type === 'noul' && result.answers.urgent.pYes, 0.9)
})

test('the completion adapter renders the decision as one chat request', async () => {
  const { value, calls } = completionClient()
  const result = await value.decide(REQUEST)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.url, COMPLETION_ENDPOINT)
  const init = calls[0]!.init
  assert.equal(init.method, 'POST')
  assert.deepEqual({ ...(init.headers as Record<string, string>) }, { Authorization: 'Bearer secret-key', 'Content-Type': 'application/json' })
  const body = JSON.parse(String(init.body)) as { model: string; messages: { role: string; content: string }[]; temperature: number; stream: boolean }
  assert.equal(body.model, DEFAULT_REMOTE_MODEL)
  assert.equal(body.temperature, 0)
  assert.equal(body.stream, false)
  assert.deepEqual(body.messages.map(message => message.role), ['system', 'user'])
  assert.match(body.messages[0]!.content, /JSON object/u)
  assert.match(body.messages[0]!.content, /"noul"/u)
  assert.ok(body.messages[1]!.content.includes(`Context:\n${REQUEST.state}`))
  assert.ok(body.messages[1]!.content.includes('"urgent"'))
  // The answers read like the native service's, and the usage translates.
  assert.deepEqual(Object.keys(result.answers).sort(), ['severity', 'tool', 'urgent'])
  assert.equal(result.model, 'local-model')
  assert.deepEqual(result.usage, { input_tokens: 100, output_tokens: 12 })
  assert.equal(result.requestId, 'chat-req-1')
  assert.equal(result.attempts, 1)
  // The exchange keeps the chat body and the full completion envelope.
  assert.equal(result.exchange.wire, 'chat')
  assert.deepEqual(result.exchange.request, body)
  assert.match(JSON.stringify(result.exchange.response), /"choices"/u)
})

test('the adapter reads answers out of fences and framing prose', async () => {
  const fenced = (text: string): string => `Here is my decision:\n\n\`\`\`json\n${text}\n\`\`\`\nHope that helps.`
  const { value } = completionClient({ handlers: [completion(ANSWERS, fenced)] })
  const result = await value.decide(REQUEST)
  const severity = result.answers.severity!
  assert(severity.type === 'score')
  assert.equal(severity.score, 1.8)
  assert.equal(severity.nearest, 2)
})

test('a score without its number is derived from its own distribution', async () => {
  const repaired = { ...ANSWERS, severity: { type: 'score', probabilities: { 0: 0.05, 1: 0.15, 2: 0.8 } } }
  const { value } = completionClient({ handlers: [completion(repaired)] })
  const severity = (await value.decide(REQUEST)).answers.severity!
  assert(severity.type === 'score')
  // The weighted index over its own mass: 0*0.05 + 1*0.15 + 2*0.8.
  assert.ok(Math.abs(severity.score - 1.75) < 1e-12)
  assert.equal(severity.nearest, 2)
  assert.equal(severity.confidenceSource, 'derived')
})

test('a bare boolean or a true/false distribution still answers a noul', async () => {
  const yes = completionClient({ handlers: [completion({ ...ANSWERS, urgent: { type: 'noul', noul: true } })] })
  const certain = (await yes.value.decide(REQUEST)).answers.urgent!
  assert(certain.type === 'noul')
  assert.equal(certain.pYes, 1)
  const split = completionClient({ handlers: [completion({ ...ANSWERS, urgent: { type: 'noul', probabilities: { true: 0.7, false: 0.3 } } })] })
  const urgent = (await split.value.decide(REQUEST)).answers.urgent!
  assert(urgent.type === 'noul')
  assert.ok(Math.abs(urgent.pYes - 0.7) < 1e-12)
})

test('an answer shape that does not fit is retried, then may land', async () => {
  const chatty: Handler = async () => new Response(JSON.stringify({
    choices: [{ message: { role: 'assistant', content: 'I would rather not answer in JSON, sorry.' } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const { value, calls, sleeps, traces } = completionClient({ handlers: [chatty, completion(ANSWERS)] })
  const result = await value.decide(REQUEST)
  assert.equal(result.attempts, 2)
  assert.equal(calls.length, 2)
  assert.deepEqual(sleeps, [100])
  assert.deepEqual(traces.map(trace => trace.kind), ['request', 'response', 'retry', 'request', 'response', 'success'])
  const retry = traces[2]!
  assert(retry.kind === 'retry')
  assert.equal(retry.error.code, 'BAD_RESPONSE')
  assert.equal(retry.error.retryable, true)
})

test('shape faults stop at maxAttempts and name the last fault', async () => {
  const empty = completion({})
  const { value, calls } = completionClient({ handlers: [empty, empty], maxAttempts: 2 })
  const error = await rejection(() => value.decide(REQUEST))
  assert.equal(error.code, 'BAD_RESPONSE')
  assert.equal(error.attempt, 2)
  assert.equal(calls.length, 2)
})

test('HTTP faults map to the same codes; FastAPI detail reads', async () => {
  const cases: [Handler, string][] = [
    [json(401, { error: { message: 'bad key' } }), 'AUTH'],
    [json(422, { detail: 'state is invalid' }), 'BAD_REQUEST'],
    [json(503, { detail: 'model loading' }), 'UNAVAILABLE'],
  ]
  for (const [handler, code] of cases) {
    const { value, calls, sleeps } = completionClient({ handlers: [handler, handler, handler] })
    const error = await rejection(() => value.decide(REQUEST))
    assert.equal(error.code, code, error.message)
    if (code === 'AUTH') {
      assert.equal(calls.length, 1)
      assert.deepEqual(sleeps, [])
    } else {
      assert.match(error.message, /bad key|state is invalid|model loading/)
    }
  }
})

test('a missing key sends nothing, as with the native interface', async () => {
  const { value, calls } = completionClient({ apiKey: () => undefined, apiKeyEnv: 'DECISION_API_KEY' })
  const error = await rejection(() => value.decide(REQUEST))
  assert.equal(error.code, 'AUTH_MISSING')
  assert.match(error.message, /DECISION_API_KEY/)
  assert.equal(calls.length, 0)
})

test('probe lists the models of the completion server', async () => {
  const { value, calls } = completionClient({ handlers: [json(200, { data: [{ id: 'local-model' }, { object: 'model' }] })] })
  const result = await value.probe()
  assert.ok(result.ok)
  assert.deepEqual(result.ok && result.models, ['local-model'])
  assert.equal(calls[0]!.url, 'http://127.0.0.1:30000/v1/models')
})

test('extractJson reads fenced, framed, and refuses empty completions', () => {
  const answers = { answers: { q: { type: 'noul', noul: 0.5 } } }
  assert.deepEqual(extractJson(JSON.stringify(answers)), answers)
  assert.deepEqual(extractJson(`\`\`\`json\n${JSON.stringify(answers)}\n\`\`\``), answers)
  assert.deepEqual(extractJson(`Sure!\n${JSON.stringify(answers)}\nDone.`), answers)
  assert.equal(caught(() => extractJson('no object here')).code, 'BAD_RESPONSE')
})

/** A client over the Responses API, otherwise like the chat one. */
function responsesClient(overrides: Partial<ConstructorParameters<typeof CompletionDecisionClient>[0]> & { handlers?: Handler[] } = {}) {
  return completionClient({ endpoint: RESPONSES_ENDPOINT, wire: 'responses' as const, handlers: [responses(ANSWERS)], ...overrides })
}

test('the responses wire renders the decision as one Responses request', async () => {
  const { value, calls } = responsesClient()
  const result = await value.decide(REQUEST)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.url, RESPONSES_ENDPOINT)
  const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>
  assert.equal(body.model, DEFAULT_REMOTE_MODEL)
  assert.equal(body.temperature, 0)
  assert.equal(body.max_output_tokens, 4_096)
  assert.ok(!('messages' in body) && !('max_tokens' in body) && !('stream' in body), 'carries no chat-completions fields')
  assert.match(String(body.instructions), /JSON object/u)
  const input = body.input as { role: string; content: string }[]
  assert.deepEqual(input.map(item => item.role), ['user'])
  assert.ok(input[0]!.content.includes(`Context:\n${REQUEST.state}`))
  // The answers read like the native service's, and the usage carries over name for name.
  assert.deepEqual(Object.keys(result.answers).sort(), ['severity', 'tool', 'urgent'])
  assert.equal(result.model, 'local-model')
  assert.deepEqual(result.usage, { input_tokens: 90, output_tokens: 10 })
  assert.equal(result.requestId, 'resp-req-1')
})

test('the responses wire joins an answer split over output_text blocks', async () => {
  const { value } = responsesClient({ handlers: [responses(ANSWERS, 3)] })
  const severity = (await value.decide(REQUEST)).answers.severity!
  assert(severity.type === 'score')
  assert.equal(severity.score, 1.8)
})

test('a response that reports failure is a retryable shape fault', async () => {
  const failed: Handler = async () => new Response(JSON.stringify({ id: 'resp_2', status: 'failed', output: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
  const { value, calls } = responsesClient({ handlers: [failed], maxAttempts: 1 })
  const error = await rejection(() => value.decide(REQUEST))
  assert.equal(error.code, 'BAD_RESPONSE')
  assert.match(error.message, /failed/u)
  assert.equal(calls.length, 1)
})

test('probe lists the models of a responses endpoint', async () => {
  const { value, calls } = responsesClient({ handlers: [json(200, { data: [{ id: 'local-model' }] })] })
  const result = await value.probe()
  assert.ok(result.ok)
  assert.deepEqual(result.ok && result.models, ['local-model'])
  assert.equal(calls[0]!.url, 'http://127.0.0.1:30000/v1/models')
})

test('both completion protocols reuse the question prefix and report cached input tokens', async () => {
  for (const wire of ['chat', 'responses'] as const) {
    const from = wire === 'chat' ? completion(ANSWERS) : responses(ANSWERS)
    const handlers: Handler[] = [async (url, init) => {
      const response = await from(url, init)
      const body = await response.json() as { usage: Record<string, unknown> }
      const details = wire === 'chat' ? 'prompt_tokens_details' : 'input_tokens_details'
      body.usage[details] = { cached_tokens: 24 }
      return Response.json(body)
    }]
    const { value, calls } = (wire === 'chat' ? completionClient : responsesClient)({ handlers })
    await value.decide(REQUEST)
    const result = await value.decide({ ...REQUEST, state: 'A different task and tool history.' })
    const chunks = calls.map(call => {
      const body = JSON.parse(String(call.init.body))
      return wire === 'chat'
        ? [body.messages[0].content, body.messages[1].content.split('\n\nContext:\n')[0]]
        : [body.instructions, body.input[0].content.split('\n\nContext:\n')[0]]
    })
    assert.deepEqual(chunks[0], chunks[1])
    assert.match(chunks[1]![1], /"severity"/u)
    assert.equal(result.usage?.cache_read_tokens, 24)
  }
})

/** A scripted Harness LLM service: each call consumes the next chunk plan and records the request. */
function harnessLlm(plans: (readonly StreamChunk[])[]): { llm: LlmStreamFace; calls: GenerateOptions[] } {
  const calls: GenerateOptions[] = []
  return {
    calls,
    llm: {
      stream(options) {
        calls.push(options)
        const chunks = plans[Math.min(calls.length - 1, plans.length - 1)]!
        return (async function* () {
          for (const chunk of chunks) yield chunk
        })()
      },
    },
  }
}

/** A completion stream carrying one answer text and optional usage. */
function completionChunks(text: string, usage?: TokenUsage): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    ...(usage === undefined ? [] : [{ type: 'usage', usage } as StreamChunk]),
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

/** The assistant text DeciLoop put in the one-shot prompt. */
function promptOf(options: GenerateOptions): string {
  const user = options.messages.find(message => message.role === 'user')
  return (user?.content ?? []).flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

test('the harness client asks the selected main route through the LLM service', async () => {
  const answer = `\`\`\`json\n${JSON.stringify({ answers: ANSWERS })}\n\`\`\``
  const { llm, calls } = harnessLlm([completionChunks(answer, { inputTokens: 10, outputTokens: 6, cacheReadTokens: 4 })])
  const client = new HarnessDecisionClient({
    llm, provider: 'deepseek-official', model: 'deepseek-chat', sleep: async () => {},
  })
  const result = await client.decide(REQUEST)

  // The route and model are the main model's, and the prompt carries the decision contract.
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.provider, 'deepseek-official')
  assert.equal(calls[0]?.model, 'deepseek-chat')
  assert.equal(calls[0]?.system, DECISION_SYSTEM_PROMPT)
  assert.match(promptOf(calls[0]!), /^Questions:\n/u)
  assert.match(promptOf(calls[0]!), /CI build failed/u)
  // The record names the route-qualified model.
  assert.equal(result.model, 'deepseek-official/deepseek-chat')
  assert.equal(result.answers.tool?.type, 'choice')
  assert.equal(result.answers.tool?.type === 'choice' ? result.answers.tool.choice : '', 'bash')
  // Disjoint Harness counters become the protocol's total input plus the cache read.
  assert.equal(result.usage?.input_tokens, 14)
  assert.equal(result.usage?.cache_read_tokens, 4)
  assert.equal(result.attempts, 1)
  // The exchange keeps the route call and the assistant text it returned.
  assert.equal(result.exchange.wire, 'harness')
  const sent = result.exchange.request as GenerateOptions
  assert.equal(sent.provider, 'deepseek-official')
  assert.equal(sent.model, 'deepseek-chat')
  assert.equal(sent.system, DECISION_SYSTEM_PROMPT)
  assert.match(promptOf(sent), /CI build failed/u)
  const received = result.exchange.response as { text: string; answers: unknown }
  assert.equal(received.text, answer)
  assert.deepEqual(received.answers, ANSWERS)
})

test('a configured decision effort is sent only when the route advertises it', async () => {
  const answer = completionChunks(JSON.stringify({ answers: ANSWERS }))
  const { llm, calls } = harnessLlm([answer])
  llm.resolveModelInfo = async () => ({ reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } })
  const client = new HarnessDecisionClient({
    llm, provider: 'gateway', model: 'decision-model', reasoningEffort: 'off' as GenerateOptions['reasoningEffort'],
    sleep: async () => {},
  })
  await client.decide(REQUEST)
  assert.equal(calls[0]?.reasoningEffort, 'off')
})

test('a decision effort the route cannot express is omitted rather than rejected', async () => {
  const answer = completionChunks(JSON.stringify({ answers: ANSWERS }))
  const unmodeled = harnessLlm([answer])
  unmodeled.llm.resolveModelInfo = async () => ({})
  await new HarnessDecisionClient({
    llm: unmodeled.llm, provider: 'gateway', model: 'decision-model', reasoningEffort: 'off' as GenerateOptions['reasoningEffort'],
    sleep: async () => {},
  }).decide(REQUEST)
  assert.equal(unmodeled.calls[0]?.reasoningEffort, undefined)

  // A route that reasons but cannot stop sends nothing either; forcing an
  // unsupported level would fail the whole call.
  const alwaysThinking = harnessLlm([answer])
  alwaysThinking.llm.resolveModelInfo = async () => ({ reasoning: { efforts: [{ id: 'high' }] } })
  await new HarnessDecisionClient({
    llm: alwaysThinking.llm, provider: 'gateway', model: 'decision-model', reasoningEffort: 'off' as GenerateOptions['reasoningEffort'],
    sleep: async () => {},
  }).decide(REQUEST)
  assert.equal(alwaysThinking.calls[0]?.reasoningEffort, undefined)
})

test('a followed answer that is not the contract is retried, then lands', async () => {
  const { llm, calls } = harnessLlm([
    completionChunks('I think the tools are probably fine.'),
    completionChunks(JSON.stringify({ answers: ANSWERS })),
  ])
  const client = new HarnessDecisionClient({
    llm, provider: 'gateway', model: 'main-model', sleep: async () => {},
  })
  const result = await client.decide(REQUEST)
  assert.equal(calls.length, 2)
  assert.equal(result.attempts, 2)
  assert.equal(result.answers.urgent?.type, 'noul')
})

test('a budgeted followed decision requires each positional row and tolerates trailing zeros in a vector', async () => {
  const { llm, calls } = harnessLlm([
    completionChunks(JSON.stringify({ answers: [[0.9, 0.1], 0.75] })),
    completionChunks(JSON.stringify({ answers: [[0.9], 0.75, [0, 1, 0, 0]] })),
    completionChunks(JSON.stringify({ answers: [[0.9, 0.1], 0.75, [0, 1, 0, 0]] })),
  ])
  const request: SystemOneRequest = {
    state: REQUEST.state,
    questions: {
      tool: { type: 'choice', instructions: 'Pick a tool', criteria: { bash: 'shell', read: 'file reader' } },
      urgent: { type: 'noul', instructions: 'Is this urgent?' },
      severity: { type: 'score', instructions: 'Rate it', criteria: ['none', 'minor', 'moderate', 'severe'] },
    },
  }
  const client = new HarnessDecisionClient({ llm, provider: 'gateway', model: 'model', compact: true, sleep: async () => {} })
  const result = await client.decide(request)
  // The first row was missing and retried; the second answer's short choice
  // vector is padded with trailing zeros, so it lands without another retry.
  assert.equal(result.attempts, 2)
  assert.equal(result.answers.tool?.type === 'choice' && result.answers.tool.choice, 'bash')
  assert.equal(result.answers.urgent?.type === 'noul' && result.answers.urgent.pYes, 0.75)
  assert.equal(result.answers.severity?.type === 'score' && result.answers.severity.score, 1)
  assert.match(calls[0]!.system ?? '', /one compact JSON object/u)
  assert.match(promptOf(calls[0]!), /^Questions:\n\[\[1,"c","tool","Pick a tool",\[\["bash","shell"\],\["read","file reader"\]\]\],\[2,"n","urgent"/u)
  assert.ok(calls[0]!.maxTokens !== undefined)
})

test('a compact follow shortlist ignores extra rows and requires rubric answers', async () => {
  const { llm, calls } = harnessLlm([
    // Row 4 is bookkeeping the plan does not ask about; the score row is still missing.
    completionChunks(JSON.stringify({ byRow: { '1': 0.8, '4': 0.5 } })),
    completionChunks(JSON.stringify({ byRow: { '2': 0.8 } })),
    completionChunks(JSON.stringify({ byRow: { '3': [1, 0], '2': 0.8 } })),
  ])
  const client = new HarnessDecisionClient({
    llm, provider: 'gateway', model: 'model', compact: true,
    reasoningEffort: 'off' as GenerateOptions['reasoningEffort'], sleep: async () => {},
  })
  const result = await client.decide({
    state: REQUEST.state,
    questions: {
      unused: { type: 'noul', instructions: 'Need search?' },
      wanted: { type: 'noul', instructions: 'Need lookup?' },
      risk: { type: 'score', instructions: 'Rate impact', criteria: ['read', 'write'] },
    },
  })
  assert.equal(result.attempts, 3)
  assert.equal(calls[0]!.reasoningEffort, 'off')
  assert.equal(result.answers.unused?.type === 'noul' && result.answers.unused.pYes, 0)
  assert.equal(result.answers.wanted?.type === 'noul' && result.answers.wanted.pYes, 0.8)
  assert.equal(result.answers.risk?.type === 'score' && result.answers.risk.score, 0)
})

test('a compact choice left unanswered is retried with the missing row named', async () => {
  const request: SystemOneRequest = {
    state: 'Analyze the market and report.',
    questions: {
      skill: { type: 'choice', instructions: 'Which skill applies?', criteria: {
        'dsh-doc': 'Harness docs', dws: 'DingTalk tools', '(no skill)': 'No skill matches',
      } },
      risk: { type: 'score', instructions: 'How consequential is this?', criteria: ['low', 'mid', 'high'] },
    },
  }
  const { llm, calls } = harnessLlm([
    // The thinking-off model omits the choice row and answers only the score.
    completionChunks(JSON.stringify({ byRow: { '2': [0.1, 0.2, 0.7] } })),
    completionChunks(JSON.stringify({ byRow: { '1': [0, 0, 1], '2': [0.1, 0.2, 0.7] } })),
  ])
  const client = new HarnessDecisionClient({
    llm, provider: 'gateway', model: 'decision-model', compact: true,
    reasoningEffort: 'off' as GenerateOptions['reasoningEffort'], sleep: async () => {},
  })
  const result = await client.decide(request)
  assert.equal(result.attempts, 2)
  assert.match(calls[1]!.system ?? '', /Correction:/u)
  assert.match(calls[1]!.system ?? '', /"skill"/u)
  assert.equal(result.answers.skill?.type === 'choice' && result.answers.skill.choice, '(no skill)')
})

test('a compact answer that keeps omitting a row lands on the final attempt with conservative defaults', async () => {
  const request: SystemOneRequest = {
    state: 'Analyze the market and report.',
    questions: {
      skill: { type: 'choice', instructions: 'Which skill applies?', criteria: {
        'dsh-doc': 'Harness docs', dws: 'DingTalk tools', '(no skill)': 'No skill matches',
      } },
      risk: { type: 'score', instructions: 'How consequential is this?', criteria: ['low', 'mid', 'high'] },
    },
  }
  const omitted = completionChunks(JSON.stringify({ byRow: { '2': [0.1, 0.2, 0.7] } }))
  const { llm } = harnessLlm([omitted])
  const client = new HarnessDecisionClient({
    llm, provider: 'gateway', model: 'decision-model', compact: true, maxAttempts: 2,
    reasoningEffort: 'off' as GenerateOptions['reasoningEffort'], sleep: async () => {},
  })
  const result = await client.decide(request)
  // The earlier attempt retried with the missing row named; the final one reads
  // the omitted skill as none rather than failing the whole decision.
  assert.equal(result.attempts, 2)
  assert.equal(result.answers.skill?.type === 'choice' && result.answers.skill.choice, '(no skill)')
  assert.equal(result.answers.risk?.type === 'score' && result.answers.risk.nearest, 2)
})

test('a compact choice accepts a bare option name and pads a short probability vector', async () => {
  const request: SystemOneRequest = {
    state: 'Analyze the market and report.',
    questions: {
      skill: { type: 'choice', instructions: 'Which skill applies?', criteria: {
        'dsh-doc': 'Harness docs', dws: 'DingTalk tools', '(no skill)': 'No skill matches',
      } },
      risk: { type: 'score', instructions: 'How consequential is this?', criteria: ['low', 'mid', 'high'] },
    },
  }
  const { llm } = harnessLlm([completionChunks(JSON.stringify({ byRow: { '1': 'none', '2': [0.7] } }))])
  const client = new HarnessDecisionClient({
    llm, provider: 'gateway', model: 'decision-model', compact: true,
    reasoningEffort: 'off' as GenerateOptions['reasoningEffort'], sleep: async () => {},
  })
  const result = await client.decide(request)
  assert.equal(result.attempts, 1)
  assert.equal(result.answers.skill?.type === 'choice' && result.answers.skill.choice, '(no skill)')
  assert.equal(result.answers.risk?.type === 'score' && result.answers.risk.score, 0)
})

test('a compact answer is read from bare named or row maps and nested envelopes', async () => {
  const request: SystemOneRequest = {
    state: 'Analyze the market and report.',
    questions: {
      skill: { type: 'choice', instructions: 'Which skill applies?', criteria: {
        'dsh-doc': 'Harness docs', dws: 'DingTalk tools', '(no skill)': 'No skill matches',
      } },
      risk: { type: 'score', instructions: 'How consequential is this?', criteria: ['low', 'mid', 'high'] },
    },
  }
  const shapes: readonly unknown[] = [
    // Named answers without an `answers` envelope.
    { skill: '(no skill)', risk: [0.1, 0.2, 0.7] },
    // Row maps without a `byRow` envelope, 1-based and 0-based.
    { '1': [0, 0, 1], '2': [0.1, 0.2, 0.7] },
    { '0': [0, 0, 1], '1': [0.1, 0.2, 0.7] },
    // A top-level positional array.
    [[0, 0, 1], [0.1, 0.2, 0.7]],
    // One nested envelope around a row map.
    { answers: { byRow: { '1': [0, 0, 1], '2': [0.1, 0.2, 0.7] } } },
    // A provider envelope around a named answer map.
    { response: { skill: '(no skill)', risk: [0.1, 0.2, 0.7] } },
    // A JSON object encoded once more as a string.
    JSON.stringify({ byRow: { '1': [0, 0, 1], '2': [0.1, 0.2, 0.7] } }),
    // A row map whose envelope is a JSON string.
    { answers: JSON.stringify({ byRow: { '1': [0, 0, 1], '2': [0.1, 0.2, 0.7] } }) },
  ]
  for (const shape of shapes) {
    const { llm } = harnessLlm([completionChunks(JSON.stringify(shape))])
    const client = new HarnessDecisionClient({
      llm, provider: 'gateway', model: 'decision-model', compact: true,
      reasoningEffort: 'off' as GenerateOptions['reasoningEffort'], sleep: async () => {},
    })
    const result = await client.decide(request)
    assert.equal(result.attempts, 1)
    assert.equal(result.answers.skill?.type === 'choice' && result.answers.skill.choice, '(no skill)')
    assert.equal(result.answers.risk?.type === 'score' && result.answers.risk.nearest, 2)
  }
})

test('a full decision answer is read from bare named maps and one-value envelopes', async () => {
  const request: SystemOneRequest = {
    state: 'Analyze the market and report.',
    questions: {
      skill: { type: 'choice', instructions: 'Which skill applies?', criteria: {
        'dsh-doc': 'Harness docs', dws: 'DingTalk tools', '(no skill)': 'No skill matches',
      } },
      risk: { type: 'score', instructions: 'How consequential is this?', criteria: ['low', 'mid', 'high'] },
    },
  }
  const answers = {
    skill: { type: 'choice', choice: '(no skill)', probabilities: { 'dsh-doc': 0, dws: 0, '(no skill)': 1 } },
    risk: { type: 'score', probabilities: { '0': 0.1, '1': 0.2, '2': 0.7 } },
  }
  const shapes: readonly unknown[] = [
    answers,
    { answers },
    { answers: JSON.stringify(answers) },
    { response: { answers } },
    { result: { answers: [answers.skill, answers.risk] } },
  ]
  for (const shape of shapes) {
    const { llm } = harnessLlm([completionChunks(JSON.stringify(shape))])
    const client = new HarnessDecisionClient({
      llm, provider: 'gateway', model: 'decision-model', sleep: async () => {},
    })
    const result = await client.decide(request)
    assert.equal(result.attempts, 1)
    assert.equal(result.answers.skill?.type === 'choice' && result.answers.skill.choice, '(no skill)')
    assert.ok(result.answers.risk?.type === 'score' && Math.abs(result.answers.risk.score - 1.6) < 1e-9)
  }
})

test('a budget-exhausted followed decision retries once without the compact cap', async () => {
  const answer = JSON.stringify({ answers: [[0.25, 0.75], 0.9, [0.05, 0.15, 0.8]] })
  const { llm, calls } = harnessLlm([
    [
      { type: 'usage', usage: { inputTokens: 200, outputTokens: 750 } },
      { type: 'finish', reason: { kind: 'max-tokens' } },
    ],
    completionChunks(answer),
    completionChunks(answer),
  ])
  const client = new HarnessDecisionClient({ llm, provider: 'gateway', model: 'decision-model', compact: true,
    sleep: async () => {} })
  const result = await client.decide(REQUEST)
  assert.equal(calls.length, 2)
  assert.equal(result.attempts, 2)
  assert.ok(calls[0]!.maxTokens !== undefined)
  // The retry leaves the ceiling to the route, so a reasoning model can finish its JSON.
  assert.equal(calls[1]!.maxTokens, undefined)
  assert.equal(result.answers.tool?.type === 'choice' && result.answers.tool.choice, 'bash')
  assert.equal(result.answers.urgent?.type === 'noul' && result.answers.urgent.pYes, 0.9)

  // The route has proven it needs the wider ceiling, so later decisions start relaxed.
  await client.decide(REQUEST)
  assert.equal(calls[2]!.maxTokens, undefined)
})

test('a budget-exhausted followed decision falls back when the relaxed retry also exhausts', async () => {
  const unreachable: StreamChunk[] = [
    { type: 'usage', usage: { inputTokens: 200, outputTokens: 750 } },
    { type: 'finish', reason: { kind: 'max-tokens' } },
  ]
  const { llm, calls } = harnessLlm([unreachable, unreachable])
  const client = new HarnessDecisionClient({ llm, provider: 'gateway', model: 'model', compact: true,
    sleep: async () => {} })
  const error = await rejection(() => client.decide(REQUEST))
  assert.match(error.message, /reached its output budget/u)
  assert.equal(error.attempt, 2)
  assert.equal(calls.length, 2)
  assert.equal(calls[1]!.maxTokens, undefined)
})

test('a compact answer truncated by the cap is retried once without it', async () => {
  const { llm, calls } = harnessLlm([
    [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: '{"answers":[[0.25,0.75],0.9' },
      { type: 'finish', reason: { kind: 'max-tokens' } },
    ],
    completionChunks(JSON.stringify({ answers: [[0.25, 0.75], 0.9, [0.05, 0.15, 0.8]] })),
  ])
  const client = new HarnessDecisionClient({ llm, provider: 'gateway', model: 'decision-model', compact: true,
    sleep: async () => {} })
  const result = await client.decide(REQUEST)
  assert.equal(result.attempts, 2)
  assert.equal(calls[1]!.maxTokens, undefined)
  assert.equal(result.answers.tool?.type === 'choice' && result.answers.tool.choice, 'bash')
})

test('a followed route failure keeps its AUTH code and is not retried here', async () => {
  const { llm, calls } = harnessLlm([[
    { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: 'the key was rejected' } } },
  ]])
  const client = new HarnessDecisionClient({
    llm, provider: 'deepseek-official', model: 'deepseek-chat', maxAttempts: 3, sleep: async () => {},
  })
  const error = await rejection(() => client.decide(REQUEST))
  assert.equal(error.code, 'AUTH')
  // The route's own retry policy owns transport faults; the decision layer sends once.
  assert.equal(calls.length, 1)
})

test('a followed decision with no selected route is a local invalid request', async () => {
  const { llm, calls } = harnessLlm([completionChunks(JSON.stringify({ answers: ANSWERS }))])
  const client = new HarnessDecisionClient({ llm, provider: '', model: '', sleep: async () => {} })
  const error = await rejection(() => client.decide(REQUEST))
  assert.equal(error.code, 'INVALID_REQUEST')
  assert.equal(calls.length, 0)
})
