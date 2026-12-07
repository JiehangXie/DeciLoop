/**
 * The DeciLoop Conversation View: the session's decisions as a feed, oldest
 * first, with the latest one open. Each card shows what the decision model
 * was asked, how it scored every tool, and what changed in reach.
 * @module deciloop/client/view
 */

import { useEffect, useRef, useState, type ReactElement, type UIEvent } from 'react'
import type { DecisionRecord, DecisionStats } from '../shared/contract.ts'
import { DecisionBlocks } from './decisions.tsx'
import { count, duration, percent } from './format.ts'
import { JsonCode } from './json.tsx'
import { useDeciloop, useRunning, type SlotProps } from './kit.ts'
import type { Translate } from './locales.ts'
import { Chip, Icon, Lamp, Meter } from './parts.tsx'
import { chipOf, groupByTurn, summaryOf, toolSetView } from './record.ts'
import { PARTS_CSS, VIEW_CSS } from './styles.ts'

/** How close to the end the reader must be for a new decision to scroll into view. */
const FOLLOW_DISTANCE = 80

const NO_DECISIONS: readonly DecisionRecord[] = []

/** Session KPI summary strip: concise metric cells scannable at a glance. */
function Stats({ stats, decisions, t }: { readonly stats: DecisionStats; readonly decisions: readonly DecisionRecord[]; readonly t: Translate }): ReactElement {
  const average = stats.decisions === 0 ? 0 : stats.elapsedMs / stats.decisions
  const hiddenPct = Math.round(stats.hiddenShare * 100)
  const actions: string[] = []
  if (stats.skillsPreloaded > 0) actions.push(t('stat.skills', { count: stats.skillsPreloaded }))
  if (stats.mcpActivated > 0) actions.push(t('stat.mcp', { count: stats.mcpActivated }))
  if (stats.toolsRevealed > 0) actions.push(t('stat.revealed', { count: stats.toolsRevealed }))
  // One column per decision that had a toolset: the share it filtered away.
  const spark = decisions.slice(-24).flatMap(record => {
    if (record.toolSet === null) return []
    const set = toolSetView(record.toolSet)
    if (set.total === 0) return []
    return [{ hidden: 1 - set.kept.length / set.total, failed: record.error !== null }]
  })
  return (
    <div className="dlv-kpis" role="list">
      <div className="dlv-kpi" role="listitem">
        <span className="dlv-kpiLabel">{t('kpi.decisions')}</span>
        <span className="dlv-kpiVal">
          <span className="dlv-kpiNum">{stats.decisions}</span>
          <span className="dlv-kpiUnit">{t('kpi.unit.decisions')}</span>
          {stats.failures > 0 ? <span className="dlv-kpiSub" data-tone="danger">{t('stat.failures', { count: stats.failures })}</span> : null}
        </span>
      </div>
      <div className="dlv-kpi" role="listitem">
        <span className="dlv-kpiLabel">{t('kpi.reduction')}</span>
        <span className="dlv-kpiVal">
          <span className="dlv-kpiNum">{hiddenPct}<small>%</small></span>
          {spark.length < 2 ? null : (
            <span className="dlv-spark" aria-hidden="true">
              {spark.map((point, index) => (
                <i key={index} data-failed={point.failed ? 'true' : 'false'} style={{ height: `${Math.max(14, Math.round(point.hidden * 100))}%` }} />
              ))}
            </span>
          )}
        </span>
      </div>
      <div className="dlv-kpi" role="listitem">
        <span className="dlv-kpiLabel">{t('kpi.latency')}</span>
        <span className="dlv-kpiVal">
          <span className="dlv-kpiNum">{duration(average)}</span>
        </span>
      </div>
      <div className="dlv-kpi" role="listitem">
        <span className="dlv-kpiLabel">{t('kpi.tokens')}</span>
        <span className="dlv-kpiVal">
          <span className="dlv-kpiNum">{count(stats.inputTokens)}</span>
          <span className="dlv-kpiUnit">{t('kpi.unit.tokens')}</span>
        </span>
      </div>
      {actions.length > 0 ? (
        <div className="dlv-kpi" role="listitem">
          <span className="dlv-kpiLabel">{t('kpi.actions')}</span>
          <span className="dlv-kpiVal">
            <span className="dlv-kpiSub">{actions.join(' · ')}</span>
          </span>
        </div>
      ) : null}
    </div>
  )
}

