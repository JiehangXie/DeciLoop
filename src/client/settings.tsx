/**
 * The DeciLoop configuration card on the bundle's Plugins page: the decision
 * model's interface and endpoint, the thresholds and ceilings of its
 * decisions, and the key control that writes the credentials domain. The
 * shared settings form frame supplies the read-only notice, the save bar, and
 * the unavailable line; switches and segmented controls are composed from
 * the shared primitives, and the card supplies its own section styles, as a
 * plain style block, because the bundle carries no CSS-module build.
 * @module deciloop/client/settings
 */

import type { ReactNode } from 'react'
import { SegmentedControl, SettingsForm, SettingsSecretField, SettingsValueField, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SettingsFieldState } from '@deepseek-ai/dsh-client-ui-primitives'
import { DEFAULT_THRESHOLDS } from '../shared/thresholds.ts'
import { formLabels, type Translate } from './locales.ts'
import { KEY_MASK, type DeciLoopCardField, type DeciLoopConfigField, type DeciLoopConfigState } from './settings-controller.ts'

/** Props the renderer binds for the configuration card. */
export interface DeciLoopConfigCardProps {
  /** `summary` renders the one-liner; `page` renders the form. */
  readonly view: 'summary' | 'page';
  readonly t: Translate;
  /** The card snapshot, bound by the renderer from the injected face. */
  readonly useDeciloopConfig: <S>(selector: (snapshot: DeciLoopConfigState) => S) => S;
  readonly save: () => void;
  readonly discard: () => void;
  readonly edit: (field: DeciLoopCardField, text: string) => void;
  readonly resetField: (field: DeciLoopConfigField) => void;
  readonly retryCredential: () => void;
}

/** Styles of the card's sections, controls, and notices; scoped under `dlcfg-`. */
export const CONFIG_CSS = `
.dlcfg { display: grid; gap: 20px; }
.dlcfg-section {
  display: grid; gap: 8px; padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2));
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-2, transparent);
}
.dlcfg-title {
  margin: 0; padding-bottom: 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2));
  font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary, currentColor);
}
.dlcfg-fields { display: grid; }
.dlcfg-group { display: grid; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2)); }
.dlcfg-groupTitle {
  margin: 4px 0 2px; font-size: 11px; font-weight: 600; letter-spacing: .02em;
  color: var(--dsw-alias-label-tertiary, currentColor);
}
.dlcfg-notice { display: flex; align-items: center; gap: 10px; margin: 4px 0 0; font-size: 12px; color: var(--dsw-alias-label-secondary, inherit); }
.dlcfg-notice button { flex: none; }
.dlcfg-control { display: grid; gap: 6px; padding: 12px 0; }
.dlcfg-control + .dlcfg-control,
.dlcfg-fields > :not(:first-child).dlcfg-control { border-top: 0.5px solid var(--dsw-alias-border-l2); }
.dlcfg-controlHead { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dlcfg-controlLabel { font-size: 13px; font-weight: 500; line-height: 1.5; color: var(--dsw-alias-label-primary, currentColor); }
.dlcfg-badges { display: inline-flex; align-items: center; gap: 8px; }
.dlcfg-badge { font-size: 11px; line-height: 18px; padding: 0 8px; border: 1px solid var(--dsw-alias-border-l2, currentColor); border-radius: var(--dsw-radius-xs, 999px); color: var(--dsw-alias-label-secondary, inherit); }
.dlcfg-reset { font-size: 12px; padding: 0; border: none; background: none; color: var(--dsw-alias-label-secondary, inherit); cursor: pointer; }
.dlcfg-reset:hover:not(:disabled) { color: var(--dsw-alias-label-primary, currentColor); }
.dlcfg-reset:disabled { cursor: default; }
.dlcfg-hint { margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-tertiary, inherit); }
.dlcfg-segment { justify-self: start; }
.dlcfg-select {
  width: 100%; min-width: 0; height: 34px; padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l4, GrayText); border-radius: var(--dsw-radius-md, 6px);
  background: var(--dsw-alias-bg-layer-3, Canvas); color: var(--dsw-alias-label-primary, CanvasText);
  font: inherit; font-size: 13px;
}
.dlcfg-select:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary, Highlight); }
.dlcfg-select:disabled { color: var(--dsw-alias-label-tertiary, GrayText); }
.dlcfg-switch { justify-self: start; }
.dlcfg-retry {
  appearance: none; padding: 2px 8px; border: 1px solid var(--dsw-alias-border-l2, currentColor);
  border-radius: var(--dsw-radius-xs, 4px); background: transparent; color: inherit; font: inherit; cursor: pointer;
}
`

