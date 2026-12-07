/** Protocol layer of DeciLoop: the System One decision API, from wire types to a retrying client. */
export {
  DEFAULT_ENDPOINT, DEFAULT_MODEL, SystemOneClient, abortableSleep, parseRetryAfter,
  type DecisionResult, type DecisionTrace, type ProbeResult, type SystemOneClientOptions,
} from './client.ts';
export {
  DEFAULT_COMPLETION_ENDPOINT, DEFAULT_REMOTE_MODEL, DEFAULT_RESPONSES_ENDPOINT, CompletionDecisionClient, extractJson,
  type CompletionClientOptions, type RemoteWire,
} from './completion.ts';
export { HarnessDecisionClient, type HarnessClientOptions, type LlmStreamFace } from './harness.ts';
export { DECISION_SYSTEM_PROMPT, FOLLOW_DECISION_SYSTEM_PROMPT, decisionAnswers, decisionContext, repairAnswers } from './prompt.ts';
export { DecisionError, isDecisionError, isFiniteNumber, isRecord, readProbability, type DecisionErrorOptions, type DecisionErrorCode, type RecordValue } from './errors.ts';
export type {
  ConfidenceSource, DecisionClient, NormalizedAnswer, NormalizedChoice, NormalizedNoul, NormalizedScore, SystemOneState, WeightedOption,
} from './types.ts';
export { DEFAULT_LIMITS, type SystemOneLimits } from './limits.ts';
export { marginConfidence, normalizeAnswers } from './normalize.ts';
export { isEmptyState, serializedLength, validateRequest } from './validate.ts';
export type {
  ChoiceAnswer, ChoiceCriterion, ChoiceQuestion, NoulAnswer, NoulCriteria, NoulQuestion, ScoreAnswer, ScoreQuestion,
  SystemOneAnswer, SystemOneQuestion, SystemOneRequest, SystemOneResponse, SystemOneUsage,
} from './types.ts';
