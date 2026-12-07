/** Request limits of the System One service. */
export interface SystemOneLimits {
  readonly maxQuestions: number;
  readonly minChoiceOptions: number;
  readonly maxChoiceOptions: number;
  readonly minScoreLevels: number;
  readonly maxScoreLevels: number;
  /** Maximum length of the serialized `state`, in characters. */
  readonly maxStateChars: number;
  /** Maximum length of the serialized `questions`, in characters. */
  readonly maxQuestionsChars: number;
}

/**
 * Request limits of the System One protocol, each one probed at its boundary.
 * Hosted variants may differ, so pass `limits` when pointing the client at a
 * service with tighter bounds.
 */
export const DEFAULT_LIMITS: SystemOneLimits = {
  maxQuestions: 64,
  minChoiceOptions: 2,
  maxChoiceOptions: 255,
  minScoreLevels: 2,
  maxScoreLevels: 10,
  maxStateChars: 128_000,
  maxQuestionsChars: 128_000,
};
