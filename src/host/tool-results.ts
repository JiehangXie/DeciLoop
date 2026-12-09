import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import { TOOL_ROUTER_NAME } from './settings.ts'

const RESULT_RECORD = 'plugin:deciloop/tool-result'
const PAGE_CHARS = 6000

declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    [RESULT_RECORD]: { text: string }
  }
}

const resultSchema = z.object({ text: z.string() })
const resultsSchema = z.record(z.string(), resultSchema)
type ArchivedResults = z.infer<typeof resultsSchema>
export type ToolResults = ProjectionHandle<ArchivedResults>

export const toolResultsProjection = {
  key: 'deciloop-tool-results',
  stateSchema: resultsSchema,
  stateVersion: 1,
  init: () => ({}),
  apply(state, event) {
    const record = pluginRecordOf(event)
    if (record?.type !== RESULT_RECORD) return state
    const result = resultSchema.safeParse(record.data)
    return result.success ? { ...state, [event.seq]: result.data } : state
  },
} satisfies ProjectionDefinition<'deciloop-tool-results', ArchivedResults>

/** Fix the model's projection before the result first enters request history. */
export function compactToolResult(agent: Agent, content: readonly ContentBlock[]): ContentBlock[] | undefined {
  if (!content.every(block => block.type === 'text') || content.some(block => Object.keys(block).length !== 2)) return undefined
  const text = content.map(block => block.text).join('\n')
  if (text.length <= PAGE_CHARS) return undefined
  const ref = appendPluginRecord(agent.session, RESULT_RECORD, { text })
  return [{
    type: 'text',
    text: `${text.slice(0, 4000)}\n\n[${text.length} characters. Full result: ${TOOL_ROUTER_NAME} with operation "read_result", result_ref ${ref}.]\n\n${text.slice(-1500)}`,
  }]
}

/** Read a page from this session's archived result without rerunning the tool. */
export function readToolResult(results: ToolResults, agent: Agent, ref: number, offset: number): string | undefined {
  if (!Number.isSafeInteger(ref) || ref < 1) return undefined
  const result = results.stateOf(agent.session)[ref]
  if (result === undefined) return undefined
  const { text } = result
  const end = Math.min(text.length, offset + PAGE_CHARS)
  const next = end < text.length ? ` Next offset: ${end}.` : ''
  return `[Result ${ref}, offset ${offset}, ${text.length} characters total.${next}]\n${text.slice(offset, end)}`
}
