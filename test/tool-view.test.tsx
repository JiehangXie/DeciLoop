/**
 * The conversation row of a router call: the wire tool plus the tool it
 * actually dispatched, in the same server-rendered shape the transcript uses.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { en, type Translate, type TranslateParams } from '../src/client/locales.ts'
import { DeciloopToolRow } from '../src/client/tool-view.tsx'

const t: Translate = (key, params: TranslateParams = {}) =>
  en[key].replace(/\{(\w+)\}/gu, (_match, name: string) => String(params[name] ?? `{${name}}`))

const closed = () => ({ expanded: false, setExpanded: () => {}, toggle: () => {} })
const open = () => ({ expanded: true, setExpanded: () => {}, toggle: () => {} })

/** Read server-rendered markup as its visible text, styles and tags dropped. */
function textOf(markup: string): string {
  return markup
    .replace(/<style[\s\S]*?<\/style>/gu, '')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/&quot;/gu, '"')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&amp;/gu, '&')
    .replace(/\s+/gu, ' ')
    .trim()
}

test('a routed call names the tool it dispatched beside the wire entry', () => {
  const markup = renderToStaticMarkup(<DeciloopToolRow
    phase="result"
    useDisclosure={closed}
    t={t}
    block={{
      kind: 'tool-result',
      call: { argsRaw: JSON.stringify({ operation: 'call', name: 'web_search', args: { queries: ['BTC'] } }) },
      content: [{ type: 'text', text: 'search results' }],
      isError: false,
    }}
  />)
  const text = textOf(markup)
  assert.match(text, /deciloop_tools · web_search/u)
  assert.match(text, /Done/u)
  // The collapsed row keeps the wire name and target apart from the operation.
  assert.doesNotMatch(text, /deciloop_tools · call/u)
})

test('the expanded row shows the target arguments and the result', () => {
  const markup = renderToStaticMarkup(<DeciloopToolRow
    phase="result"
    useDisclosure={open}
    t={t}
    block={{
      kind: 'tool-result',
      call: { argsRaw: JSON.stringify({ operation: 'call', name: 'web_fetch', args: { url: 'https://example.com' } }) },
      content: [{ type: 'text', text: 'page body' }],
      isError: false,
    }}
  />)
  const text = textOf(markup)
  assert.match(text, /Call arguments/u)
  assert.match(text, /"url"/u)
  assert.match(text, /Tool result/u)
  assert.match(text, /page body/u)
})

test('a capability request names the need it stated', () => {
  const markup = renderToStaticMarkup(<DeciloopToolRow
    phase="result"
    useDisclosure={closed}
    t={t}
    block={{
      kind: 'tool-result',
      call: { argsRaw: JSON.stringify({ operation: 'request', need: 'read PDF invoices' }) },
      content: [{ type: 'text', text: '{"requested":"read PDF invoices"}' }],
      isError: false,
    }}
  />)
  assert.match(textOf(markup), /deciloop_tools · request “read PDF invoices”/u)
})

test('discovery operations and failures name their own target and state', () => {
  const listing = renderToStaticMarkup(<DeciloopToolRow
    phase="start"
    useDisclosure={closed}
    t={t}
    block={{ phase: 'start', argsRaw: JSON.stringify({ operation: 'list', query: 'plugin' }) }}
  />)
  assert.match(textOf(listing), /deciloop_tools · list “plugin”/u)
  assert.match(textOf(listing), /Calling/u)

  const failed = renderToStaticMarkup(<DeciloopToolRow
    phase="result"
    useDisclosure={closed}
    t={t}
    block={{
      kind: 'tool-result',
      call: { argsRaw: JSON.stringify({ operation: 'call', name: 'bash', args: { command: 'exit 1' } }) },
      content: [{ type: 'text', text: 'command failed' }],
      isError: true,
      error: { name: 'ToolError', code: 'FAILED' },
    }}
  />)
  assert.match(textOf(failed), /deciloop_tools · bash/u)
  assert.match(textOf(failed), /Failed/u)
})