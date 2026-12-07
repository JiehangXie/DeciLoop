/**
 * Wire types of the System One decision API (`POST /v1/systemone`).
 *
 * One request scores a `state` against named, typed `questions` and returns a
 * probability for every allowed answer; the model generates no text. Field
 * names follow the service exactly, because it rejects unknown top-level and
 * question fields.
 * @module deciloop/protocol/types
 */

/** One option of a `choice` question: a description, `null` when the name explains itself, or a structured description. */
export type ChoiceCriterion = string | null | { what?: string; not_for?: string; examples?: string[] };

/** Picks one named option and returns a probability for every option. */
export interface ChoiceQuestion {
  readonly type: 'choice';
  readonly instructions: string;
  readonly criteria: Readonly<Record<string, ChoiceCriterion>>;
}

/** Optional descriptions of what counts as yes and as no. */
export interface NoulCriteria {
  readonly true?: string;
  readonly false?: string;
}

/** A yes/no question; the answer is the probability of yes. */
export interface NoulQuestion {
  readonly type: 'noul';
  readonly instructions: string;
  readonly criteria?: NoulCriteria;
}

/** Rates the state on ordered levels, lowest first. */
export interface ScoreQuestion {
  readonly type: 'score';
  readonly instructions: string;
  readonly criteria: readonly string[];
}

/** Every question type System One defines. */
export type SystemOneQuestion = ChoiceQuestion | NoulQuestion | ScoreQuestion;

/** What the questions are about: plain text, or JSON sent as its JSON text. */
export type SystemOneState = string | readonly unknown[] | { readonly [key: string]: unknown };

/** A decision request. `model` falls back to the client's configured model. */
export interface SystemOneRequest {
  readonly model?: string;
  readonly state: SystemOneState;
  readonly questions: Readonly<Record<string, SystemOneQuestion>>;
}

/** Answer to a `choice` question. */
export interface ChoiceAnswer {
  readonly type: 'choice';
  readonly choice: string;
  readonly probabilities: Record<string, number>;
  readonly confidence?: number;
}

/** Answer to a `noul` question. Some deployments omit `probabilities` and `confidence`. */
export interface NoulAnswer {
  readonly type: 'noul';
  readonly noul: number;
  readonly probabilities?: Record<string, number>;
  readonly confidence?: number;
}

/** Answer to a `score` question. `score` is a probability-weighted level index starting at 0. */
export interface ScoreAnswer {
  readonly type: 'score';
  readonly score: number;
  readonly probabilities?: Record<string, number>;
  readonly legend?: Record<string, string>;
  readonly confidence?: number;
}

/** Every answer type. */
export type SystemOneAnswer = ChoiceAnswer | NoulAnswer | ScoreAnswer;

/** Token accounting; only input tokens are billed. */
export interface SystemOneUsage {
  readonly input_tokens: number;
  readonly output_tokens?: number;
  readonly cache_read_tokens?: number;
}

/** A decision response. */
export interface SystemOneResponse {
  readonly answers: Record<string, SystemOneAnswer>;
  readonly model?: string;
  readonly usage?: SystemOneUsage;
  readonly id?: string;
  readonly object?: string;
  readonly created?: number;
}

/** One option with its probability. */
export interface WeightedOption {
  readonly key: string;
  readonly probability: number;
}

/** The client surface the decision runtime consumes, whichever protocol answers. */
export interface DecisionClient {
  /** Endpoint this client sends to. */
  readonly endpoint: string;
  /** Model used when a request names none. */
  readonly model: string;
  /**
   * Ask every question of one request.
   * @param request - questions and the state they are about.
   * @param signal - cancels the wait.
   * @returns the normalized answers.
   */
  decide(request: SystemOneRequest, signal?: AbortSignal): Promise<import('./client.ts').DecisionResult>;
}

/** Where a confidence number came from. */
export type ConfidenceSource = 'service' | 'derived';

/** A `choice` answer shaped for policy and display. `options` keeps criteria order. */
export interface NormalizedChoice {
  readonly type: 'choice';
  readonly choice: string;
  readonly confidence: number;
  readonly confidenceSource: ConfidenceSource;
  readonly options: readonly WeightedOption[];
}

/** A `noul` answer shaped for policy and display. */
export interface NormalizedNoul {
  readonly type: 'noul';
  readonly answer: 'yes' | 'no';
  readonly pYes: number;
  readonly pNo: number;
  readonly confidence: number;
  readonly confidenceSource: ConfidenceSource;
}

/** A `score` answer shaped for policy and display. `levels` is ordered lowest first. */
export interface NormalizedScore {
  readonly type: 'score';
  readonly score: number;
  /** The level index nearest to `score`, clamped to the levels. */
  readonly nearest: number;
  readonly levels: readonly WeightedOption[];
  readonly labels: readonly string[];
  readonly confidence: number;
  readonly confidenceSource: ConfidenceSource;
}

/** Any answer shaped for policy and display. */
export type NormalizedAnswer = NormalizedChoice | NormalizedNoul | NormalizedScore;
