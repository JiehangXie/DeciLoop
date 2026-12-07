/**
 * How the browser reads a decision record: where a session's decisions group,
 * how each scored tool stands after its decision, and what each outcome is
 * called. Pure functions over the record, so they hold in tests without a DOM.
 * @module deciloop/client/record
 */

import type { DecisionDomain, DecisionRecord, EffectKind, EffectRecord, QuestionRecord, ToolSetSnapshot } from '../shared/contract.ts'
import { PROGRESS_LEVELS, RISK_LEVELS } from '../shared/levels.ts'
import type { DeciloopKey, Translate } from './locales.ts'
import type { IconName, Tone } from './parts.tsx'

/** The decisions of one turn, in the order they ran. */
export interface TurnGroup {
  readonly turn: number;
  readonly records: readonly DecisionRecord[];
}

/** The tool set a reader sees: the fixed/protected tools are implementation details, not decisions. */
export interface ToolSetView {
  /** Kept tools the decision could actually change. */
  readonly kept: readonly string[];
  /** Hidden tools the decision filtered. */
  readonly hidden: readonly string[];
  /** Long-tail tools before narrowing; the fixed ones are not counted. */
  readonly total: number;
}

/**
 * Drop the fixed/protected tools from what the browser renders and counts.
 * They stay in the model's reach, but rendering them would make every decision
 * look like it kept the same tools and inflate the "active/total" ratio.
 * @param toolSet - the snapshot a record carries.
 * @returns the decidable subset.
 */
export function toolSetView(toolSet: ToolSetSnapshot): ToolSetView {
  const pinned = new Set(toolSet.pinned)
  return {
    kept: toolSet.kept.filter(name => !pinned.has(name)),
    hidden: toolSet.hidden.filter(name => !pinned.has(name)),
    total: Math.max(0, toolSet.total - pinned.size),
  }
}

/** Whether two name lists hold the same tools, order ignored. */
function sameNames(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const seen = new Set(left)
  return right.every(name => seen.has(name))
}

/**
 * Group decisions by turn; a session orders them already, so each turn is one run.
 * @param decisions - decisions, oldest first.
 * @returns one group per turn, oldest first.
 */
export function groupByTurn(decisions: readonly DecisionRecord[]): TurnGroup[] {
  const groups: TurnGroup[] = []
  for (const record of decisions) {
    const last = groups.at(-1)
    if (last !== undefined && last.turn === record.turn) (last.records as DecisionRecord[]).push(record)
    else groups.push({ turn: record.turn, records: [record] })
  }
  return groups
}

/** How one scored tool or server stands after its decision. */
export interface ItemMark {
  /** The bar's color role. */
  readonly tone: Tone;
  /** Whether the bar is drawn faint: the item is out of reach. */
  readonly dim: boolean;
  /** Whether the item is an MCP server. */
  readonly server: boolean;
  /** The locale key naming its status; null leaves the column empty. */
  readonly status: DeciloopKey | null;
}

/** The probability a record gave one scored item. */
function probabilityOf(record: DecisionRecord, name: string): number {
  return record.relevance.find(score => score.name === name)?.pYes ?? 0
}

/**
 * Read how the decision left one scored tool or server.
 * @param record - the decision.
 * @param name - the tool or server as the record names it.
 * @returns its mark.
 */
export function markOf(record: DecisionRecord, name: string, kind?: 'tool' | 'server', pYes = probabilityOf(record, name)): ItemMark {
  const faint: ItemMark = { tone: 'neutral', dim: true, server: false, status: null }
  if (record.error !== null) return faint
  const named = (kind: EffectKind): boolean => record.effects.some(effect => effect.kind === kind && effect.names.includes(name))
  if (kind !== 'server' && named('tools-revealed')) return { tone: 'success', dim: false, server: false, status: 'status.revealed' }
  if (kind !== 'server' && named('tools-recommended')) return { tone: 'accent', dim: false, server: false, status: 'status.recommended' }
  if (kind !== 'tool' && named('mcp-steered')) return { tone: 'accent', dim: false, server: true, status: 'status.steered' }
  const toolSet = record.toolSet
  const listed = kind === 'tool' || (kind !== 'server' && toolSet !== null && (toolSet.kept.includes(name) || toolSet.hidden.includes(name)))
  if (record.toolRouting === 'advice') return { ...faint, server: !listed }
  if (listed && (record.toolRouting === 'additions' || record.toolRouting === 'router') && toolSet?.kept.includes(name)) {
    return { tone: 'accent', dim: false, server: false, status: 'status.kept' }
  }
  if (!listed) {
    // A server, which the tool set does not name: in reach from the threshold on.
    const inReach = record.threshold !== null && pYes >= record.threshold
    return inReach
      ? { tone: 'accent', dim: false, server: true, status: 'status.server' }
      : { ...faint, server: true }
  }
  if (record.relevanceOf !== 'all') return faint
  const kept = record.threshold !== null && pYes >= record.threshold
  return kept
    ? { tone: 'accent', dim: false, server: false, status: 'status.kept' }
    : { ...faint, status: 'status.cut' }
}

/** One outcome as the tag that names it. */
export interface ChipView {
  readonly icon: IconName;
  readonly tone: Tone;
  readonly text: string;
}

const CHIP: Record<EffectKind, { readonly icon: IconName; readonly tone: Tone }> = {
  'tools-kept': { icon: 'funnel', tone: 'accent' },
  'tools-revealed': { icon: 'eye', tone: 'success' },
  'tools-recommended': { icon: 'route', tone: 'accent' },
  'skill-preloaded': { icon: 'book', tone: 'accent' },
  'mcp-activated': { icon: 'plug', tone: 'accent' },
  'mcp-steered': { icon: 'route', tone: 'neutral' },
  'unchanged': { icon: 'minus', tone: 'neutral' },
  'failed': { icon: 'alert', tone: 'danger' },
}

