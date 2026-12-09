/**
 * Decision records: their schema, how each answer becomes a question record,
 * and the fold that turns the notes in a session log into one view.
 * @module deciloop/host/record
 */

import { z } from 'zod'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  DECISION_RECORD_TYPE, DECISION_SOURCE_KIND, MAX_OPTIONS, MAX_RECORDS,
  type DecisionDomain, type DecisionRecord, type DecisionStats, type DeciloopView, type EffectRecord,
  type OptionRecord, type QuestionRecord,
} from '../shared/contract.ts'
import type { NormalizedAnswer, SystemOneQuestion } from '../protocol/index.ts'
import { isRecord } from '../protocol/index.ts'

const optionSchema = z.looseObject({
  key: z.string(),
  label: z.string().optional(),
  probability: z.number(),
})

const questionSchema = z.looseObject({
  id: z.string(),
  domain: z.enum(['mcp', 'skills', 'risk', 'progress']),
  type: z.enum(['choice', 'noul', 'score']),
  instructions: z.string(),
  picked: z.string().nullable(),
  confidence: z.number(),
  confidenceSource: z.enum(['service', 'derived']),
  score: z.number().nullable(),
  options: z.array(optionSchema),
  tail: z.number(),
})

const effectSchema = z.looseObject({
  kind: z.enum(['tools-kept', 'tools-revealed', 'tools-recommended', 'skill-preloaded', 'mcp-activated', 'mcp-steered', 'unchanged', 'failed']),
  text: z.string(),
  names: z.array(z.string()),
})

const recordSchema = z.looseObject({
  v: z.literal(1),
  id: z.string(),
  kind: z.enum(['intent', 'focus']),
  trigger: z.enum(['request']).optional(),
  request: z.string().optional(),
  turn: z.number(),
  step: z.number(),
  seq: z.number(),
  time: z.number(),
  elapsedMs: z.number(),
  attempts: z.number(),
  inputTokens: z.number().nullable(),
  cacheReadTokens: z.number().optional(),
  toolRouting: z.enum(['filter', 'additions', 'advice', 'router']).optional(),
  model: z.string(),
  stateChars: z.number(),
  relevance: z.array(z.looseObject({ name: z.string(), pYes: z.number(), kind: z.enum(['tool', 'server']).optional() })),
  relevanceOf: z.enum(['all', 'hidden']),
  threshold: z.number().nullable(),
  questions: z.array(questionSchema),
  effects: z.array(effectSchema),
  toolSet: z.looseObject({
    total: z.number(),
    kept: z.array(z.string()),
    hidden: z.array(z.string()),
    pinned: z.array(z.string()),
  }).nullable(),
  exchange: z.looseObject({
    wire: z.enum(['systemone', 'chat', 'responses', 'harness']),
    request: z.unknown(),
    response: z.unknown().nullable(),
  }).optional(),
  error: z.looseObject({ code: z.string(), message: z.string() }).nullable(),
})

/** Schema of the projection state, which is also the value the browser receives. */
export const viewSchema: z.ZodType<DeciloopView> = z.looseObject({
  decisions: z.array(recordSchema),
  active: recordSchema.nullable(),
  stats: z.looseObject({
    decisions: z.number(),
    failures: z.number(),
    inputTokens: z.number(),
    elapsedMs: z.number(),
    hiddenShare: z.number(),
    skillsPreloaded: z.number(),
    mcpActivated: z.number(),
    toolsRevealed: z.number(),
  }),
})

/** A record before the session gives it a position. */
export type UnplacedRecord = Omit<DecisionRecord, 'seq' | 'time'>;

declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    [DECISION_RECORD_TYPE]: UnplacedRecord
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    [DECISION_SOURCE_KIND]: {
      readonly kind: typeof DECISION_SOURCE_KIND
      readonly form: 'notice'
      readonly summary: string
      readonly decision: UnplacedRecord
    }
  }
}

const NO_STATS: DecisionStats = Object.freeze({
  decisions: 0, failures: 0, inputTokens: 0, elapsedMs: 0, hiddenShare: 0, skillsPreloaded: 0, mcpActivated: 0, toolsRevealed: 0,
}) as DecisionStats

/** The view of a session that has recorded no decision. */
export const EMPTY_VIEW: DeciloopView = Object.freeze({
  decisions: Object.freeze([]),
  active: null,
  stats: NO_STATS,
}) as DeciloopView

/** The leading options by probability, and the mass of the rest. */
export function compactOptions(options: readonly OptionRecord[], max = MAX_OPTIONS): { options: readonly OptionRecord[]; tail: number } {
  const ranked = [...options].sort((left, right) => right.probability - left.probability)
  const head = ranked.slice(0, max)
  let tail = 0
  for (const option of ranked.slice(max)) tail += option.probability
  return { options: head.map(option => Object.freeze({ ...option })), tail }
}

/** Longest question text a record keeps; the rest would only repeat tool descriptions. */
const MAX_INSTRUCTIONS_CHARS = 240

/** The start of a question, marked where it was cut. */
const brief = (text: string): string => text.length <= MAX_INSTRUCTIONS_CHARS ? text : text.slice(0, MAX_INSTRUCTIONS_CHARS - 1) + '…'

