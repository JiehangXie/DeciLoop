/**
 * The parts every DeciLoop surface is drawn from: relevance bars with their
 * threshold mark, level gauges, chips, tool tags, and the icons they carry.
 * @module deciloop/client/parts
 */

import type { CSSProperties, ReactElement, ReactNode } from 'react'
import { percent } from './format.ts'
import { PARTS_CSS } from './styles.ts'

/** A color role; each maps to one host theme token. */
export type Tone = 'accent' | 'success' | 'neutral' | 'warn' | 'danger'

const TONE: Record<Tone, string> = {
  accent: 'var(--dsw-alias-state-business-primary)',
  success: 'var(--dsw-alias-state-success-primary)',
  neutral: 'var(--dsw-alias-label-tertiary)',
  warn: 'var(--dsw-alias-state-warn-primary)',
  danger: 'var(--dsw-alias-state-error-primary)',
}

/** A custom property that carries a tone down to the stylesheet. */
function toneStyle(tone: Tone): CSSProperties {
  return { '--dl-tone': TONE[tone] } as CSSProperties
}

/** The icons the surfaces draw, named by what they stand for. */
export type IconName =
  | 'fork' | 'funnel' | 'eye' | 'book' | 'plug' | 'route' | 'minus' | 'alert' | 'pin' | 'check' | 'server' | 'chevron' | 'bolt'

const ICONS: Record<IconName, ReactNode> = {
  fork: (<><path d="M2.5 8h3.5" /><path d="M6 8c2.6 0 2.6-4.5 5.2-4.5h2.3" /><path d="M6 8c2.6 0 2.6 4.5 5.2 4.5h2.3" /><path d="M6 8h7.5" /></>),
  funnel: <path d="M2.5 3h11l-4.2 5v4.2l-2.6 1.3V8z" />,
  eye: (<><path d="M1.8 8s2.2-4 6.2-4 6.2 4 6.2 4-2.2 4-6.2 4-6.2-4-6.2-4z" /><circle cx="8" cy="8" r="1.8" /></>),
  book: <path d="M8 4.6c-.6-.9-1.7-1.4-3.2-1.4H3v9.3h1.8c1.5 0 2.6.5 3.2 1.4.6-.9 1.7-1.4 3.2-1.4H13V3.2h-1.8c-1.5 0-2.6.5-3.2 1.4zM8 4.6v9.3" />,
  plug: (<><path d="M5.5 2.5v3M10.5 2.5v3" /><path d="M4 5.5h8v2.2a4 4 0 0 1-8 0zM8 11.7v2" /></>),
  route: (<><path d="M2.5 12.5h6a3 3 0 0 0 0-6h-1a3 3 0 0 1 0-6h3.5" /><path d="M9 2.5l2.2 2L9 6.5" /></>),
  minus: <path d="M3.5 8h9" />,
  alert: (<><path d="M8 2.5 14.2 13H1.8z" /><path d="M8 6.6v3M8 11.4v.1" /></>),
  pin: <path d="M9.5 2.5l4 4-2.2.7-2.1 2.1.3 2.6-1.4 1.4-5.4-5.4 1.4-1.4 2.6.3 2.1-2.1z" />,
  check: <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />,
  server: (<><rect x="2.5" y="3" width="11" height="4" rx="1" /><rect x="2.5" y="9" width="11" height="4" rx="1" /><path d="M5 5h.01M5 11h.01" /></>),
  chevron: <path d="M4.5 6.5 8 10l3.5-3.5" />,
  bolt: <path d="M9 1.8 3.5 9h3.6l-.6 5.2L13 9.2H9.2z" />,
}

