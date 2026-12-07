/**
 * The concrete decision interfaces and the fallbacks each carries. The Host
 * uses them to build clients, and the configuration card uses them to show
 * the endpoint and model a blank field will actually use.
 * @module deciloop/shared/interfaces
 */

/** Endpoint the System One interface ships with; a local service by default. */
export const DEFAULT_ENDPOINT = 'http://127.0.0.1:30000/v1/systemone'

/** Model the System One interface ships with. */
export const DEFAULT_MODEL = 'local-model'

/**
 * Compatible endpoints a local service may serve both wires on, and the
 * placeholder model id such a service accepts when none is named.
 */
export const DEFAULT_COMPLETION_ENDPOINT = 'http://127.0.0.1:30000/v1/chat/completions'
export const DEFAULT_RESPONSES_ENDPOINT = 'http://127.0.0.1:30000/v1/responses'
export const DEFAULT_REMOTE_MODEL = 'local-model'

/** The concrete interfaces a decision request may speak; `follow` resolves to one of them. */
export type DecisionKind = 'systemone' | 'chat_completions' | 'responses'

/** Whether a string names a concrete interface. */
export function isDecisionKind(value: string): value is DecisionKind {
  return value === 'systemone' || value === 'chat_completions' || value === 'responses'
}

/** The endpoint and model each interface falls back to when a field is blank. */
export const INTERFACE_DEFAULTS = {
  systemone: { endpoint: DEFAULT_ENDPOINT, model: DEFAULT_MODEL },
  chat_completions: { endpoint: DEFAULT_COMPLETION_ENDPOINT, model: DEFAULT_REMOTE_MODEL },
  responses: { endpoint: DEFAULT_RESPONSES_ENDPOINT, model: DEFAULT_REMOTE_MODEL },
} as const satisfies Readonly<Record<DecisionKind, { readonly endpoint: string; readonly model: string }>>

/**
 * Whether a provider route is one of DeepSeek's own (`deepseek-official`,
 * `deepseek-account`, and the catalog's `deepseek`). The harness serves
 * DeepSeek's models over a compatible completions API, and the catalog
 * classifies them accordingly.
 */
export function isDeepSeekRoute(provider: string): boolean {
  return provider === 'deepseek' || provider.startsWith('deepseek-')
}