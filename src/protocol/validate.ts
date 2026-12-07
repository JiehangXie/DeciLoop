/**
 * Local validation of a decision request, before anything is sent.
 *
 * The service answers a malformed request with HTTP 400 or 422 and charges a
 * round trip for it; these checks report the same faults locally with a
 * `DecisionError` whose `serviceCode` names the rule.
 * @module deciloop/protocol/validate
 */

import { DecisionError, isRecord } from './errors.ts';
import { DEFAULT_LIMITS, type SystemOneLimits } from './limits.ts';
import type { SystemOneQuestion, SystemOneRequest, SystemOneState } from './types.ts';

const REQUEST_FIELDS = new Set(['model', 'state', 'questions']);
const QUESTION_FIELDS = new Set(['type', 'instructions', 'criteria']);
const QUESTION_TYPES = new Set(['choice', 'noul', 'score']);

/** A constructed `INVALID_REQUEST` error. */
export function invalid(serviceCode: string, message: string, question?: string): DecisionError {
  return new DecisionError('INVALID_REQUEST', message, { serviceCode, question });
}

/**
 * Length of a value after JSON serialization, which is how the service measures `state` and `questions`.
 * @param value - the value to measure.
 * @returns the serialized length in characters.
 * @throws a `DecisionError` when the value cannot be serialized.
 */
