/**
 * Decision client for the `follow` interface: asks the main model's own route,
 * through the Harness LLM service, to answer the decision protocol.
 *
 * The main model is already configured in the Harness — its provider route,
 * endpoint, credential, protocol, retry policy, and stream handling all live
 * behind `ctx.llm`. A `follow` decision reuses that route instead of guessing
 * a compatible endpoint and a separate key, so a DeepSeek model, a
 * user-added gateway, or any other registered route can decide.
 * @module deciloop/protocol/harness
 */

import type { GenerateOptions, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm';
import { abortableSleep, type DecisionResult, type DecisionTrace } from './client.ts';
import { DecisionError, type DecisionErrorCode } from './errors.ts';
import { normalizeAnswers } from './normalize.ts';
import { DECISION_SYSTEM_PROMPT, FOLLOW_DECISION_SYSTEM_PROMPT, decisionAnswers, decisionContext, expandFollowAnswers, extractJson, followAnswers, repairAnswers } from './prompt.ts';
import type { DecisionClient, SystemOneRequest, SystemOneResponse, SystemOneUsage } from './types.ts';
import { validateRequest } from './validate.ts';

/** The reasoning facts this client reads from a route before asking it. */
export interface LlmRouteReasoningFace {
  readonly efforts: readonly { readonly id: string }[];
}

/** The route metadata this client reads; the Harness LLM service supplies it. */
export interface LlmRouteInfoFace {
  readonly reasoning?: LlmRouteReasoningFace;
}

/** The part of the Harness LLM service this client consumes. */
export interface LlmStreamFace {
  stream(options: GenerateOptions): AsyncIterable<StreamChunk>;
  /** Optional: advertises the reasoning levels this exact route accepts. */
  resolveModelInfo?(provider: string, model: string, signal?: AbortSignal): Promise<LlmRouteInfoFace>;
}

/** Constructor options; the transport hooks exist so tests substitute them. */
export interface HarnessClientOptions {
  /** The Harness LLM service that owns the main model's route and credential. */
  readonly llm: LlmStreamFace;
  /** Provider route of the selected main model. */
  readonly provider: string;
  /** Model id of the selected main model. */
  readonly model: string;
  /** Deadline of one decision stream. */
  readonly timeoutMs?: number;
  /** Decision calls sent at most, including the first; only shape faults are retried here. */
  readonly maxAttempts?: number;
  /** Output cap for one decision answer; omitted leaves the route's default. */
  readonly maxTokens?: number;
  /** A reasoning effort advertised by the selected Harness route. */
  readonly reasoningEffort?: GenerateOptions['reasoningEffort'];
  /** Use the compact routing answer and a bounded generation allowance. */
  readonly compact?: boolean;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly onTrace?: (event: DecisionTrace) => void;
}

/** Options with defaults applied. */
interface ResolvedOptions {
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly maxTokens: number | undefined;
  readonly now: () => number;
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 400;
const DEFAULT_MAX_DELAY_MS = 8_000;

/** Map a Harness LLM failure code onto the decision protocol's vocabulary. */
function decisionCode(failure: { readonly code: string; readonly status?: number }): DecisionErrorCode {
  if (failure.status !== undefined) {
    if (failure.status === 401 || failure.status === 403) return 'AUTH';
    if (failure.status === 404) return 'NOT_FOUND';
    if (failure.status === 408 || failure.status === 425 || failure.status >= 500) return 'UNAVAILABLE';
    if (failure.status === 429) return 'RATE_LIMITED';
    if (failure.status >= 400 && failure.status < 500) return 'BAD_REQUEST';
  }
  switch (failure.code) {
    case 'ABORTED': return 'ABORTED';
    case 'AUTH':
    case 'INVALID_CREDENTIAL':
    case 'MISSING_CREDENTIAL':
    case 'NO_CREDENTIAL_STORE': return 'AUTH';
    case 'RATE_LIMIT': return 'RATE_LIMITED';
    case 'QUOTA':
    case 'ACCOUNT_QUOTA': return 'RATE_LIMITED';
    case 'TIMEOUT': return 'TIMEOUT';
    case 'TRANSPORT':
    case 'STREAM_CLOSED': return 'NETWORK';
    case 'NO_ADAPTER':
    case 'UNKNOWN_MODEL':
    case 'MODEL_UNSUPPORTED': return 'MODEL_NOT_ALLOWED';
    case 'CONTEXT_WINDOW_EXCEEDED':
    case 'INVALID_REQUEST':
    case 'UNSUPPORTED_OPTION':
    case 'UNSUPPORTED_REASONING_EFFORT': return 'BAD_REQUEST';
    default: return 'BAD_RESPONSE';
  }
}

/** The decision-protocol error behind one Harness failure. */
function failureError(failure: { readonly message: string; readonly code: string; readonly status?: number; readonly requestId?: string; readonly providerRetryAfterMs?: number }, attempt: number): DecisionError {
  return new DecisionError(decisionCode(failure), failure.message, {
    status: failure.status,
    requestId: failure.requestId,
    retryAfterMs: failure.providerRetryAfterMs,
    serviceCode: failure.code,
    attempt,
    // The route's own retry policy already handled transient transport faults.
    retryable: false,
  });
}

/** Convert the Harness token accounting to the decision protocol's usage block. */
function usageOf(usage: TokenUsage | undefined): SystemOneUsage | null {
  if (usage === undefined) return null;
  const cached = usage.cacheReadTokens;
  return {
    input_tokens: usage.inputTokens + (cached ?? 0),
    output_tokens: usage.outputTokens,
    ...(cached === undefined ? {} : { cache_read_tokens: cached }),
  };
}

/**
 * A decision client that asks the selected main model's route through the
 * Harness LLM service. The route owns everything about how the call is made;
 * this client only supplies the decision contract and reads the answer text.
 */
export class HarnessDecisionClient implements DecisionClient {
  private readonly options: HarnessClientOptions;
  private readonly resolved: ResolvedOptions;
  /**
   * Whether this route already spent a compact budget without answering.
   * A model that thinks before its JSON needs room the question allowance
   * cannot predict, so the next calls leave the cap to the route.
   */
  private budgetRelaxed = false;
  /** Cached route metadata; a probe failure behaves like a route without reasoning. */
  private routeInfo: Promise<LlmRouteInfoFace | undefined> | undefined;

  constructor(options: HarnessClientOptions) {
    this.options = options;
    this.resolved = {
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxAttempts: Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS),
      maxTokens: options.maxTokens,
      now: options.now ?? Date.now,
      sleep: options.sleep ?? abortableSleep,
    };
  }

  /** The route this client asks; the endpoint is owned by the Harness, not this client. */
  get endpoint(): string {
    return `llm:${this.options.provider}`;
  }

  /** The selected model, shown as one route-qualified id in decision records. */
  get model(): string {
    return `${this.options.provider}/${this.options.model}`;
  }

  private trace(event: DecisionTrace): void {
    this.options.onTrace?.(event);
  }

  /**
   * The configured reasoning effort, only when this exact route advertises it.
   *
   * A route with no reasoning metadata cannot validate an effort at all: the
   * Harness LLM service rejects the whole call instead of ignoring it. The
   * default request therefore omits thinking control for such a route, while a
   * route that names levels (including `off`) receives the explicit choice.
   * @returns the effort to send, or undefined to leave the route's default.
   */
  private async reasoningEffort(): Promise<GenerateOptions['reasoningEffort'] | undefined> {
    const configured = this.options.reasoningEffort;
    if (configured === undefined) return undefined;
    const probe = this.options.llm.resolveModelInfo;
    // An older service without the probe keeps the caller's explicit choice.
    if (probe === undefined) return configured;
    this.routeInfo ??= probe.call(this.options.llm, this.options.provider, this.options.model).catch(() => undefined);
    const info = await this.routeInfo;
    if (info?.reasoning === undefined) return undefined;
    return info.reasoning.efforts.some(effort => effort.id === configured) ? configured : undefined;
  }

  /** Throw `ABORTED` when the caller has cancelled. */
  private assertLive(signal: AbortSignal | undefined): void {
    if (signal?.aborted) throw new DecisionError('ABORTED', 'decision cancelled', { cause: signal.reason });
  }

  /** Delay before the next shape-retry. */
  private backoff(attempt: number): number {
    return Math.round(Math.min(DEFAULT_MAX_DELAY_MS, DEFAULT_BASE_DELAY_MS * 2 ** (attempt - 1)) * (0.5 + 0.5 * Math.random()));
  }

  /**
   * Stream one answer through the main model route.
   * @param request - questions and the state they are about.
   * @param attempt - the attempt number, for error facts.
   * @param signal - caller cancellation.
   * @param correction - instruction describing the previous attempt's shape fault.
   * @returns the assistant text and reported usage.
   */
  private async streamOnce(request: SystemOneRequest, context: string, attempt: number, signal: AbortSignal | undefined, correction?: string): Promise<{ text: string; usage: TokenUsage | undefined; requestId: string | undefined; wireRequest: object; outputLimit: boolean }> {
    const { timeoutMs } = this.resolved;
    if (this.options.provider === '' || this.options.model === '') {
      throw new DecisionError('INVALID_REQUEST', 'follow needs a selected main model route', { attempt });
    }
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    const cancelled = (error: unknown): DecisionError => {
      if (signal?.aborted === true) return new DecisionError('ABORTED', 'decision cancelled', { attempt, cause: error });
      if (timeout.aborted) return new DecisionError('TIMEOUT', `no answer within ${timeoutMs} ms`, { attempt, retryable: true, cause: error });
      return new DecisionError('NETWORK', `decision stream failed: ${error instanceof Error ? error.message : String(error)}`, { attempt, retryable: true, cause: error });
    };
    const compact = this.options.compact === true;
    // `maxTokens` is a ceiling, not a spend, but it counts route-managed
    // reasoning too. A reasoning model can burn a compact answer allowance
    // before its JSON starts; once that happens the route's own default is
    // the only cap left, so the answer is not starved on every attempt.
    const maxTokens = this.resolved.maxTokens ?? (compact && !this.budgetRelaxed ? compactOutputLimit(request) : undefined);
    // Decisions ask for thinking off by default; the route accepts that only
    // when it declares a reasoning level for it.
    const reasoningEffort = await this.reasoningEffort();
    const wireRequest: GenerateOptions = {
      provider: this.options.provider,
      model: this.options.model,
      // The contract is instruction, not evidence: a correction belongs here
      // rather than inside the context the system prompt calls data.
      system: (compact ? FOLLOW_DECISION_SYSTEM_PROMPT : DECISION_SYSTEM_PROMPT)
        + (correction === undefined ? '' : `\nCorrection: ${correction}`),
      messages: [{ role: 'user', content: [{ type: 'text', text: context }] }],
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
    };
    let text = '';
    let usage: TokenUsage | undefined;
    let requestId: string | undefined;
    let outputLimit = false;
    try {
      const stream = this.options.llm.stream({
        ...wireRequest,
        signal: combined,
      });
      for await (const chunk of stream) {
        switch (chunk.type) {
          case 'text-delta':
            text += chunk.text;
            break;
          case 'usage':
            usage = chunk.usage;
            break;
          case 'finish':
            if (chunk.reason.kind === 'aborted') throw cancelled(chunk.reason.failure);
            if (chunk.reason.kind === 'error') throw failureError(chunk.reason.failure, attempt);
            outputLimit = chunk.reason.kind === 'max-tokens';
            break;
          default:
            break;
        }
      }
    } catch (error: unknown) {
      if (error instanceof DecisionError) throw error;
      throw cancelled(error);
    }
    if (signal?.aborted === true) throw new DecisionError('ABORTED', 'decision cancelled', { attempt });
    if (timeout.aborted) throw new DecisionError('TIMEOUT', `no answer within ${timeoutMs} ms`, { attempt, retryable: true });
    return { text, usage, requestId, wireRequest, outputLimit };
  }

  /**
   * Ask every question of one request through the main model.
   * @param request - questions and the state they are about.
   * @param signal - cancels the wait; an aborted decision rejects with `ABORTED` and sends nothing further.
   * @returns the normalized answers.
   * @throws a `DecisionError` naming the first fault: locally (`INVALID_REQUEST`) or after the last attempt.
   */
  async decide(request: SystemOneRequest, signal?: AbortSignal): Promise<DecisionResult> {
    validateRequest(request);
    const { now, sleep, maxAttempts } = this.resolved;
    const startedAt = now();
    const compact = this.options.compact === true;
    const context = decisionContext(request, compact);
    // A shape fault resends the same state with one sentence about the last
    // refusal, so an omitted row is not repeated three times unchanged.
    let correction: string | undefined;
    for (let attempt = 1; ; attempt++) {
      this.assertLive(signal);
      this.trace({ kind: 'request', attempt, questions: Object.keys(request.questions).length,
        stateChars: context.length + (correction?.length ?? 0), startedAt });
      let failure: DecisionError;
      let exhausted = false;
      try {
        const { text, usage, requestId, wireRequest, outputLimit } = await this.streamOnce(request, context, attempt, signal, correction);
        // A reasoning model can exhaust a compact cap before its JSON begins;
        // the first such attempt is retried without that cap.
        exhausted = compact && outputLimit;
        if (text.trim() === '') {
          // The compact cap may be smaller than the model's own reasoning needs.
          // Relax it once; the retry then lets the route bound generation.
          const relaxable = exhausted && this.resolved.maxTokens === undefined && !this.budgetRelaxed;
          if (relaxable) this.budgetRelaxed = true;
          throw new DecisionError('BAD_RESPONSE', exhausted ? 'the decision reached its output budget before answering' : 'the model returned no answer text',
            { attempt, retryable: !exhausted || relaxable });
        }
        let wire: SystemOneResponse;
        let answers: ReturnType<typeof normalizeAnswers>;
        try {
          const parsed = extractJson(text);
          const raw = compact ? followAnswers(request, parsed) : decisionAnswers(parsed, request);
          // Only the final attempt fills rows the model left out; earlier ones
          // retry with a correction that names the missing row.
          if (compact) expandFollowAnswers(request, raw, attempt >= maxAttempts);
          repairAnswers(request, raw);
          const systemUsage = usageOf(usage);
          wire = {
            answers: raw as SystemOneResponse['answers'],
            model: this.model,
            ...(systemUsage === null ? {} : { usage: systemUsage }),
          };
          answers = normalizeAnswers(request, wire);
        } catch (error: unknown) {
          if (error instanceof DecisionError && error.code === 'BAD_RESPONSE') {
            // A truncated answer from the same cap is the same starvation: relax once.
            const relaxable = exhausted && this.resolved.maxTokens === undefined && !this.budgetRelaxed;
            if (relaxable) this.budgetRelaxed = true;
            throw new DecisionError('BAD_RESPONSE', exhausted ? `the decision reached its output budget: ${error.message}` : error.message,
              { attempt, retryable: !exhausted || relaxable, question: error.question });
          }
          throw error;
        }
        this.trace({ kind: 'success', attempts: attempt, elapsedMs: now() - startedAt });
        return {
          model: this.model,
          answers,
          usage: usageOf(usage),
          elapsedMs: now() - startedAt,
          attempts: attempt,
          requestId: requestId ?? null,
          response: wire,
          exchange: { wire: 'harness', request: wireRequest, response: { text, ...wire } },
        };
      } catch (error: unknown) {
        failure = error instanceof DecisionError ? error : new DecisionError('NETWORK', error instanceof Error ? error.message : String(error), { attempt, retryable: true, cause: error });
      }
      const elapsedMs = now() - startedAt;
      if (!failure.retryable || attempt >= maxAttempts) {
        this.trace({ kind: 'error', attempts: attempt, elapsedMs, error: failure });
        throw failure;
      }
      // A model that left a required row out repeats the omission on an
      // identical retry; naming the row and restating the row contract gives
      // the next attempt something the previous one lacked.
      if (failure.code === 'BAD_RESPONSE' && !exhausted) {
        correction = failure.question === undefined
          ? `The previous answer was rejected: ${failure.message}. Return only the required JSON object.`
          : `The previous answer did not answer question ${JSON.stringify(failure.question)}. `
            + (compact ? 'Answer every row; include every c and s row.' : 'Answer every requested question.');
      }
      const delayMs = this.backoff(attempt);
      this.trace({ kind: 'retry', attempt, delayMs, error: failure });
      await sleep(delayMs, signal);
    }
  }
}

/** Allow for the answer and for route-managed reasoning before the answer. */
function compactOutputLimit(request: SystemOneRequest): number {
  return Object.values(request.questions).reduce((cap, question) =>
    cap + 12 + (question.type === 'noul' ? 0 : 6 * Object.keys(question.criteria).length), 1280);
}
