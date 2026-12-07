/**
 * The DeciLoop section of the Session panel: the latest decision, the shape of
 * the tool set, the risk it judged, and what the decisions have cost.
 * @module deciloop/client/section
 */

import type { ReactElement } from 'react'
import { count, duration } from './format.ts'
import { useDeciloop, type SlotProps } from './kit.ts'
import { Gauge, Meter } from './parts.tsx'
import { latestScale, levelLabel, levelTone, toolSetView } from './record.ts'
import { PARTS_CSS, SECTION_CSS } from './styles.ts'

/** The session's decisions, in the space a panel section has. */
export function DeciLoopSection(props: SlotProps): ReactElement | null {
  const view = useDeciloop(props)
  const t = props.t
  const latest = view?.decisions.at(-1)
  if (view === undefined || latest === undefined) return null
  // The model the decision now in force was taken by: the running turn's latest while it works, the last one afterwards.
  const current = view.active ?? latest
  // A failed decision leaves the full tool list in place, so the tool set reads from the last decision that shaped it.
  const toolSet = view.decisions.findLast(record => record.toolSet !== null)?.toolSet ?? null
  const tools = toolSet === null ? undefined : toolSetView(toolSet)
  const failed = latest.error !== null
  const average = view.stats.decisions === 0 ? 0 : view.stats.elapsedMs / view.stats.decisions
  const riskRow = (): ReactElement | null => {
    const question = latestScale(view.decisions, 'risk')
    if (question === undefined || question.domain !== 'risk') return null
    const levels = question.options.length
    const score = question.score ?? 0
    const index = Math.round(levels < 2 ? 0 : (score / (levels - 1)) * (levels - 1))
    const names = question.options.map(option => levelLabel('risk', option.key, option.label ?? option.key, t))
    const picked = names[index] ?? question.picked ?? ''
    const tone = levelTone('risk', index)
    return (
      <div className="dls-row">
        <span>{t('gauge.risk')}</span>
        <span className="dls-gaugeWrap">
          <Gauge levels={levels} position={levels < 2 ? 0 : score / (levels - 1)} toneOfLevel={at => levelTone('risk', at)} labels={names} compact label={`${t('gauge.risk')}: ${picked}`} />
          <span className="dls-level" data-tone={tone}>{picked}</span>
        </span>
      </div>
    )
  }
  return (
    <div className="dls-root">
      <style>{PARTS_CSS}</style>
      <style>{SECTION_CSS}</style>
      <div className="dls-row" data-tone={failed ? 'danger' : undefined}>
        <span>{t('panel.latest')}</span>
        <span>{failed ? t('effect.failed') : `${t(latest.kind === 'intent' ? 'kind.intent' : 'kind.focus')} · ${duration(latest.elapsedMs)}`}</span>
      </div>
      <div className="dls-row">
        <span>{t('panel.model')}</span>
        <span className="dls-model" title={current.model}>{current.model}</span>
      </div>
      <div className="dls-row">
        <span>{t('panel.tools')}</span>
        {tools === undefined ? (
          <span>{t('panel.none')}</span>
        ) : tools.total === 0 ? (
          <span>{t('toolset.noDecidable')}</span>
        ) : tools.hidden.length === 0 ? (
          <span>{t('toolset.allVisible', { total: tools.total })}</span>
        ) : (
          <span className="dls-meterWrap">
            <Meter className="dls-meter" kept={tools.kept.length} total={tools.total} label={t('toolset.visible', { kept: tools.kept.length, total: tools.total })} />
            {t('toolset.visible', { kept: tools.kept.length, total: tools.total })}
          </span>
        )}
      </div>
      {riskRow()}
      <div className="dls-row">
        <span>{t('stat.decisions', { count: view.stats.decisions })}</span>
        <span>{t('stat.tokens', { count: count(view.stats.inputTokens) })} · {t('stat.latency', { value: duration(average) })}</span>
      </div>
    </div>
  )
}
