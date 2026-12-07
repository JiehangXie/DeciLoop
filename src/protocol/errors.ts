import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Why a decision failed. `retryable` decides whether the client tries again. */
export type DecisionErrorCode =
  /** The request is malformed; nothing was sent. */
  | 'INVALID_REQUEST'
  /** No API key is configured; nothing was sent. */
  | 'AUTH_MISSING'
  /** HTTP 400 or 422: the service rejected the request. */
  | 'BAD_REQUEST'
  /** HTTP 401 or 403: the key is not accepted. */
  | 'AUTH'
  /** HTTP 403 `model_not_allowed`: the endpoint does not serve the model. */
  | 'MODEL_NOT_ALLOWED'
  /** HTTP 404: the endpoint path is wrong. */
  | 'NOT_FOUND'
  /** HTTP 429: a rate limit or a service at capacity. */
  | 'RATE_LIMITED'
  /** HTTP 408, 425, or 5xx: the service is temporarily unavailable. */
  | 'UNAVAILABLE'
  /** An attempt exceeded `timeoutMs`. */
  | 'TIMEOUT'
  /** The caller cancelled the decision. */
  | 'ABORTED'
  /** The request could not be delivered. */
  | 'NETWORK'
  /** A successful response did not answer the request. */
  | 'BAD_RESPONSE';

/** Error constructor details. */
export interface DecisionErrorOptions {
  readonly status?: number;
  readonly retryable?: boolean;
  readonly requestId?: string;
  readonly serviceCode?: string;
  readonly question?: string;
  readonly attempt?: number;
  /** Delay the service asked for, in milliseconds. */
  readonly retryAfterMs?: number;
  readonly cause?: unknown;
}

/** The single error type of the protocol layer. */
export class DecisionError extends HarnessError {
  // The base class carries the code as a string; the protocol's closed union is
  // narrower, so the declaration restates it without a second assignment.
  declare readonly code: DecisionErrorCode;
  /** HTTP status of the failed attempt. */
  readonly status: number | undefined;
  readonly retryable: boolean;
  /** `x-request-id` of the failed attempt. */
  readonly requestId: string | undefined;
  /** Error code reported by the service, such as `state_too_long`. */
  readonly serviceCode: string | undefined;
  /** The question the service refused, when it named one. */
  readonly question: string | undefined;
  /** The attempt that failed, counting from 1. */
  readonly attempt: number | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(code: DecisionErrorCode, message: string, options: DecisionErrorOptions = {}) {
    // The Harness error base takes (message, code); `name` comes from the class.
    super(message, code, options.cause === undefined ? undefined : { cause: options.cause });
    this.status = options.status;
    this.retryable = options.retryable ?? false;
    this.requestId = options.requestId;
    this.serviceCode = options.serviceCode;
    this.question = options.question;
    this.attempt = options.attempt;
    // Mirror `LlmError.providerRetryAfterMs`: a delay the service asked for is
    // either a positive finite number or nothing, never a value callers could
    // wait on forever or backwards.
    const retryAfterMs = options.retryAfterMs;
    this.retryAfterMs = retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0
      ? retryAfterMs
      : undefined;
  }
}

/** Whether a value is a `DecisionError`. */
export function isDecisionError(value: unknown): value is DecisionError {
  return value instanceof DecisionError;
}

/** A JSON object. */
export type RecordValue = Record<string, unknown>;

/** Whether a value is a plain JSON object. */
export function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a value is a finite number. */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Read a finite probability, or `undefined`. Values within rounding distance of 0 or 1 are clamped. */
export function readProbability(value: unknown): number | undefined {
  if (!isFiniteNumber(value)) return undefined;
  if (value < -1e-9 || value > 1 + 1e-9) return undefined;
  return Math.min(1, Math.max(0, value));
}

/** A constructed `DecisionError` for a response that does not match its request. */
export function badResponse(message: string, question?: string): DecisionError {
  return new DecisionError('BAD_RESPONSE', message, { question });
}
