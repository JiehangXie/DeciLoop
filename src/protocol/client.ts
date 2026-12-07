/**
 * Client of the System One decision API.
 *
 * Sends one request with retry and backoff, and returns answers shaped for
 * policy and display. Every request, retry, response, and failure is reported
 * through `onTrace`, so a caller can show a decision while it runs.
 * @module deciloop/protocol/client
 */

import { DEFAULT_ENDPOINT, DEFAULT_MODEL } from '../shared/interfaces.ts';
import type { DecisionExchange } from '../shared/contract.ts';
import { DecisionError, isFiniteNumber, isRecord, type DecisionErrorCode } from './errors.ts';
import { DEFAULT_LIMITS, type SystemOneLimits } from './limits.ts';
import { normalizeAnswers } from './normalize.ts';
import type { NormalizedAnswer, SystemOneRequest, SystemOneResponse, SystemOneUsage } from './types.ts';
import { validateRequest } from './validate.ts';

// The fallbacks live in the shared layer, so the configuration card shows the
// same endpoint and model a blank field resolves to.
export { DEFAULT_ENDPOINT, DEFAULT_MODEL };

/** A completed decision. */
export interface DecisionResult {
  /** Model that answered. */
  readonly model: string;
  /** One normalized answer per requested question, keyed by question name. */
  readonly answers: Readonly<Record<string, NormalizedAnswer>>;
  readonly usage: SystemOneUsage | null;
  /** Wall time of every attempt, in milliseconds. */
  readonly elapsedMs: number;
  /** Requests sent, including failed ones. */
  readonly attempts: number;
  readonly requestId: string | null;
  /** The parsed response as the service sent it. */
  readonly response: SystemOneResponse;
  /** The JSON documents sent and received, formatted by the audit view. */
  readonly exchange: DecisionExchange;
}

/** What happened while a decision ran, in order. */
export type DecisionTrace =
  | { readonly kind: 'request'; readonly attempt: number; readonly questions: number; readonly stateChars: number; readonly startedAt: number }
  | { readonly kind: 'response'; readonly attempt: number; readonly status: number; readonly elapsedMs: number }
  | { readonly kind: 'retry'; readonly attempt: number; readonly delayMs: number; readonly error: DecisionError }
  | { readonly kind: 'success'; readonly attempts: number; readonly elapsedMs: number }
  | { readonly kind: 'error'; readonly attempts: number; readonly elapsedMs: number; readonly error: DecisionError };

/** Constructor options. */
export interface SystemOneClientOptions {
  readonly endpoint: string;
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
  readonly limits?: Partial<SystemOneLimits>;
  readonly headers?: Readonly<Record<string, string>>;
  /** Transport; tests substitute one. */
  readonly fetch?: typeof globalThis.fetch;
  readonly random?: () => number;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly onTrace?: (event: DecisionTrace) => void;
}

/** Outcome of `probe`. */
export type ProbeResult =
  | { readonly ok: true; readonly models: readonly string[]; readonly elapsedMs: number }
  | { readonly ok: false; readonly error: DecisionError };

/** Milliseconds the caller waits before the next attempt. */
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 400;
const DEFAULT_MAX_DELAY_MS = 8_000;
const DEFAULT_MAX_RETRY_AFTER_MS = 30_000;

/** Parse `Retry-After`, which holds seconds or an HTTP date. */
export function parseRetryAfter(value: string | null, nowMs: number): number | undefined {
  if (value === null) return undefined;
  const text = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.round(Number(text) * 1_000);
  const date = Date.parse(text);
  return Number.isFinite(date) ? Math.max(0, date - nowMs) : undefined;
}

/** Describe a transport failure, keeping the cause Node attaches to `fetch` errors. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause: unknown = error.cause;
  return cause instanceof Error && cause.message !== error.message ? `${error.message}: ${cause.message}` : error.message;
}

/** Wait, rejecting with `ABORTED` when the caller cancels first. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DecisionError('ABORTED', 'decision cancelled during backoff'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

/** The error of a response that is not 2xx. */
async function httpError(response: Response, attempt: number, nowMs: number): Promise<DecisionError> {
  const text = await response.text().catch(() => '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON: fall through to the status text.
  }
  const envelope = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : parsed;
  const message = isRecord(envelope) && typeof envelope.message === 'string'
    ? envelope.message
    : (text.trim().slice(0, 300) || response.statusText || 'no detail');
  const serviceCode = isRecord(envelope) && typeof envelope.code === 'string' ? envelope.code : undefined;
  const question = isRecord(envelope) && typeof envelope.question === 'string' ? envelope.question : undefined;
  const shared = {
    status: response.status,
    attempt,
    requestId: response.headers.get('x-request-id') ?? undefined,
    serviceCode,
    question,
    retryAfterMs: parseRetryAfter(response.headers.get('retry-after'), nowMs),
  };
  const code: DecisionErrorCode = response.status === 429
    ? 'RATE_LIMITED'
    : response.status === 403 && serviceCode === 'model_not_allowed'
      ? 'MODEL_NOT_ALLOWED'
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
    ...shared,
    retryable: code === 'RATE_LIMITED' || code === 'UNAVAILABLE',
  });
}