/** The open body of a decision card. */
function Body({ record, t }: { readonly record: DecisionRecord; readonly t: Translate }): ReactElement {
  const [exchangeShown, setExchangeShown] = useState(false)
  const failed = record.error !== null
  const questions = record.questions.length + record.relevance.length
  // Cache reads are a share of the decision's input, not a standalone count.
  const cacheRatio = record.cacheReadTokens === undefined || record.inputTokens === null || record.inputTokens <= 0
    ? undefined
    : record.cacheReadTokens / record.inputTokens
  return (
    <div className="dlv-body">
      <div className="dlv-sec">
        <div className="dlv-meta">
          <span>{t(record.kind === 'intent' ? 'pos.intent' : 'pos.focus', { turn: record.turn, step: record.step })}</span>
          <span>{t('meta.questions', { count: questions })}</span>
          {record.inputTokens === null ? null : <span>{t('stat.tokens', { count: count(record.inputTokens) })}</span>}
          {cacheRatio === undefined ? null : <span>{t('meta.cacheReads', { percent: percent(cacheRatio) })}</span>}
          {record.toolRouting === undefined ? null : <span>{t(`meta.routing.${record.toolRouting}`)}</span>}
          {record.attempts > 1 ? <span>{t('meta.requests', { count: record.attempts })}</span> : null}
          <span className="dlv-metaCode">{record.model}</span>
        </div>
        {record.request === undefined ? null : (
          <div className="dlv-request" title={record.request}>
            <span className="dlv-requestLabel">{t('request.label')}</span>
            <span className="dlv-requestText">{record.request}</span>
          </div>
        )}
        {failed && record.error !== null ? (
          <div className="dlv-error" role="alert">
            <strong>{t('error.title')} · {record.error.code}</strong>
            <span>{record.error.message}</span>
          </div>
        ) : null}
        <div className="dlv-chips">
          {record.effects.map((effect, index) => {
            const chip = chipOf(effect, t)
            return <Chip key={`${effect.kind}:${index}`} icon={chip.icon} tone={chip.tone}>{chip.text}</Chip>
          })}
        </div>
      </div>

      <DecisionBlocks record={record} t={t} />

      <section className="dlv-sec">
        <button type="button" className="dl-button" aria-expanded={exchangeShown} onClick={() => { setExchangeShown(!exchangeShown) }}>
          {exchangeShown ? t('exchange.hide') : t('exchange.show')}
        </button>
        {exchangeShown ? (
          record.exchange === undefined ? (
            <div className="dlv-jsonEmpty">{t('exchange.empty')}</div>
          ) : (
            <div className="dlv-exchange">
              <div className="dlv-exchangePane">
                <div className="dlv-exchangeHead">
                  <span className="dlv-exchangeLabel">{t('exchange.request')}</span>
                  <span className="dlv-exchangeWire">{t(`exchange.wire.${record.exchange.wire}`)}</span>
                </div>
                <JsonCode data={record.exchange.request} label={t('exchange.request')} />
              </div>
              <div className="dlv-exchangePane">
                <div className="dlv-exchangeHead">
                  <span className="dlv-exchangeLabel">{t('exchange.response')}</span>
                </div>
                {record.exchange.response === null
                  ? <div className="dlv-jsonEmpty">{t('exchange.none')}</div>
                  : <JsonCode data={record.exchange.response} label={t('exchange.response')} />}
              </div>
            </div>
          )
        ) : null}
      </section>
    </div>
  )
}

/** One decision: a folded line with ratio meter and outcome summary, or expanded blocks. */
function Card({ record, previous, open, onToggle, t }: {
  readonly record: DecisionRecord;
  readonly previous?: DecisionRecord;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly t: Translate;
}): ReactElement {
  const failed = record.error !== null
  const tools = record.toolSet === null ? undefined : toolSetView(record.toolSet)
  const picks = tools?.kept ?? []
  return (
    <article className="dlv-card" data-open={open ? 'true' : 'false'} data-failed={failed ? 'true' : 'false'} data-kind={record.kind}>
      <button type="button" className="dlv-toggle" aria-expanded={open} onClick={onToggle}>
        <div className="dlv-toggleTop">
          <span className="dlv-toggleLeft">
            <span className="dlv-kind" data-kind={record.kind} data-failed={failed ? 'true' : 'false'}>
              <Icon name={record.kind === 'intent' ? 'funnel' : 'eye'} />
              {t(record.kind === 'intent' ? 'kind.intent' : 'kind.focus')}
            </span>
            <span className="dlv-step">{t(record.kind === 'intent' ? 'pos.stepIntent' : 'pos.stepFocus', { step: record.step })}</span>
            {record.trigger === 'request' ? (
              <span className="dlv-trigger" title={record.request}>
                <Icon name="bolt" />
                {t('trigger.request')}
              </span>
            ) : null}
          </span>
          <span className="dlv-toggleRight">
            <span className="dlv-cost">{duration(record.elapsedMs)}{record.inputTokens === null ? '' : ` · ${count(record.inputTokens)}`}</span>
            <span className="dlv-chevron"><Icon name="chevron" /></span>
          </span>
        </div>
        {!open ? (
          <div className="dlv-toggleBot">
            {tools !== undefined && tools.total > 0 ? (
              <Meter
                className="dlv-miniMeter"
                kept={tools.kept.length}
                total={tools.total}
                label={t('toolset.visible', { kept: tools.kept.length, total: tools.total })}
              />
            ) : null}
            <span className="dlv-sum" data-failed={failed ? 'true' : 'false'}>{summaryOf(record, t, previous)}</span>
          </div>
        ) : null}
        {!open && picks.length > 0 ? (
          <div className="dlv-picks" aria-label={t('toolset.selected')}>
            <span className="dlv-picksLabel" aria-hidden="true">{t('toolset.selected')}</span>
            {picks.slice(0, 3).map(name => <span className="dlv-pick" key={name}>{name}</span>)}
            {picks.length > 3 ? <span className="dlv-pickMore">+{picks.length - 3}</span> : null}
          </div>
        ) : null}
      </button>
      {open ? <Body record={record} t={t} /> : null}
    </article>
  )
}

