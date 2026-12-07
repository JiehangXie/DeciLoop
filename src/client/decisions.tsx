/**
 * One block per decision domain: tools, skills, MCP servers, and the risk
 * judgment each stand on their own, showing what the decision model was asked
 * (hover the head), how it scored, and what changed in reach. The View lays
 * the blocks out; each renders alone in tests the same way.
 * @module deciloop/client/decisions
 */

import { useState, type ReactElement } from 'react'
import type { DecisionRecord, QuestionRecord } from '../shared/contract.ts'
import { decimal } from './format.ts'
import type { Translate } from './locales.ts'
import { Gauge, Icon, Meter, Ring, Rows, ToolTag, type IconName, type RowItem, type Tone } from './parts.tsx'
import { isNoneOption, isScale, levelLabel, levelTone, markOf, toolSetView, type ScaleDomain } from './record.ts'

/** Scored lines a tool block shows before it folds the rest away. */
const TOP_ITEMS = 10

/** Options of one choice a block shows before it folds the rest away. */
const TOP_OPTIONS = 5

/** The head of a decision block: its icon, title, and the reading that frames it. */
function BlockHead({ icon, title, reading, question }: {
  readonly icon: IconName;
  readonly title: string;
  readonly reading?: ReactElement;
  readonly question?: QuestionRecord;
}): ReactElement {
  return (
    <div className="dl-blockHead" title={question?.instructions}>
      <span className="dl-blockTitle"><Icon name={icon} />{title}</span>
      {reading === undefined ? null : reading}
    </div>
  )
}

