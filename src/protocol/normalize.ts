/**
 * Shapes service answers for policy and display.
 *
 * The three answer types arrive with different fields: a `noul` may carry
 * only the probability of yes, a `score` keys its probabilities by level
 * index. Normalization gives every answer an ordered option list, a picked
 * option, and a confidence number that says where it came from.
 * @module deciloop/protocol/normalize
 */

import { badResponse, isFiniteNumber, isRecord, readProbability } from './errors.ts';
import type {
  ChoiceQuestion, NormalizedAnswer, NormalizedChoice, NormalizedNoul, NormalizedScore, ScoreQuestion,
  SystemOneRequest, SystemOneResponse, WeightedOption,
} from './types.ts';

/** Sum below which a distribution counts as empty rather than merely unnormalized. */
const MIN_MASS = 1e-9;

/** Read a distribution, keeping only the requested keys and filling absent ones with zero. */
function readDistribution(raw: unknown, keys: readonly string[], id: string): number[] {
  if (!isRecord(raw)) throw badResponse(`answer "${id}" has no probabilities object`, id);
  return keys.map(key => {
    const value = readProbability(raw[key]);
    if (value === undefined) {
      if (raw[key] === undefined) return 0;
      throw badResponse(`answer "${id}": probability of "${key}" is not a number between 0 and 1`, id);
    }
    return value;
  });
}

/** The mean of a non-empty list of numbers. */
function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * The margin of a picked option over the average of the others: `1` when nothing else has mass, `0` at an even split.
 * This is what the hosted service reports as `confidence` for a choice; it is used only when the service sends none.
 */
export function marginConfidence(options: readonly WeightedOption[], picked: string): number {
  const chosen = options.find(option => option.key === picked)?.probability ?? 0;
  const others = options.filter(option => option.key !== picked).map(option => option.probability);
  return others.length === 0 ? 1 : chosen - mean(others);
}

/** Normalize one `choice` answer. */
function normalizeChoice(id: string, question: ChoiceQuestion, raw: Record<string, unknown>): NormalizedChoice {
  if (raw.type !== 'choice') throw badResponse(`answer "${id}" has type ${JSON.stringify(raw.type)}; expected "choice"`, id);
  const keys = Object.keys(question.criteria);
  const values = readDistribution(raw.probabilities, keys, id);
  const mass = values.reduce((sum, value) => sum + value, 0);
  if (mass < MIN_MASS) throw badResponse(`answer "${id}" has an empty probability distribution`, id);
  // The service normalizes over the options; tolerate floating-point drift instead of failing a usable answer.
  const options = keys.map((key, index) => ({ key, probability: values[index]! / mass }));
  const choice = raw.choice;
  if (typeof choice !== 'string' || !keys.includes(choice)) {
    throw badResponse(`answer "${id}" picks ${JSON.stringify(choice)}, which is not one of its options`, id);
  }
  const service = readProbability(raw.confidence);
  return {
    type: 'choice',
    choice,
    confidence: service ?? marginConfidence(options, choice),
    confidenceSource: service === undefined ? 'derived' : 'service',
    options,
  };
}

/** Normalize one `noul` answer. */
function normalizeNoul(id: string, raw: Record<string, unknown>): NormalizedNoul {
  if (raw.type !== 'noul') throw badResponse(`answer "${id}" has type ${JSON.stringify(raw.type)}; expected "noul"`, id);
  const pYes = readProbability(raw.noul);
  if (pYes === undefined) throw badResponse(`answer "${id}" has no "noul" probability between 0 and 1`, id);
  const service = readProbability(raw.confidence);
  return {
    type: 'noul',
    answer: pYes >= 0.5 ? 'yes' : 'no',
    pYes,
    pNo: 1 - pYes,
    confidence: service ?? Math.abs(2 * pYes - 1),
    confidenceSource: service === undefined ? 'derived' : 'service',
  };
}

/** Normalize one `score` answer. */
function normalizeScore(id: string, question: ScoreQuestion, raw: Record<string, unknown>): NormalizedScore {
  if (raw.type !== 'score') throw badResponse(`answer "${id}" has type ${JSON.stringify(raw.type)}; expected "score"`, id);
  if (!isFiniteNumber(raw.score) || raw.score < 0) throw badResponse(`answer "${id}" has no non-negative "score"`, id);
  const keys = question.criteria.map((_, index) => String(index));
  const values = readDistribution(raw.probabilities, keys, id);
  const mass = values.reduce((sum, value) => sum + value, 0);
  if (mass < MIN_MASS) throw badResponse(`answer "${id}" has an empty probability distribution`, id);
  const legend: Record<string, unknown> | undefined = isRecord(raw.legend) ? raw.legend : undefined;
  const labels = legend === undefined
    ? [...question.criteria]
    : keys.map((_, index) => {
      const label = legend[String(index)];
      return typeof label === 'string' ? label : question.criteria[index]!;
    });
  const service = readProbability(raw.confidence);
  const levels = keys.map((key, index) => ({ key, probability: values[index]! / mass }));
  let peak = 0;
  for (let index = 1; index < levels.length; index++) {
    if (levels[index]!.probability > levels[peak]!.probability) peak = index;
  }
  return {
    type: 'score',
    score: raw.score,
    nearest: Math.min(keys.length - 1, Math.max(0, Math.round(raw.score))),
    levels,
    labels,
    confidence: service ?? marginConfidence(levels, keys[peak]!),
    confidenceSource: service === undefined ? 'derived' : 'service',
  };
}

/**
 * Shape every answer of a response to the request that produced it.
 * @param request - the request whose questions define the expected answers.
 * @param response - the parsed service response.
 * @returns one normalized answer per requested question, keyed by question name.
 * @throws a `DecisionError` with code `BAD_RESPONSE` when an answer is missing or does not fit its question.
 */
export function normalizeAnswers(
  request: SystemOneRequest,
  response: SystemOneResponse,
): Readonly<Record<string, NormalizedAnswer>> {
  const answers: Record<string, NormalizedAnswer> = Object.create(null);
  for (const [id, question] of Object.entries(request.questions)) {
    const raw: unknown = response.answers[id];
    if (!isRecord(raw)) throw badResponse(`the response has no answer for question "${id}"`, id);
    switch (question.type) {
      case 'choice': answers[id] = normalizeChoice(id, question, raw); break;
      case 'noul': answers[id] = normalizeNoul(id, raw); break;
      case 'score': answers[id] = normalizeScore(id, question, raw); break;
    }
  }
  return { ...answers };
}