/**
 * Shape one answer for the record.
 * @param id - question name.
 * @param domain - what the question is about.
 * @param question - the question as sent.
 * @param answer - its normalized answer, or undefined for a question the decision did not reach.
 * @param labels - display names for option keys, such as the levels of a score.
 * @returns the record, frozen.
 */
export function questionRecord(
  id: string,
  domain: DecisionDomain,
  question: SystemOneQuestion,
  answer: NormalizedAnswer | undefined,
  labels: Readonly<Record<string, string>> = {},
): QuestionRecord {
  const instructions = brief(question.instructions)
  if (answer === undefined) {
    return Object.freeze({
      id, domain, type: question.type, instructions, picked: null,
      confidence: 0, confidenceSource: 'derived', score: null, options: Object.freeze([]), tail: 0,
    })
  }
  const named = (key: string): OptionRecord => {
    const label = labels[key]
    return { key, ...(label === undefined || label === key ? {} : { label }), probability: 0 }
  }
  if (answer.type === 'choice') {
    const options = answer.options.map(option => ({ ...named(option.key), probability: option.probability }))
    return Object.freeze({
      id, domain, type: 'choice', instructions, picked: answer.choice,
      confidence: answer.confidence, confidenceSource: answer.confidenceSource, score: null, ...compactOptions(options),
    })
  }
  if (answer.type === 'noul') {
    return Object.freeze({
      id, domain, type: 'noul', instructions, picked: answer.answer,
      confidence: answer.confidence, confidenceSource: answer.confidenceSource, score: null,
      options: [Object.freeze({ key: 'yes', probability: answer.pYes }), Object.freeze({ key: 'no', probability: answer.pNo })],
      tail: 0,
    })
  }
  const levels = answer.levels.map((level, index) => ({
    key: level.key,
    label: answer.labels[index] ?? level.key,
    probability: level.probability,
  }))
  return Object.freeze({
    id, domain, type: 'score', instructions,
    picked: answer.labels[answer.nearest] ?? answer.labels[0] ?? String(answer.nearest),
    confidence: answer.confidence, confidenceSource: answer.confidenceSource, score: answer.score, ...compactOptions(levels),
  })
}

/** Totals over the records of one view. */
function statsOf(decisions: readonly DecisionRecord[]): DecisionStats {
  let inputTokens = 0
  let elapsedMs = 0
  let failures = 0
  let hiddenShare = 0
  let narrowed = 0
  let skillsPreloaded = 0
  let mcpActivated = 0
  let toolsRevealed = 0
  for (const record of decisions) {
    inputTokens += record.inputTokens ?? 0
    elapsedMs += record.elapsedMs
    if (record.error !== null) failures += 1
    else {
      if (record.toolSet !== null) {
        // Fixed/protected tools are never hidden and are not part of the
        // decision, so they must not dilute the saved share.
        const decidable = record.toolSet.total - record.toolSet.pinned.length
        if (decidable > 0) {
          hiddenShare += record.toolSet.hidden.length / decidable
          narrowed += 1
        }
      }
      for (const effect of record.effects) {
        if (effect.kind === 'skill-preloaded') skillsPreloaded += 1
        else if (effect.kind === 'mcp-activated') mcpActivated += 1
        else if (effect.kind === 'tools-revealed') toolsRevealed += effect.names.length
      }
    }
  }
  return {
    decisions: decisions.length, failures, inputTokens, elapsedMs, hiddenShare: narrowed === 0 ? 0 : hiddenShare / narrowed,
    skillsPreloaded, mcpActivated, toolsRevealed,
  }
}

/**
 * Add one record to a view. The latest record of the running turn is the active one.
 * @param view - the view so far.
 * @param record - the record to add.
 * @returns the next view, holding at most `MAX_RECORDS` records.
 */
export function withRecord(view: DeciloopView, record: DecisionRecord): DeciloopView {
  const decisions = [...view.decisions, record].slice(-MAX_RECORDS)
  return { decisions, active: record, stats: statsOf(decisions) }
}

/**
 * Read the decision from a plugin record or a legacy DeciLoop note.
 * @param event - a session event.
 * @returns the record placed at the event, or undefined for every other event.
 */
export function recordOf(event: SessionEvent): DecisionRecord | null {
  const plugin = pluginRecordOf(event)
  let record = plugin?.type === DECISION_RECORD_TYPE ? plugin.data : undefined
  if (event.type === 'user/message') {
    const source: unknown = event.data.source
    if (isRecord(source) && source.kind === DECISION_SOURCE_KIND) record = source.decision
  }
  if (!isRecord(record)) return null
  const parsed = recordSchema.safeParse({ ...record, seq: event.seq, time: event.time })
  return parsed.success ? parsed.data as DecisionRecord : null
}

/**
 * Fold one session event into the view.
 * @param view - the view so far.
 * @param event - the event to fold.
 * @returns `view` itself when the event changes nothing.
 */
export function foldView(view: DeciloopView, event: SessionEvent): DeciloopView {
  // The next active decision belongs to the next turn.
  if (event.type === 'turn/end') return view.active === null ? view : { ...view, active: null }
  const record = recordOf(event)
  return record === null ? view : withRecord(view, record)
}

/** The text the first effect of a kind names. */
export function effect(kind: EffectRecord['kind'], text: string, names: readonly string[] = []): EffectRecord {
  return { kind, text, names: [...names] }
}
