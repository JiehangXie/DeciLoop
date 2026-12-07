/**
 * Adapter that answers the System One decision protocol over remote APIs:
 * chat completions (`POST /v1/chat/completions`) or the newer Responses API
 * (`POST /v1/responses`), chosen per client.
 *
 * The native protocol carries typed questions; this adapter converts them
 * client-side: the state and questions become one JSON contract in the prompt,
 * the model's JSON becomes a System One response, and the validation,
 * normalization, retry, and tracing the protocol layer already ships are
 * reused untouched. A generated answer may go wrong in ways a logits reader
 * cannot — prose around the JSON, a drifted shape — so response-shape faults
 * are retried, where the native client fails fast.
 * @module deciloop/protocol/completion
 */

import { DEFAULT_COMPLETION_ENDPOINT, DEFAULT_REMOTE_MODEL, DEFAULT_RESPONSES_ENDPOINT } from '../shared/interfaces.ts';
import { abortableSleep, parseRetryAfter, type DecisionResult, type DecisionTrace } from './client.ts';
import { DecisionError, isFiniteNumber, isRecord, type DecisionErrorCode } from './errors.ts';
import { normalizeAnswers } from './normalize.ts';
import { DECISION_SYSTEM_PROMPT, decisionAnswers, decisionContext, extractJson, repairAnswers } from './prompt.ts';
import type { DecisionClient, SystemOneRequest, SystemOneResponse, SystemOneUsage } from './types.ts';
import { validateRequest } from './validate.ts';

// The fallbacks live in the shared layer, so the configuration card shows the
// same endpoint and model a blank field resolves to.
export { DEFAULT_COMPLETION_ENDPOINT, DEFAULT_REMOTE_MODEL, DEFAULT_RESPONSES_ENDPOINT };
// Kept exported here so existing callers and tests keep one import path.
export { extractJson };

/** Token accounting, translated from the usage block: chat names `prompt_tokens`, Responses `input_tokens`. */
function usageOf(completion: Record<string, unknown>): SystemOneUsage | null {
  const usage = completion.usage;
  if (!isRecord(usage)) return null;
  const input = isFiniteNumber(usage.prompt_tokens) ? usage.prompt_tokens : isFiniteNumber(usage.input_tokens) ? usage.input_tokens : undefined;
  if (input === undefined) return null;
  const output = isFiniteNumber(usage.completion_tokens) ? usage.completion_tokens : isFiniteNumber(usage.output_tokens) ? usage.output_tokens : undefined;
  const details = isRecord(usage.prompt_tokens_details) ? usage.prompt_tokens_details : usage.input_tokens_details;
  const cached = isRecord(details) && isFiniteNumber(details.cached_tokens) ? details.cached_tokens : usage.prompt_cache_hit_tokens;
  return {
    input_tokens: input,
    ...(output === undefined ? {} : { output_tokens: output }),
    ...(isFiniteNumber(cached) && cached >= 0 ? { cache_read_tokens: cached } : {}),
  };
}

/** The assistant text of one chat-completions response: its first choice's message. */
function chatText(parsed: Record<string, unknown>): string | undefined {
  const first = Array.isArray(parsed.choices) ? parsed.choices[0] : undefined;
  return isRecord(first) && isRecord(first.message) && typeof first.message.content === 'string'
    ? first.message.content
    : undefined;
}

/** The assistant text of one Responses-API response: its message items' `output_text` blocks, joined. */
function responsesText(parsed: Record<string, unknown>): string | undefined {
  if (!Array.isArray(parsed.output)) return undefined;
  const parts: string[] = [];
  for (const item of parsed.output) {
    if (!isRecord(item) || item.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const block of item.content) {
      if (isRecord(block) && block.type === 'output_text' && typeof block.text === 'string') parts.push(block.text);
    }
  }
  return parts.length === 0 ? undefined : parts.join('\n');
}