/** The tool decision: active toolset summary first, then every score with its threshold. */
export function ToolDecision({ record, t }: { readonly record: DecisionRecord; readonly t: Translate }): ReactElement {
  const [showAll, setShowAll] = useState(false)
  const [hiddenShown, setHiddenShown] = useState(false)
  const tools = record.toolSet === null ? undefined : toolSetView(record.toolSet)
  const routed = record.toolRouting === 'router'
  const scored = showAll ? record.relevance : record.relevance.slice(0, TOP_ITEMS)
  const kept = tools?.kept ?? []
  const thresholdLabel = record.threshold === null ? undefined : (
    <span className="dl-blockMeta">{t(record.toolRouting === 'advice' ? 'section.threshold.recommend'
      : record.kind === 'intent' || routed ? 'section.threshold.keep' : 'section.threshold.reveal', { percent: Math.round(record.threshold * 100) })}</span>
  )
  return (
    <section className="dl-block" data-span="full">
      <BlockHead
        icon="funnel"
        title={t(record.relevanceOf === 'all' ? 'block.tools'
          : record.toolRouting === 'advice' ? 'section.tools.focusAdvice' : 'section.tools.focus')}
        question={undefined}
        reading={thresholdLabel}
      />
      {tools === undefined ? null : (
        <div className="dl-toolsetBox">
          <div className="dl-blockRow">
            <span className="dl-toolsetTitle">
              <strong>{t(routed ? 'toolset.candidates' : 'toolset.title')}</strong>
              <span>{tools.total === 0 ? t('toolset.noDecidable')
                : routed ? `${tools.kept.length} / ${tools.total}`
                  : tools.hidden.length === 0 ? t('toolset.allVisible', { total: tools.total }) : t('toolset.visible', { kept: tools.kept.length, total: tools.total })}</span>
            </span>
            <span className="dl-toolsetRight">
              {tools.total === 0 ? null : (
                <Ring
                  share={tools.kept.length / tools.total}
                  text={`${tools.kept.length}/${tools.total}`}
                  label={t('toolset.visible', { kept: tools.kept.length, total: tools.total })}
                />
              )}
              {tools.hidden.length > 0 ? (
                <button type="button" className="dl-button" onClick={() => { setHiddenShown(!hiddenShown) }}>
                  {routed ? t(hiddenShown ? 'toolset.hideFallback' : 'toolset.showFallback', { count: tools.hidden.length })
                    : hiddenShown ? t('toolset.hideHidden') : t('toolset.showHidden', { count: tools.hidden.length })}
                </button>
              ) : null}
            </span>
          </div>
          {tools.total === 0 ? null : (
            <>
              <Meter kept={tools.kept.length} total={tools.total} label={t('toolset.visible', { kept: tools.kept.length, total: tools.total })} />
              {hiddenShown ? (
                <div className="dl-hiddenGroup">
                  <div className="dl-label">{t(routed ? 'toolset.showFallback' : 'toolset.hidden', { count: tools.hidden.length })}</div>
                  <div className="dl-tools">
                    {tools.hidden.map(name => <ToolTag key={name} name={name} state="hidden" />)}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      )}
      {scored.length > 0 ? (
        <Rows
          kind="relevance"
          header={[t('tools.colName'), t('tools.colScore'), t('tools.colProb'), t('tools.colStatus')]}
          items={scored.map((score): RowItem => {
            const mark = markOf(record, score.name, score.kind, score.pYes)
            return {
              name: score.name,
              value: score.pYes,
              dim: mark.dim,
              server: mark.server,
              selected: kept.includes(score.name)
                || mark.status === 'status.kept'
                || mark.status === 'status.revealed'
                || mark.status === 'status.recommended'
                || mark.status === 'status.steered',
              status: mark.status === null ? undefined : t(mark.status),
              statusTone: mark.tone,
            }
          })}
        />
      ) : null}
      {record.relevance.length > TOP_ITEMS ? (
        <button type="button" className="dl-button" onClick={() => { setShowAll(!showAll) }}>
          {showAll ? t('tools.showTop', { count: TOP_ITEMS }) : t('tools.showAll', { count: record.relevance.length })}
        </button>
      ) : null}
    </section>
  )
}

/** The skill decision: the options with the one the answer settled on, and whether it was loaded. */
export function SkillDecision({ record, question, t }: {
  readonly record: DecisionRecord;
  readonly question: QuestionRecord;
  readonly t: Translate;
}): ReactElement {
  const options = [...question.options].sort((left, right) => right.probability - left.probability)
  const shown = options.slice(0, TOP_OPTIONS)
  const rest = options.length - shown.length
  const loaded = record.effects.find(effect => effect.kind === 'skill-preloaded')?.names ?? []
  const items: RowItem[] = shown.map(option => ({
    name: isNoneOption(option.key) ? t('choice.none') : option.label ?? option.key,
    value: option.probability,
    none: isNoneOption(option.key),
    picked: option.key === question.picked,
  }))
  return (
    <section className="dl-block">
      <BlockHead
        icon="book"
        title={t('block.skills')}
        question={question}
        reading={<span className="dl-blockMeta">{t('choice.confidence', { value: decimal(question.confidence) })}</span>}
      />
      <Rows items={items} kind="choice" />
      <div className="dl-blockFoot" data-loaded={loaded.length > 0 ? 'true' : 'false'}>
        <span>{loaded.length === 0 ? t('skill.notLoaded') : t('skill.loaded', { names: loaded.join(', ') })}</span>
        {rest > 0 ? <span>+{rest}</span> : null}
      </div>
    </section>
  )
}

/** The MCP decision: each server with the probability it got and what the decision did with it. */
export function McpDecision({ record, question, t }: {
  readonly record: DecisionRecord;
  readonly question: QuestionRecord;
  readonly t: Translate;
}): ReactElement {
  const options = [...question.options].sort((left, right) => right.probability - left.probability)
  const shown = options.slice(0, TOP_OPTIONS)
  const rest = options.length - shown.length
  const activated = new Set(record.effects.find(effect => effect.kind === 'mcp-activated')?.names ?? [])
  const steered = new Set(record.effects.find(effect => effect.kind === 'mcp-steered')?.names ?? [])
  const items: RowItem[] = shown.map(option => {
    const none = isNoneOption(option.key)
    const status: { readonly text: string; readonly tone: Tone } | undefined = activated.has(option.key)
      ? { text: t('status.kept'), tone: 'accent' }
      : steered.has(option.key)
        ? { text: t('status.steered'), tone: 'neutral' }
        : undefined
    return {
      name: none ? t('choice.none') : option.label ?? option.key,
      value: option.probability,
      none,
      server: !none,
      picked: option.key === question.picked,
      status: status?.text,
      statusTone: status?.tone,
    }
  })
  return (
    <section className="dl-block">
      <BlockHead
        icon="plug"
        title={t('block.mcp')}
        question={question}
        reading={<span className="dl-blockMeta">{t('choice.confidence', { value: decimal(question.confidence) })}</span>}
      />
      <Rows items={items} kind="choice" />
      {rest > 0 ? <div className="dl-blockFoot"><span>+{rest}</span></div> : null}
    </section>
  )
}

/** One scale question as a gauge block: the head carries the level the answer settled on. */
function scaleBlock(domain: ScaleDomain, icon: IconName, title: string, question: QuestionRecord, t: Translate): ReactElement {
  const levels = question.options.length
  const score = question.score ?? 0
  const position = levels < 2 ? 0 : score / (levels - 1)
  const names = question.options.map(option => levelLabel(domain, option.key, option.label ?? option.key, t))
  const index = Math.round(position * (levels - 1))
  const picked = names[index] ?? question.picked ?? ''
  return (
    <section className="dl-block">
      <BlockHead
        icon={icon}
        title={title}
        question={question}
        reading={<span className="dl-blockValue" data-tone={levelTone(domain, index)}>{picked}</span>}
      />
      <Gauge levels={levels} position={position} toneOfLevel={at => levelTone(domain, at)} labels={names} label={`${title}: ${picked}`} />
    </section>
  )
}

/** The risk judgment of an intent decision, as the level gauge it answered on. */
export function RiskDecision({ question, t }: { readonly question: QuestionRecord; readonly t: Translate }): ReactElement {
  return scaleBlock('risk', 'alert', t('block.risk'), question, t)
}

/** Any scale question as a block. */
export function ScaleDecision({ question, t }: { readonly question: QuestionRecord; readonly t: Translate }): ReactElement | null {
  if (!isScale(question.domain)) return null
  return question.domain === 'risk'
    ? <RiskDecision question={question} t={t} />
    : scaleBlock(question.domain, 'route', t('gauge.progress'), question, t)
}

/**
 * Every decision of one record as its own block: the tool decision spans the
 * row, then one block per question in the order the record lists them.
 * @param record - the decision.
 * @param t - the translate function.
 * @returns the blocks, empty when the record carries nothing to show.
 */
export function DecisionBlocks({ record, t }: { readonly record: DecisionRecord; readonly t: Translate }): ReactElement {
  return (
    <div className="dlv-sec dlv-blocks">
      {record.relevance.length > 0 || record.toolSet !== null ? <ToolDecision record={record} t={t} /> : null}
      {record.questions.map(question => {
        if (question.domain === 'skills') return <SkillDecision key={question.id} record={record} question={question} t={t} />
        if (question.domain === 'mcp') return <McpDecision key={question.id} record={record} question={question} t={t} />
        return <ScaleDecision key={question.id} question={question} t={t} />
      })}
    </div>
  )
}