/** Nothing decided yet, with the reason a reader can act on. */
function Empty({ published, t }: { readonly published: boolean; readonly t: Translate }): ReactElement {
  return (
    <div className="dlv-empty">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2.5 8h3.5" />
        <path d="M6 8c2.6 0 2.6-4.5 5.2-4.5h2.3" />
        <path d="M6 8c2.6 0 2.6 4.5 5.2 4.5h2.3" />
        <path d="M6 8h7.5" />
      </svg>
      <strong>{t('view.empty.title')}</strong>
      <span>{t(published ? 'view.empty.body' : 'view.empty.noHost')}</span>
    </div>
  )
}

/**
 * The DeciLoop View of the current session.
 * @param props - the session kit the renderer delivers.
 * @returns the decision feed, or its empty state.
 */
export function DeciLoopView(props: SlotProps): ReactElement {
  const view = useDeciloop(props)
  const running = useRunning(props)
  const t = props.t
  // null follows the latest decision; any other value keeps that card open.
  const [selected, setSelected] = useState<string | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const decisions = view?.decisions ?? NO_DECISIONS
  const latest = decisions.at(-1)
  const openId = selected === null ? latest?.id ?? null : decisions.some(record => record.id === selected) ? selected : null

  useEffect(() => {
    if (atEnd.current) scroll.current?.scrollTo({ top: scroll.current.scrollHeight })
  }, [decisions.length])

  const onScroll = (event: UIEvent<HTMLDivElement>): void => {
    const element = event.currentTarget
    atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOW_DISTANCE
  }

  const empty = decisions.length === 0
  return (
    <div className="dlv-root" data-conversation-composer-overlay="">
      <style>{PARTS_CSS}</style>
      <style>{VIEW_CSS}</style>
      <div className="dlv-frame">
        <header className="dlv-head">
          <span className="dlv-brand">
            <span className="dlv-mark"><Icon name="fork" /></span>
            <span className="dlv-brandText">
              <span className="dlv-title">{t('view.title')}</span>
              <span className="dlv-subtitle">{t('view.subtitle')}</span>
            </span>
          </span>
          <span className="dlv-side">
            {selected !== null && !empty ? (
              <button type="button" className="dlv-jump" onClick={() => { setSelected(null) }}>{t('view.follow')}</button>
            ) : null}
            <Lamp on={running}>{t(running ? 'view.live' : 'view.idle')}</Lamp>
          </span>
        </header>
        {empty ? (
          <div className="dlv-scroll" data-conversation-overscroll="none"><Empty published={view !== undefined} t={t} /></div>
        ) : (
          <>
            {view === undefined ? null : <Stats stats={view.stats} decisions={decisions} t={t} />}
            <div className="dlv-scroll" data-conversation-overscroll="none" ref={scroll} onScroll={onScroll}>
              {groupByTurn(decisions).map(group => (
                <section key={group.turn}>
                  <h2 className="dlv-turn">
                    <strong>{t('turn', { turn: group.turn })}</strong>
                    <span className="dlv-turnCount">{t('turn.decisions', { count: group.records.length })}</span>
                  </h2>
                  <ol className="dlv-list">
                    {group.records.map((record, index) => {
                      const opened = record.id === openId
                      return (
                        <li key={record.id} className="dlv-item" data-kind={record.kind} data-failed={record.error !== null ? 'true' : 'false'} data-open={opened ? 'true' : 'false'}>
                          <span className="dlv-dot" aria-hidden="true" />
                          <Card
                            record={record}
                            previous={group.records[index - 1]}
                            open={opened}
                            onToggle={() => { setSelected(record.id === openId ? '' : record.id) }}
                            t={t}
                          />
                        </li>
                      )
                    })}
                  </ol>
                </section>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