/** Options with defaults applied. */
interface ResolvedOptions {
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly maxRetryAfterMs: number;
  readonly fetch: typeof globalThis.fetch;
  readonly random: () => number;
  readonly now: () => number;
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** A client bound to one endpoint and model. */
export class SystemOneClient {
  private readonly options: SystemOneClientOptions;
  private readonly limits: SystemOneLimits;
  private readonly resolved: ResolvedOptions;

  constructor(options: SystemOneClientOptions) {
    if (options.endpoint.trim() === '') throw new DecisionError('INVALID_REQUEST', 'endpoint must not be empty');
    this.options = options;
    this.limits = Object.freeze({ ...DEFAULT_LIMITS, ...options.limits });
    this.resolved = {
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxAttempts: Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS),
      baseDelayMs: options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS,
      maxDelayMs: options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS,
      maxRetryAfterMs: options.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS,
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
    return this.options.model ?? DEFAULT_MODEL;
  }

  /** The limits requests are checked against. */
  get requestLimits(): SystemOneLimits {
    return this.limits;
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
    // Jitter spreads concurrent callers over half the window, never below its midpoint.
    return Math.round(ceiling * (0.5 + 0.5 * random()));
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
      throw new DecisionError('BAD_RESPONSE', 'the response is not JSON', { attempt, status: response.status, cause: error });
    }
    if (!isRecord(parsed) || !isRecord(parsed.answers)) {
      throw new DecisionError('BAD_RESPONSE', 'the response has no answers object', { attempt, status: response.status });
    }
    const wire = parsed as unknown as SystemOneResponse;
    return {
      model: typeof wire.model === 'string' ? wire.model : this.model,
      answers: normalizeAnswers(request, wire),
      usage: isRecord(wire.usage) && isFiniteNumber(wire.usage.input_tokens)
        ? {
          input_tokens: wire.usage.input_tokens,
          ...(isFiniteNumber(wire.usage.output_tokens) ? { output_tokens: wire.usage.output_tokens } : {}),
          ...(isFiniteNumber(wire.usage.cache_read_tokens) && wire.usage.cache_read_tokens >= 0
            ? { cache_read_tokens: wire.usage.cache_read_tokens } : {}),
        }
        : null,
      elapsedMs: now() - startedAt,
      attempts: attempt,
      requestId: requestId ?? null,
      response: wire,
      exchange: { wire: 'systemone', request: wireRequest, response: parsed },
    };
  }

  /**
   * Ask every question of one request.
   * @param request - questions and the state they are about.
   * @param signal - cancels the wait; an aborted decision rejects with `ABORTED` and sends nothing further.
   * @returns the normalized answers.
   * @throws a `DecisionError` naming the first fault: locally (`INVALID_REQUEST`, `AUTH_MISSING`) or after the last attempt.
   */
  async decide(request: SystemOneRequest, signal?: AbortSignal): Promise<DecisionResult> {
    validateRequest(request, this.limits);
    const apiKey = await this.resolveApiKey();
    if (apiKey === undefined || apiKey === '') {
      throw new DecisionError('AUTH_MISSING', `no API key: set ${this.options.apiKeyEnv ?? 'the decision model API key'}`);
    }
    const { now, sleep, maxAttempts } = this.resolved;
    // The wire body is built from typed fields, so a stray request field cannot reach the service.
    const wireRequest = { model: request.model ?? this.model, state: request.state, questions: request.questions };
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
   * Check the endpoint and key without spending a decision: `GET /v1/models` lists the models the key may use.
   * @param signal - cancels the probe.
   * @returns the served models, or the error that stopped the probe.
   */
  async probe(signal?: AbortSignal): Promise<ProbeResult> {
    const apiKey = await this.resolveApiKey();
    if (apiKey === undefined || apiKey === '') {
      return { ok: false, error: new DecisionError('AUTH_MISSING', `no API key: set ${this.options.apiKeyEnv ?? 'the decision model API key'}`) };
    }
    if (!/\/systemone\/?$/.test(this.endpoint)) {
      return { ok: false, error: new DecisionError('NOT_FOUND', `cannot list models for endpoint ${this.endpoint}`) };
    }
    const startedAt = this.resolved.now();
    try {
      const response = await this.resolved.fetch(this.endpoint.replace(/\/systemone\/?$/, '/models'), {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}`, ...this.options.headers },
        signal: signal === undefined ? AbortSignal.timeout(this.resolved.timeoutMs) : AbortSignal.any([signal, AbortSignal.timeout(this.resolved.timeoutMs)]),
      });
      if (!response.ok) return { ok: false, error: await httpError(response, 1, this.resolved.now()) };
      const parsed: unknown = await response.json();
      const data: unknown = isRecord(parsed) ? parsed.data ?? parsed.models : parsed;
      const models = Array.isArray(data)
        ? data.flatMap(entry => {
          if (!isRecord(entry)) return [];
          const name = entry.id ?? entry.name;
          return typeof name === 'string' ? [name] : [];
        })
        : [];
      return { ok: true, models, elapsedMs: this.resolved.now() - startedAt };
    } catch (error: unknown) {
      return { ok: false, error: new DecisionError('NETWORK', `probe failed: ${describe(error)}`, { cause: error }) };
    }
  }
}
