/**
 * A compact JSON inspector for one decision exchange: pretty-printed,
 * token-colored, and scrollable, the same reading the Harness trajectory
 * gives a record's raw payload.
 * @module deciloop/client/json
 */

import type { ReactElement, ReactNode } from 'react'

/** Tokens of a pretty-printed JSON document: strings, numbers, literals. */
const TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|\b(?:true|false)\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g

/**
 * JSON as the reader sees it: two-space indentation, one value per line.
 * @param value - any JSON-serializable value.
 * @returns the formatted document, or `null` when the value has no JSON form.
 */
export function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? 'null'
  } catch {
    return String(value)
  }
}

/**
 * Color the tokens of a pretty-printed document without changing its text.
 * @param text - a pretty-printed JSON document.
 * @returns the same text as React nodes, with typed spans.
 */
function highlight(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  let cursor = 0
  for (const match of text.matchAll(TOKEN)) {
    const index = match.index ?? 0
    if (index > cursor) nodes.push(text.slice(cursor, index))
    const raw = match[0]
    const quoted = match[1]
    const colon = match[2]
    if (quoted !== undefined) {
      nodes.push(<span key={index} className={colon === undefined ? 'dlv-jsonString' : 'dlv-jsonKey'}>{quoted}</span>)
      if (colon !== undefined) nodes.push(colon)
    } else if (raw === 'true' || raw === 'false') {
      nodes.push(<span key={index} className="dlv-jsonBoolean">{raw}</span>)
    } else if (raw === 'null') {
      nodes.push(<span key={index} className="dlv-jsonNull">{raw}</span>)
    } else {
      nodes.push(<span key={index} className="dlv-jsonNumber">{raw}</span>)
    }
    cursor = index + raw.length
  }
  if (cursor < text.length) nodes.push(text.slice(cursor))
  return nodes
}

/**
 * One pretty-printed JSON document inside a scrollable code block.
 * @param data - the value to show.
 * @param label - accessible name, such as “Sent JSON”.
 * @returns the formatted block.
 */
export function JsonCode({ data, label }: { readonly data: unknown; readonly label: string }): ReactElement {
  return <pre className="dlv-json" aria-label={label}>{highlight(prettyJson(data))}</pre>
}