/** One line icon in the current text color. */
export function Icon({ name }: { name: IconName }): ReactElement {
  return (
    <svg className="dl-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  )
}

/** The stylesheet text of these parts, mounted by each surface that draws them. */
export function PartStyles(): ReactElement {
  return <style>{PARTS_CSS}</style>
}

/** A probability bar. */
export function Bar({ value, tone = 'accent', dim = false }: {
  readonly value: number;
  readonly tone?: Tone;
  readonly dim?: boolean;
}): ReactElement {
  return (
    <span className="dl-bar" style={toneStyle(tone)}>
      <i data-dim={dim ? 'true' : 'false'} style={{ width: percent(value) }} />
    </span>
  )
}

/** One scored line of a list. */
export interface RowItem {
  readonly name: string;
  readonly value: number;
  /** The option that means "nothing of this kind"; drawn in plain italics. */
  readonly none?: boolean;
  /** An MCP server rather than a tool or a skill. */
  readonly server?: boolean;
  /** Text after the percentage; a choice row carries it in place of its check mark. */
  readonly status?: string;
  readonly statusTone?: Tone;
  readonly dim?: boolean;
  /** The option the answer settled on. */
  readonly picked?: boolean;
  /** The tool or server the decision put in reach; drawn as the row the eye lands on first. */
  readonly selected?: boolean;
}

/** The two list shapes: relevance ends in a status word, a choice in a check mark unless its item carries one. */
export type RowKind = 'relevance' | 'choice'

/** Scored lines, each a name, a bar, a percentage, and a status or a check mark. */
export function Rows({ items, kind, toneOf, header }: {
  readonly items: readonly RowItem[];
  readonly kind: RowKind;
  readonly toneOf?: (item: RowItem) => Tone;
  readonly header?: readonly [string, string, string, string];
}): ReactElement {
  return (
    <>
      {header === undefined ? null : (
        <div className="dl-rowsHead" aria-hidden="true">
          <span>{header[0]}</span>
          <span>{header[1]}</span>
          <span>{header[2]}</span>
          <span>{header[3]}</span>
        </div>
      )}
      <ul className="dl-rows">
        {items.map(item => {
          const isDim = item.dim === true || (kind === 'choice' && item.picked !== true && item.none === true)
          const isSelected = item.selected === true || (kind === 'choice' && item.picked === true)
          const rowTone = item.statusTone !== undefined && item.statusTone !== 'neutral'
            ? item.statusTone
            : toneOf?.(item) ?? 'accent'
          return (
            <li key={`${item.server === true ? 'server' : 'item'}:${item.name}`} className="dl-row" data-kind={kind} data-dim={isDim ? 'true' : 'false'} data-selected={isSelected ? 'true' : 'false'}>
              <span className="dl-name" data-none={item.none === true ? 'true' : 'false'} data-picked={item.picked === true ? 'true' : 'false'} title={item.name}>
                {isSelected ? <span className="dl-pickMark" aria-hidden="true" /> : null}
                {item.server === true ? <Icon name="server" /> : null}
                {item.name}
              </span>
              <Bar value={item.value} tone={rowTone} dim={isDim} />
              <span className="dl-pct">{percent(item.value)}</span>
              {kind === 'relevance' || item.status !== undefined
                ? <span className="dl-status" data-tone={item.statusTone ?? 'neutral'}>{item.status ?? ''}</span>
                : <span className="dl-status">{item.picked === true ? <Icon name="check" /> : null}</span>}
            </li>
          )
        })}
      </ul>
    </>
  )
}

/** A level gauge: filled segments up to the nearest level, a knob at the exact score. */
export function Gauge({ levels, position, toneOfLevel, labels, compact = false, label }: {
  readonly levels: number;
  /** The score as a share of the way from the first level to the last. */
  readonly position: number;
  readonly toneOfLevel: (index: number) => Tone;
  /** Level names in order; shown as tooltips and highlighted step index. */
  readonly labels: readonly string[];
  readonly compact?: boolean;
  readonly label: string;
}): ReactElement {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(position) ? position : 0))
  const nearest = Math.round(clamped * (levels - 1))
  return (
    <div className="dl-gauge" role="img" aria-label={label}>
      <div className="dl-segs" aria-hidden="true">
        {Array.from({ length: levels }, (_, index) => (
          <span
            key={index}
            className="dl-seg"
            title={labels[index]}
            data-on={index < nearest ? 'true' : 'false'}
            data-tip={index === nearest ? 'true' : 'false'}
            style={toneStyle(toneOfLevel(index))}
          />
        ))}
      </div>
      {compact ? null : (
        <div className="dl-scale" aria-hidden="true">
          {labels.map((name, index) => (
            <span key={index} title={name} data-active={index === nearest ? 'true' : 'false'}>
              {`L${index}`}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

/** One outcome of a decision, as a small labeled tag. */
export function Chip({ icon, tone = 'neutral', children }: { readonly icon?: IconName; readonly tone?: Tone; readonly children: ReactNode }): ReactElement {
  return (
    <span className="dl-chip" data-tone={tone}>
      {icon === undefined ? null : <Icon name={icon} />}
      <span>{children}</span>
    </span>
  )
}

/** A tool or server name; its color says whether the decision kept it in reach. */
export function ToolTag({ name, state }: {
  readonly name: string;
  readonly state: 'kept' | 'revealed' | 'hidden';
}): ReactElement {
  return (
    <span className="dl-tool" data-state={state} title={name}>
      {name}
    </span>
  )
}

/** A ring gauge: the share of a whole as a sweep, with the ratio inside it. */
export function Ring({ share, text, label, tone = 'accent' }: {
  /** The filled share, from 0 to 1. */
  readonly share: number;
  /** The ratio the middle shows, such as `3 / 6`. */
  readonly text: string;
  readonly label: string;
  readonly tone?: Tone;
}): ReactElement {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(share) ? share : 0))
  return (
    <span
      className="dl-ring"
      role="img"
      aria-label={label}
      data-tone={tone}
      style={{ '--dl-ring': `${clamped * 360}deg`, '--dl-tone': TONE[tone] } as CSSProperties}
    >
      <span className="dl-ringVal">{text}</span>
    </span>
  )
}

/** A stacked share bar: the part in reach, then the part hidden. */
export function Meter({ kept, total, className, label }: {
  readonly kept: number;
  readonly total: number;
  readonly className?: string;
  readonly label: string;
}): ReactElement | null {
  if (total <= 0) return null
  const share = Math.max(0, Math.min(1, kept / total))
  return (
    <span className={className === undefined ? 'dl-meter' : `dl-meter ${className}`} role="img" aria-label={label}>
      <i style={{ width: percent(share) }} />
      {share < 1 ? <i style={{ width: percent(1 - share) }} /> : null}
    </span>
  )
}

/** A status lamp that pulses while the agent runs. */
export function Lamp({ on, children }: { readonly on: boolean; readonly children?: ReactNode }): ReactElement {
  return (
    <span className="dl-live" data-on={on ? 'true' : 'false'}>
      <i aria-hidden="true" />
      {children}
    </span>
  )
}