/** Describe a transport failure, keeping the cause Node attaches to `fetch` errors. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause: unknown = error.cause;
  return cause instanceof Error && cause.message !== error.message ? `${error.message}: ${cause.message}` : error.message;
}

/** The error of a completion response that is not 2xx; a `detail` field and a generic `error` both read. */
async function httpError(response: Response, attempt: number, nowMs: number): Promise<DecisionError> {
  const text = await response.text().catch(() => '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON: fall through to the status text.
  }
  const envelope = isRecord(parsed) && isRecord(parsed.error)
    ? parsed.error
    : isRecord(parsed) && typeof parsed.detail === 'string'
      ? { message: parsed.detail }
      : parsed;
  const message = isRecord(envelope) && typeof envelope.message === 'string'
    ? envelope.message
    : (text.trim().slice(0, 300) || response.statusText || 'no detail');
  const code: DecisionErrorCode = response.status === 429
    ? 'RATE_LIMITED'
    : response.status === 401 || response.status === 403
      ? 'AUTH'
      : response.status === 404
        ? 'NOT_FOUND'
        : response.status === 408 || response.status === 425 || response.status >= 500
          ? 'UNAVAILABLE'
          : response.status >= 400 && response.status < 500
            ? 'BAD_REQUEST'
            : 'BAD_RESPONSE';
  return new DecisionError(code, `HTTP ${response.status}: ${message}`, {
    status: response.status,
    attempt,
    requestId: response.headers.get('x-request-id') ?? undefined,
    retryAfterMs: parseRetryAfter(response.headers.get('retry-after'), nowMs),
    retryable: code === 'RATE_LIMITED' || code === 'UNAVAILABLE',
  });
}

/** Which remote API the endpoint speaks. */
export type RemoteWire = 'chat' | 'responses';

/** Constructor options; the transport hooks exist so tests substitute them. */
export interface CompletionClientOptions {
  readonly endpoint: string;
  /** The remote API the endpoint speaks; chat completions by default. */
  readonly wire?: RemoteWire;
  readonly model?: string;
  /** The key, or a function returning it, which lets a caller read a fresh environment on every request. */
  readonly apiKey?: string | (() => string | undefined | Promise<string | undefined>);
  /** Name reported when no key is configured. */
  readonly apiKeyEnv?: string;
  /** Deadline of one attempt. */
  readonly timeoutMs?: number;
  /** Requests sent at most, including the first. */
  readonly maxAttempts?: number;
  /** Delay before the first retry when the service sets none. */
  readonly baseDelayMs?: number;
  /** Longest exponential backoff. `Retry-After` is followed up to `maxRetryAfterMs`. */
  readonly maxDelayMs?: number;
  readonly maxRetryAfterMs?: number;
  /** Longest answer this adapter asks for. */
  readonly maxTokens?: number;
  readonly headers?: Readonly<Record<string, string>>;
  /** Transport; tests substitute one. */
  readonly fetch?: typeof globalThis.fetch;
  readonly random?: () => number;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly onTrace?: (event: DecisionTrace) => void;
}

/** Options with defaults applied. */
interface ResolvedOptions {
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly maxRetryAfterMs: number;
  readonly maxTokens: number;
  readonly wire: RemoteWire;
  readonly fetch: typeof globalThis.fetch;
  readonly random: () => number;
  readonly now: () => number;
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 400;
const DEFAULT_MAX_DELAY_MS = 8_000;
const DEFAULT_MAX_RETRY_AFTER_MS = 30_000;
const DEFAULT_MAX_TOKENS = 4_096;

/**
 * A decision client that speaks one of the compatible remote APIs — chat
 * completions or the Responses API: any server answering
 * `POST /v1/chat/completions` or `POST /v1/responses`, local or hosted, can
 * decide for the agent.
 */
export class CompletionDecisionClient implements DecisionClient {
  private readonly options: CompletionClientOptions;
  private readonly resolved: ResolvedOptions;

  constructor(options: CompletionClientOptions) {
    if (options.endpoint.trim() === '') throw new DecisionError('INVALID_REQUEST', 'endpoint must not be empty');
    this.options = options;
    this.resolved = {
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxAttempts: Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS),
      baseDelayMs: options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS,
      maxDelayMs: options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS,
      maxRetryAfterMs: options.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS,
      maxTokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
      wire: options.wire ?? 'chat',
      fetch: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
      random: options.random ?? Math.random,
      now: options.now ?? Date.now,
      sleep: options.sleep ?? abortableSleep,
    };
  }

  /** The endpoint this client sends to. */
  get endpoint(): string {
    return this.options.endpoint;
  }

  /** The model used when a request names none. */
  get model(): string {
    return this.options.model ?? DEFAULT_REMOTE_MODEL;
  }

  private trace(event: DecisionTrace): void {
    this.options.onTrace?.(event);
  }

