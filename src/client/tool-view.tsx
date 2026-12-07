/**
 * The conversation row of a `deciloop_tools` call. The router is one wire
 * tool, so the generic row would hide which plugin, MCP, or core tool the
 * model actually dispatched. This row keeps the wire entry and names the
 * target beside it: `deciloop_tools · web_search`.
 * @module deciloop/client/tool-view
 */

import { useState, type ReactElement } from 'react'
import { DisclosureRow, IconInspectOutlineRegular, IconLayersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { TOOL_ROUTER_NAME } from '../shared/contract.ts'
import { JsonCode } from './json.tsx'
import type { Translate } from './locales.ts'
import { PARTS_CSS, TOOL_VIEW_CSS } from './styles.ts'

/** Arguments of one router call; partial while the model streams them. */
interface RouterArgs {
  readonly operation?: unknown
  readonly name?: unknown
  readonly query?: unknown
  readonly need?: unknown
  readonly args?: unknown
}

/** One content block of a settled tool result. */
interface ResultBlock {
  readonly type: string
  readonly text?: string
}

/** A call still being prepared or streamed. */
interface OpenBlock {
  readonly phase: 'preparing' | 'start'
  readonly argsRaw?: string
  readonly args?: unknown
}

/** A settled tool result. */
interface SettledBlock {
  readonly kind: 'tool-result'
  readonly call?: { readonly argsRaw?: string } | null
  readonly content?: readonly ResultBlock[]
  readonly isError?: boolean
  readonly error?: { readonly name?: string; readonly code?: string }
}

type RouterBlock = OpenBlock | SettledBlock

/** Disclosure hook the Tool layer supplies; the local fallback keeps a direct render working. */
interface Disclosure {
  readonly expanded: boolean
  readonly setExpanded: (open: boolean) => void
  readonly toggle: () => void
}

/** Props the keyed `tool.call.toolview` entry receives from the Conversation. */
export interface DeciloopToolRowProps {
  readonly phase: 'preparing' | 'start' | 'result'
  readonly block?: RouterBlock | undefined
  readonly useDisclosure?: (() => Disclosure) | undefined
  readonly inspect?: (() => void) | undefined
  readonly t: Translate
}

/** A JSON object, or undefined for anything else. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** Read one optional string argument. */
function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Parse a call's raw arguments; partial JSON stays unreadable and yields none. */
function argsOf(raw: string): RouterArgs {
  if (raw.trim() === '') return {}
  try {
    return (JSON.parse(raw) as RouterArgs | null) ?? {}
  } catch {
    return {}
  }
}

/**
 * Name what the router is doing. A dispatched tool is the common case; the
 * discovery operations name themselves, and a list query carries its terms.
 * @param args - the router arguments read so far.
 * @returns the target shown after the wire tool name.
 */
function targetOf(args: RouterArgs): string {
  const operation = stringOf(args.operation)
  const name = stringOf(args.name)
  const query = stringOf(args.query).trim()
  const need = stringOf(args.need).trim()
  if (operation === 'call') return name === '' ? 'call' : name
  if (operation === 'describe') return name === '' ? 'describe' : `describe ${name}`
  if (operation === 'list') return query === '' ? 'list' : `list “${query}”`
  if (operation === 'request') return need === '' ? 'request' : `request “${need}”`
  if (operation === 'read_result') return 'read_result'
  return name === '' ? (operation === '' ? '…' : operation) : `${operation} ${name}`
}

/** Join the text of a settled result; non-text blocks stay as JSON. */
function outputOf(block: SettledBlock): string {
  const items = block.content ?? []
  return items.map(item => item.type === 'text' && item.text !== undefined ? item.text : JSON.stringify(item)).join('\n')
}

/** Local disclosure for a direct render outside the Tool layer. */
function useLocalDisclosure(): Disclosure {
  const [expanded, setExpanded] = useState(false)
  return { expanded, setExpanded, toggle: () => { setExpanded(value => !value) } }
}

/** The in-flow pill that opens the process inspector; 0.2.2 ships the icon but no component. */
function InspectButton({ label, onClick }: { readonly label: string; readonly onClick: () => void }): ReactElement {
  return (
    <button type="button" className="dlt-inspect" onClick={onClick}>
      <IconInspectOutlineRegular />
      {label}
    </button>
  )
}

/**
 * Render one router call with the target tool named beside the wire entry.
 * @param props - the call phase, its block, and the locale.
 * @returns the tool row.
 */
export function DeciloopToolRow(props: DeciloopToolRowProps): ReactElement {
  const useOpen = props.useDisclosure ?? useLocalDisclosure
  const { expanded, toggle } = useOpen()
  const { block, phase, t } = props
  const settled = block !== undefined && 'kind' in block
  const raw = settled ? block.call?.argsRaw ?? '' : block?.argsRaw ?? ''
  const args = argsOf(raw)
  const state = phase === 'preparing' ? 'preparing' : !settled ? 'running' : block.error?.code === 'interrupted' ? 'stopped' : block.isError === true ? 'error' : 'ok'
  const operation = stringOf(args.operation)
  const target = targetOf(args)
  const detailArgs = operation === 'call' && recordOf(args.args) !== undefined ? args.args : (raw.trim() === '' ? undefined : args)
  const output = settled ? outputOf(block) : ''
  const details = output === '' && settled && block.error !== undefined
    ? [block.error.name, block.error.code].filter(Boolean).join(': ')
    : output
  const expandable = detailArgs !== undefined || details !== '' || props.inspect !== undefined
  return (
    <div className="dlt-root" data-tool={TOOL_ROUTER_NAME} data-state={state} data-inspect-scope>
      <style>{PARTS_CSS}</style>
      <style>{TOOL_VIEW_CSS}</style>
      <DisclosureRow
        icon={<IconLayersOutlineRegular size={14} />}
        title={TOOL_ROUTER_NAME}
        open={expanded && expandable}
        expandable={expandable}
        onToggle={toggle}
        running={!settled}
        expandOnRowClick
        keepContentWhenOpen
        collapsedContent={(
          <span className="dlt-summary">
            <span className="dlt-sep" aria-hidden="true">·</span>
            <span className="dlt-target" title={target}>{target}</span>
            <span className="dlt-state" data-tone={state}>{t(`tool.${state}`)}</span>
          </span>
        )}
      >
        <div className="dlt-body">
          {detailArgs === undefined ? null : (
            <>
              <span className="dlt-label">{t('tool.arguments')}</span>
              <JsonCode data={detailArgs} label={t('tool.arguments')} />
            </>
          )}
          {details === '' ? null : (
            <>
              <span className="dlt-label">{t('tool.result')}</span>
              <pre className="dlt-output">{details}</pre>
            </>
          )}
          {props.inspect === undefined ? null : <InspectButton label={t('tool.inspect')} onClick={props.inspect} />}
        </div>
      </DisclosureRow>
    </div>
  )
}