/** Copy and staging every labelled row of switches, segments, and chips shares. */
interface RowProps {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly disabled: boolean;
  readonly state: SettingsFieldState;
  readonly overriddenLabel: string;
  readonly resetLabel: string;
  readonly onReset: () => void;
}

/** The label, override badge, and reset a custom control row shares with the value fields. */
function RowHead(props: RowProps): ReactNode {
  return (
    <div className="dlcfg-controlHead">
      <span className="dlcfg-controlLabel" id={`${props.id}-label`}>{props.label}</span>
      {props.state.overridden && (
        <span className="dlcfg-badges">
          <span className="dlcfg-badge">{props.overriddenLabel}</span>
          <button type="button" className="dlcfg-reset" disabled={props.disabled} onClick={props.onReset}>{props.resetLabel}</button>
        </span>
      )}
    </div>
  )
}

/** Shared inputs for single-choice settings controls. */
interface ChoiceRowProps extends RowProps {
  readonly options: readonly { value: string; label: string }[];
  readonly onChoose: (value: string) => void;
}

function SelectRow(props: ChoiceRowProps): ReactNode {
  return (
    <div className="dlcfg-control" id={props.id}>
      <RowHead {...props} />
      <select id={`${props.id}-ctl`} className="dlcfg-select" value={props.state.text} disabled={props.disabled}
        aria-labelledby={`${props.id}-label`} aria-describedby={`${props.id}-hint`}
        onChange={event => { props.onChoose(event.currentTarget.value) }}>
        {props.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      <p id={`${props.id}-hint`} className="dlcfg-hint">{props.hint}</p>
    </div>
  )
}

/** A staged enum control with segmented options. */
export function SegmentRow(props: ChoiceRowProps): ReactNode {
  return (
    <div className="dlcfg-control" id={props.id}>
      <RowHead {...props} />
      <SegmentedControl id={`${props.id}-ctl`} value={props.state.text} options={props.options}
        onChange={props.onChoose} label={props.label} disabled={props.disabled} className="dlcfg-segment" />
      <p className="dlcfg-hint">{props.hint}</p>
    </div>
  )
}

/** A staged boolean control: a switch with its override badge and reset. */
export function SwitchRow(props: RowProps & { readonly onChoose: (next: boolean) => void }): ReactNode {
  return (
    <div className="dlcfg-control" id={props.id}>
      <RowHead {...props} />
      <Switch checked={props.state.text === 'true'} onChange={props.onChoose} label={props.label} disabled={props.disabled} className="dlcfg-switch" />
      <p className="dlcfg-hint">{props.hint}</p>
    </div>
  )
}

/**
 * Render the card's one-liner or its settings form, as the Plugins page asks.
 * @param props - the view asked for, locale copy, the snapshot, and the form actions.
 * @returns the one-liner, or the form.
 */
export function DeciLoopConfigCard(props: DeciLoopConfigCardProps): ReactNode {
  const { t } = props
  const state = props.useDeciloopConfig(snapshot => snapshot)
  if (props.view === 'summary') return t('settings.summary')
  const disabled = !state.writable || state.saving
  const kind = state.fields.interface.text
  const follow = kind === 'follow'
  const effective = state.effective
  // A blank fixed-interface field shows the value it resolves to, so the form never reads as empty.
  const filled = (field: 'endpoint' | 'model'): string =>
    state.fields[field].text !== '' ? state.fields[field].text : effective[field]
  const interfaceHint = follow
    ? t('settings.interfaceFollowHint', { route: effective.matched ? effective.route : t('settings.interfaceFollowUnsettled') })
    : t('settings.interfaceHint')
  const endpointHint = kind === 'chat_completions'
    ? t('settings.endpointChatCompletionsHint')
    : kind === 'responses' ? t('settings.endpointResponsesHint') : t('settings.endpointHint')
  const modelHint = kind === 'systemone' ? t('settings.modelHint') : t('settings.modelRemoteHint')
  const reload = t('settings.reloadHint')
  // One staged value field with this card's labels and actions; called, not mounted, per field.
  const valueField = (field: DeciLoopConfigField, id: string, label: string, hint: string, numeric = false, invalidLabel = t('settings.reset'), text = state.fields[field].text): ReactNode => (
    <SettingsValueField id={id} label={label} hint={hint}
      overriddenLabel={t('settings.overridden')} resetLabel={t('settings.reset')}
      invalidLabel={invalidLabel} disabled={disabled} numeric={numeric}
      {...state.fields[field]} text={text}
      onEdit={next => { props.edit(field, next) }} onReset={() => { props.resetField(field) }} />
  )
  const thresholdField = (field: keyof typeof DEFAULT_THRESHOLDS, id: string, label: string, hint: string): ReactNode =>
    valueField(field, id, label, `${hint} ${t('settings.thresholdDefault', { value: DEFAULT_THRESHOLDS[field] })} ${reload}`,
      false, t('settings.thresholdInvalid'))
  return (
    <>
      <style>{CONFIG_CSS}</style>
      <SettingsForm labels={formLabels(t)} state={state} onSave={props.save} onDiscard={props.discard}>
        <div className="dlcfg">
          <section className="dlcfg-section" aria-labelledby="dlcfg-model">
            <h4 id="dlcfg-model" className="dlcfg-title">{t('settings.modelSection')}</h4>
            <div className="dlcfg-fields">
              <SelectRow id="dlcfg-interface" label={t('settings.interface')} hint={interfaceHint}
                disabled={disabled} state={state.fields.interface}
                overriddenLabel={t('settings.overridden')} resetLabel={t('settings.reset')}
                options={[
                  { value: 'follow', label: t('settings.interfaceFollow') },
                  { value: 'systemone', label: t('settings.interfaceSystemone') },
                  { value: 'chat_completions', label: t('settings.interfaceChatCompletions') },
                  { value: 'responses', label: t('settings.interfaceResponses') },
                ]}
                onChoose={value => { props.edit('interface', value) }} onReset={() => { props.resetField('interface') }} />
              {follow
                ? <p className="dlcfg-hint">{t('settings.followHint')}</p>
                : (
                  <>
                    {valueField('endpoint', 'dlcfg-endpoint', t('settings.endpoint'), endpointHint, false, t('settings.reset'), filled('endpoint'))}
                    {valueField('model', 'dlcfg-model-field', t('settings.model'), modelHint, false, t('settings.reset'), filled('model'))}
                  </>
                )}
            </div>
          </section>
          {!follow && (
            <section className="dlcfg-section" aria-labelledby="dlcfg-key">
              <h4 id="dlcfg-key" className="dlcfg-title">{t('settings.keySection')}</h4>
              <div className="dlcfg-fields">
                <SettingsSecretField id="dlcfg-key" label={t('settings.apiKey')}
                  hint={t('settings.keyHint', { ref: state.key.ref })}
                  // The credentials domain is a separate store with its own refusals, so the
                  // settings document's writability does not disable this control; the key's
                  // own writability does, and so does a save in flight.
                  disabled={!state.key.writable || state.saving}
                  text={state.key.text !== '' ? state.key.text : state.key.configured ? KEY_MASK : ''}
                  configured={state.key.configured}
                  stateLabel={state.key.configured ? t('settings.apiKeySet') : t('settings.apiKeyUnset')}
                  onEdit={text => { props.edit('apiKey', text) }} />
                {state.credentialFailed && (
                  <p className="dlcfg-notice" role="status">
                    <span>{t('settings.credentialFailed')}</span>
                    <button type="button" className="dlcfg-retry" disabled={state.saving} onClick={props.retryCredential}>
                      {t('settings.retry')}
                    </button>
                  </p>
                )}
              </div>
            </section>
          )}
          <section className="dlcfg-section" aria-labelledby="dlcfg-behavior">
            <h4 id="dlcfg-behavior" className="dlcfg-title">{t('settings.behaviorSection')}</h4>
            <div className="dlcfg-fields">
              <p className="dlcfg-groupTitle">{t('settings.behaviorGroupRouting')}</p>
              <SegmentRow id="dlcfg-mode" label={t('settings.mode')} hint={`${t('settings.modeHint')} ${reload}`}
                disabled={disabled} state={state.fields.mode}
                overriddenLabel={t('settings.overridden')} resetLabel={t('settings.reset')}
                options={[{ value: 'adaptive', label: t('settings.modeAdaptive') }, { value: 'turn', label: t('settings.modeTurn') }]}
                onChoose={value => { props.edit('mode', value) }} onReset={() => { props.resetField('mode') }} />
              <SegmentRow id="dlcfg-tool-surface" label={t('settings.toolSurface')} hint={`${t('settings.toolSurfaceHint')} ${reload}`}
                disabled={disabled} state={state.fields['tools.surface']}
                overriddenLabel={t('settings.overridden')} resetLabel={t('settings.reset')}
                options={[{ value: 'cache', label: t('settings.toolSurfaceCache') }, { value: 'filter', label: t('settings.toolSurfaceFilter') }]}
                onChoose={value => { props.edit('tools.surface', value) }} onReset={() => { props.resetField('tools.surface') }} />
              <SwitchRow id="dlcfg-askrisk" label={t('settings.askRisk')} hint={`${t('settings.askRiskHint')} ${reload}`}
                disabled={disabled} state={state.fields.askRisk}
                overriddenLabel={t('settings.overridden')} resetLabel={t('settings.reset')}
                onChoose={next => { props.edit('askRisk', String(next)) }} onReset={() => { props.resetField('askRisk') }} />
            </div>
            <div className="dlcfg-group">
              <p className="dlcfg-groupTitle">{t('settings.behaviorGroupTools')}</p>
              {thresholdField('tools.keepAt', 'dlcfg-keepat', t('settings.keepAt'), t('settings.keepAtHint'))}
              {thresholdField('tools.revealAt', 'dlcfg-revealat', t('settings.revealAt'), t('settings.revealAtHint'))}
              {valueField('tools.maxQuestions', 'dlcfg-maxquestions', t('settings.maxQuestions'), reload, true)}
            </div>
            <div className="dlcfg-group">
              <p className="dlcfg-groupTitle">{t('settings.behaviorGroupCapabilities')}</p>
              <SwitchRow id="dlcfg-skills" label={t('settings.skillsEnabled')} hint={`${t('settings.skillsEnabledHint')} ${reload}`}
                disabled={disabled} state={state.fields['skills.enabled']}
                overriddenLabel={t('settings.overridden')} resetLabel={t('settings.reset')}
                onChoose={next => { props.edit('skills.enabled', String(next)) }} onReset={() => { props.resetField('skills.enabled') }} />
              {thresholdField('skills.minProbability', 'dlcfg-skills-min', t('settings.skillsMinProbability'), t('settings.skillsMinProbabilityHint'))}
              {valueField('skills.maxCandidates', 'dlcfg-skills-max', t('settings.skillsMaxCandidates'), reload, true)}
              <SwitchRow id="dlcfg-mcp" label={t('settings.mcpEnabled')} hint={`${t('settings.mcpEnabledHint')} ${reload}`}
                disabled={disabled} state={state.fields['mcp.enabled']}
                overriddenLabel={t('settings.overridden')} resetLabel={t('settings.reset')}
                onChoose={next => { props.edit('mcp.enabled', String(next)) }} onReset={() => { props.resetField('mcp.enabled') }} />
              {thresholdField('mcp.minProbability', 'dlcfg-mcp-min', t('settings.mcpMinProbability'), t('settings.mcpMinProbabilityHint'))}
            </div>
          </section>
          <section className="dlcfg-section" aria-labelledby="dlcfg-limits">
            <h4 id="dlcfg-limits" className="dlcfg-title">{t('settings.limitsSection')}</h4>
            <div className="dlcfg-fields">
              {valueField('timeoutMs', 'dlcfg-timeout', t('settings.timeoutMs'), t('settings.reloadHint'), true)}
              {valueField('maxAttempts', 'dlcfg-attempts', t('settings.maxAttempts'), t('settings.reloadHint'), true)}
              {valueField('maxConcurrent', 'dlcfg-concurrent', t('settings.maxConcurrent'), t('settings.reloadHint'), true)}
            </div>
          </section>
        </div>
      </SettingsForm>
    </>
  )
}