export function serializedLength(value: unknown): number {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch (error: unknown) {
    throw invalid('state_unserializable', `value cannot be serialized to JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (text === undefined) throw invalid('state_unserializable', 'value cannot be serialized to JSON');
  return text.length;
}

/**
 * Whether a serialized value is one the service treats as empty: an empty string, object, or array.
 * @param value - the value to inspect.
 */
export function isEmptyState(value: SystemOneState): boolean {
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return Object.keys(value).length === 0;
}

/** Validate the `criteria` of a `choice` question. */
function validateChoice(id: string, criteria: unknown, limits: SystemOneLimits): void {
  if (!isRecord(criteria)) throw invalid('question_malformed', `question "${id}": choice criteria must be an object mapping option names to descriptions`, id);
  const names = Object.keys(criteria);
  if (names.length < limits.minChoiceOptions) {
    throw invalid('question_malformed', `question "${id}": a choice needs at least ${limits.minChoiceOptions} options; got ${names.length}`, id);
  }
  if (names.length > limits.maxChoiceOptions) {
    throw invalid('question_malformed', `question "${id}": a choice has at most ${limits.maxChoiceOptions} options; got ${names.length}`, id);
  }
  for (const name of names) {
    if (name === '') throw invalid('question_malformed', `question "${id}": option names must not be empty`, id);
    const criterion = criteria[name];
    if (criterion === null || typeof criterion === 'string') continue;
    if (!isRecord(criterion)) throw invalid('question_malformed', `question "${id}": option "${name}" must be a description string, null, or an object`, id);
    const structured = criterion as { what?: unknown; not_for?: unknown; examples?: unknown };
    const malformed = (detail: string): DecisionError => invalid('question_malformed', `question "${id}": option "${name}" ${detail}`, id);
    if (structured.what !== undefined && typeof structured.what !== 'string') throw malformed('"what" must be a description string');
    if (structured.not_for !== undefined && typeof structured.not_for !== 'string') throw malformed('"not_for" must be a description string');
    if (structured.examples !== undefined && (!Array.isArray(structured.examples) || structured.examples.some(example => typeof example !== 'string'))) {
      throw malformed('"examples" must be an array of strings');
    }
  }
}

/** Validate the `criteria` of a `noul` question. */
function validateNoul(id: string, criteria: unknown): void {
  if (criteria === undefined) return;
  if (!isRecord(criteria)) throw invalid('question_malformed', `question "${id}": noul criteria must be an object with optional "true" and "false" descriptions`, id);
  for (const side of ['true', 'false'] as const) {
    const description = criteria[side];
    if (description !== undefined && typeof description !== 'string') {
      throw invalid('question_malformed', `question "${id}": noul criteria "${side}" must be a description string`, id);
    }
  }
}

/** Validate the `criteria` of a `score` question. */
function validateScore(id: string, criteria: unknown, limits: SystemOneLimits): void {
  if (!Array.isArray(criteria)) throw invalid('question_malformed', `question "${id}": score criteria must be an array of level names, lowest first`, id);
  if (criteria.length < limits.minScoreLevels || criteria.length > limits.maxScoreLevels) {
    throw invalid('question_malformed', `question "${id}": a score has ${limits.minScoreLevels} to ${limits.maxScoreLevels} levels; got ${criteria.length}`, id);
  }
  if (criteria.some(level => typeof level !== 'string' || level === '')) {
    throw invalid('question_malformed', `question "${id}": score levels must be non-empty strings`, id);
  }
}

/** Validate one question definition. */
function validateQuestion(id: string, question: SystemOneQuestion, limits: SystemOneLimits): void {
  if (!isRecord(question)) throw invalid('question_malformed', `question "${id}" must be an object`, id);
  for (const field of Object.keys(question)) {
    if (!QUESTION_FIELDS.has(field)) throw invalid('invalid_request', `questions.${id}: ${field} is not a member of a question`, id);
  }
  if (typeof question.type !== 'string' || !QUESTION_TYPES.has(question.type)) {
    throw invalid('type_unsupported', `question "${id}": type must be one of choice, noul, score; got ${JSON.stringify(question.type)}`, id);
  }
  if (typeof question.instructions !== 'string' || question.instructions.trim().length === 0) {
    throw invalid('question_malformed', `question "${id}": instructions must be a non-empty string`, id);
  }
  switch (question.type) {
    case 'choice': validateChoice(id, question.criteria, limits); break;
    case 'noul': validateNoul(id, question.criteria); break;
    case 'score': validateScore(id, question.criteria, limits); break;
  }
}

/**
 * Check a request against the service limits.
 * @param request - the request to check; not modified.
 * @param limits - limits of the target deployment.
 * @throws a `DecisionError` with code `INVALID_REQUEST` for the first fault found.
 */
export function validateRequest(request: SystemOneRequest, limits: SystemOneLimits = DEFAULT_LIMITS): void {
  if (!isRecord(request)) throw invalid('invalid_request', 'the request must be an object');
  for (const field of Object.keys(request)) {
    if (!REQUEST_FIELDS.has(field)) throw invalid('invalid_request', `${field} is not a member of the request`);
  }
  if (request.model !== undefined && (typeof request.model !== 'string' || request.model === '')) {
    throw invalid('invalid_request', 'model must be a non-empty string when given');
  }
  if (!isRecord(request.questions)) throw invalid('invalid_request', '"questions" must be an object mapping question names to definitions');
  const ids = Object.keys(request.questions);
  if (ids.length === 0) throw invalid('invalid_request', '"questions" must hold at least one question');
  if (ids.length > limits.maxQuestions) {
    throw invalid('invalid_request', `at most ${limits.maxQuestions} questions per request; got ${ids.length}`);
  }
  const questions = request.questions as Readonly<Record<string, SystemOneQuestion>>;
  for (const id of ids) {
    if (id === '') throw invalid('invalid_request', 'question names must not be empty strings');
    const question = questions[id];
    if (question === undefined) throw invalid('question_malformed', `question "${id}" is missing`, id);
    validateQuestion(id, question, limits);
  }
  if (request.state === undefined || isEmptyState(request.state)) {
    throw invalid('invalid_request', 'the state of the request is empty: send the text the questions are about');
  }
  const stateChars = serializedLength(request.state);
  if (stateChars > limits.maxStateChars) {
    throw invalid('state_too_long', `the state of the request has ${stateChars} characters; at most ${limits.maxStateChars}`);
  }
  const questionsChars = serializedLength(request.questions);
  if (questionsChars > limits.maxQuestionsChars) {
    throw invalid('invalid_request', `"questions" has ${questionsChars} characters; at most ${limits.maxQuestionsChars}`);
  }
}