  private async resolveApiKey(): Promise<string | undefined> {
    const source = this.options.apiKey;
    if (source === undefined) return undefined;
    return typeof source === 'function' ? source() : source;
  }

  /** Throw `ABORTED` when the caller has cancelled. */
  private assertLive(signal: AbortSignal | undefined): void {
    if (signal?.aborted) throw new DecisionError('ABORTED', 'decision cancelled', { cause: signal.reason });
  }

  /** Delay before the next attempt: the service's own ask, or exponential backoff with jitter. */
  backoff(error: DecisionError, attempt: number): number {
    const { baseDelayMs, maxDelayMs, maxRetryAfterMs, random } = this.resolved;
    if (error.retryAfterMs !== undefined) return Math.min(maxRetryAfterMs, error.retryAfterMs);
    const ceiling = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
    return Math.round(ceiling * (0.5 + 0.5 * random()));
  }

  /** A shape fault the model may correct on a later attempt. */
  private unfit(error: DecisionError, attempt: number): DecisionError {
    return new DecisionError('BAD_RESPONSE', error.message, { attempt, retryable: true, question: error.question });
  }

  /** Send one attempt. */
  private async send(body: string, apiKey: string, request: SystemOneRequest, attempt: number, signal: AbortSignal | undefined, wireRequest: unknown): Promise<DecisionResult> {
    const { timeoutMs, fetch, now } = this.resolved;
    const startedAt = now();
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    const cancelled = (error: unknown): DecisionError => signal?.aborted === true
      ? new DecisionError('ABORTED', 'decision cancelled', { attempt, cause: error })
      : timeout.aborted
        ? new DecisionError('TIMEOUT', `no answer within ${timeoutMs} ms`, { attempt, retryable: true, cause: error })
        : new DecisionError('NETWORK', `request failed: ${describe(error)}`, { attempt, retryable: true, cause: error });
    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          ...this.options.headers,
        },
        body,
        signal: combined,
      });
    } catch (error: unknown) {
      throw cancelled(error);
    }
    this.trace({ kind: 'response', attempt, status: response.status, elapsedMs: now() - startedAt });
    const requestId = response.headers.get('x-request-id');
    if (!response.ok) throw await httpError(response, attempt, now());
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch (error: unknown) {
      if (signal?.aborted === true || timeout.aborted) throw cancelled(error);
      throw this.unfit(new DecisionError('BAD_RESPONSE', 'the response is not JSON'), attempt);
    }
    if (!isRecord(parsed)) throw this.unfit(new DecisionError('BAD_RESPONSE', 'the response is not a completion object'), attempt);
    if (parsed.status === 'failed') throw this.unfit(new DecisionError('BAD_RESPONSE', 'the response reports status "failed"'), attempt);
    const content = this.resolved.wire === 'responses' ? responsesText(parsed) : chatText(parsed);
    if (content === undefined) throw this.unfit(new DecisionError('BAD_RESPONSE', 'the response carries no assistant text'), attempt);
    let wire: SystemOneResponse;
    let answers: ReturnType<typeof normalizeAnswers>;
    try {
      const raw = decisionAnswers(extractJson(content), request);
      repairAnswers(request, raw);
      wire = {
        answers: raw as SystemOneResponse['answers'],
        ...(typeof parsed.model === 'string' ? { model: parsed.model } : {}),
        ...(typeof parsed.id === 'string' ? { id: parsed.id } : {}),
        usage: usageOf(parsed) ?? undefined,
      };
      // Normalization is the strict gate: whatever does not fit the questions is a retryable shape fault.
      answers = normalizeAnswers(request, wire);
    } catch (error: unknown) {
      if (error instanceof DecisionError && error.code === 'BAD_RESPONSE') throw this.unfit(error, attempt);
      throw error;
    }
    return {
      model: wire.model ?? this.model,
      answers,
      usage: wire.usage ?? null,
      elapsedMs: now() - startedAt,
      attempts: attempt,
      requestId: requestId ?? null,
      response: wire,
      exchange: { wire: this.resolved.wire, request: wireRequest, response: parsed },
    };
  }

  /** One decision as a chat-completions request body. */
  private chatRequest(request: SystemOneRequest, model: string, maxTokens: number): unknown {
    return {
      model,
      messages: [
        { role: 'system', content: DECISION_SYSTEM_PROMPT },
        { role: 'user', content: decisionContext(request) },
      ],
      temperature: 0,
      max_tokens: maxTokens,
      stream: false,
    };
  }

  /** One decision as a Responses-API request body: `instructions` carry the contract, `input` the context. */
  private responsesRequest(request: SystemOneRequest, model: string, maxTokens: number): unknown {
    return {
      model,
      instructions: DECISION_SYSTEM_PROMPT,
      input: [{ role: 'user', content: decisionContext(request) }],
      temperature: 0,
      max_output_tokens: maxTokens,
    };
  }

  /**
   * Ask every question of one request, over one remote call.
   * @param request - questions and the state they are about.
   * @param signal - cancels the wait; an aborted decision rejects with `ABORTED` and sends nothing further.
   * @returns the normalized answers.
   * @throws a `DecisionError` naming the first fault: locally (`INVALID_REQUEST`, `AUTH_MISSING`) or after the last attempt.
   */
  async decide(request: SystemOneRequest, signal?: AbortSignal): Promise<DecisionResult> {
    validateRequest(request);
    const apiKey = await this.resolveApiKey();
    if (apiKey === undefined || apiKey === '') {
      throw new DecisionError('AUTH_MISSING', `no API key: set ${this.options.apiKeyEnv ?? 'the decision model API key'}`);
    }
    const { now, sleep, maxAttempts, maxTokens, wire } = this.resolved;
    const model = request.model ?? this.model;
    const wireRequest = wire === 'responses' ? this.responsesRequest(request, model, maxTokens) : this.chatRequest(request, model, maxTokens);
    const body = JSON.stringify(wireRequest);
    const startedAt = now();
    for (let attempt = 1; ; attempt++) {
      this.assertLive(signal);
      this.trace({ kind: 'request', attempt, questions: Object.keys(request.questions).length, stateChars: body.length, startedAt });
      let failure: DecisionError;
      try {
        const result = await this.send(body, apiKey, request, attempt, signal, wireRequest);
        this.trace({ kind: 'success', attempts: attempt, elapsedMs: now() - startedAt });
        return result;
      } catch (error: unknown) {
        failure = error instanceof DecisionError ? error : new DecisionError('NETWORK', describe(error), { attempt, retryable: true, cause: error });
      }
      const elapsedMs = now() - startedAt;
      if (!failure.retryable || attempt >= maxAttempts) {
        this.trace({ kind: 'error', attempts: attempt, elapsedMs, error: failure });
        throw failure;
      }
      const delayMs = this.backoff(failure, attempt);
      this.trace({ kind: 'retry', attempt, delayMs, error: failure });
      await sleep(delayMs, signal);
    }
  }

  /**
   * Check the endpoint and key without spending a decision: the server's `GET /v1/models`.
   * @param signal - cancels the probe.
   * @returns the served models, or the error that stopped the probe.
   */
  async probe(signal?: AbortSignal): Promise<{ ok: true; models: readonly string[]; elapsedMs: number } | { ok: false; error: DecisionError }> {
    const apiKey = await this.resolveApiKey();
    if (apiKey === undefined || apiKey === '') {
      return { ok: false, error: new DecisionError('AUTH_MISSING', `no API key: set ${this.options.apiKeyEnv ?? 'the decision model API key'}`) };
    }
    if (!/\/(?:chat\/completions|responses)\/?$/.test(this.endpoint)) {
      return { ok: false, error: new DecisionError('NOT_FOUND', `cannot list models for endpoint ${this.endpoint}`) };
    }
    const startedAt = this.resolved.now();
    try {
      const response = await this.resolved.fetch(this.endpoint.replace(/\/(?:chat\/completions|responses)\/?$/, '/models'), {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}`, ...this.options.headers },
        signal: signal === undefined ? AbortSignal.timeout(this.resolved.timeoutMs) : AbortSignal.any([signal, AbortSignal.timeout(this.resolved.timeoutMs)]),
      });
      if (!response.ok) return { ok: false, error: await httpError(response, 1, this.resolved.now()) };
      const parsed: unknown = await response.json();
      const data: unknown = isRecord(parsed) ? parsed.data : undefined;
      const models = Array.isArray(data)
        ? data.flatMap(entry => isRecord(entry) && typeof entry.id === 'string' ? [entry.id] : [])
        : [];
      return { ok: true, models, elapsedMs: this.resolved.now() - startedAt };
    } catch (error: unknown) {
      return { ok: false, error: new DecisionError('NETWORK', `probe failed: ${describe(error)}`, { cause: error }) };
    }
  }
}