const EFFECT_KEYS: Record<EffectKind, DeciloopKey> = {
  'tools-kept': 'effect.tools-kept',
  'tools-revealed': 'effect.tools-revealed',
  'tools-recommended': 'effect.tools-recommended',
  'skill-preloaded': 'effect.skill-preloaded',
  'mcp-activated': 'effect.mcp-activated',
  'mcp-steered': 'effect.mcp-steered',
  'unchanged': 'effect.unchanged',
  'failed': 'effect.failed',
}

/**
 * Name one outcome in the reader's language.
 * @param effect - the outcome.
 * @param t - the translate function.
 * @returns its icon, color role, and text.
 */
export function chipOf(effect: EffectRecord, t: Translate): ChipView {
  const names = effect.names.join(', ')
  const text = effect.kind === 'tools-kept' && names === ''
    ? t('effect.tools-kept.none')
    : t(EFFECT_KEYS[effect.kind] ?? 'effect.unchanged', names === '' ? undefined : { names })
  const shape = CHIP[effect.kind] ?? CHIP.unchanged
  return { ...shape, text }
}

/** The two domains answered on a scale. */
export type ScaleDomain = 'risk' | 'progress';

/** Whether a question is answered on a scale. */
export function isScale(domain: DecisionDomain): domain is ScaleDomain {
  return domain === 'risk' || domain === 'progress'
}

const LEVEL_KEYS = {
  risk: ['risk.level.0', 'risk.level.1', 'risk.level.2', 'risk.level.3', 'risk.level.4'],
  progress: ['progress.level.0', 'progress.level.1', 'progress.level.2', 'progress.level.3', 'progress.level.4'],
} as const satisfies Record<ScaleDomain, readonly DeciloopKey[]>

const LEVELS: Record<ScaleDomain, readonly string[]> = { risk: RISK_LEVELS, progress: PROGRESS_LEVELS }

const RISK_TONES: readonly Tone[] = ['success', 'success', 'warn', 'danger', 'danger']

/**
 * Name one level of a scale.
 * @param domain - the scale.
 * @param key - the level's option key, its index as the record stored it.
 * @param fallback - the name the record carried, for a level this build does not know.
 * @param t - the translate function.
 * @returns the level's name.
 */
export function levelLabel(domain: ScaleDomain, key: string, fallback: string, t: Translate): string {
  const index = Number(key)
  if (!Number.isInteger(index) || index < 0 || index >= LEVELS[domain].length) return fallback
  return t(LEVEL_KEYS[domain][index as 0 | 1 | 2 | 3 | 4])
}

/** The color role of one level of a scale: risk heats up, other scales stay in the accent. */
export function levelTone(domain: ScaleDomain, index: number): Tone {
  return domain === 'risk' ? RISK_TONES[index] ?? 'neutral' : 'accent'
}

/** Whether a choice option is the one that means "nothing of this kind". */
export function isNoneOption(key: string): boolean {
  return /^\(no /.test(key)
}

/** The most recent record that answered a question of one domain. */
export function latestScale(decisions: readonly DecisionRecord[], domain: ScaleDomain): QuestionRecord | undefined {
  for (let index = decisions.length - 1; index >= 0; index--) {
    const record = decisions[index]
    if (record === undefined || record.error !== null) continue
    const question = record.questions.find(item => item.domain === domain && item.type === 'score' && item.score !== null)
    if (question !== undefined) return question
  }
  return undefined
}

/**
 * The one line a folded decision card shows.
 * @param record - the decision.
 * @param t - the translate function.
 * @param previous - the decision before it in the same turn, when one exists;
 *   a focus decision that selected the same candidates is truly unchanged.
 * @returns what the decision changed.
 */
export function summaryOf(record: DecisionRecord, t: Translate, previous?: DecisionRecord): string {
  if (record.error !== null) return t('effect.failed')
  const tools = record.toolSet === null ? undefined : toolSetView(record.toolSet)
  const previousTools = previous?.toolSet === null || previous === undefined ? undefined : toolSetView(previous.toolSet)
  const toolsChanged = tools !== undefined && (previousTools === undefined || !sameNames(tools.kept, previousTools.kept))
  if (record.kind === 'focus') {
    const parts: string[] = []
    // Router mode reports the next-step selection as `tools-kept`. It is a real
    // change only when the candidate set differs from the step before it.
    const keptEffect = record.effects.find(effect => effect.kind === 'tools-kept')
    if (toolsChanged && keptEffect !== undefined) parts.push(chipOf(keptEffect, t).text)
    for (const effect of record.effects) {
      if (effect.kind === 'unchanged' || effect.kind === 'tools-kept') continue
      parts.push(chipOf(effect, t).text)
    }
    return parts.length === 0 ? t('effect.unchanged') : parts.join(' · ')
  }
  const changed = record.effects.filter(effect => effect.kind !== 'unchanged' && effect.kind !== 'tools-kept')
  const label = tools === undefined || tools.total === 0
    ? ''
    : tools.hidden.length === 0
      ? t('toolset.allVisible', { total: tools.total })
      : t('toolset.visible', { kept: tools.kept.length, total: tools.total })
  return [label, ...changed.map(effect => chipOf(effect, t).text)].filter(part => part !== '').join(' · ')
}
