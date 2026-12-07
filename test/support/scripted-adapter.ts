/**
 * A scripted model adapter for integration tests: each model call consumes the
 * next list of stream chunks and records the request it answered.
 *
 * @module deciloop/test-support/scripted-adapter
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk, ToolCallId, ToolUpdate } from '@deepseek-ai/dsh-llm'

/** A stream that answers with text and ends the turn. */
export function textResponse(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

/** One requested call of a tool-call stream. */
export interface ScriptedCall {
  readonly id: string;
  readonly name: string;
  readonly args?: object;
}

/** A stream that requests the given calls, in order. */
export function toolCallResponse(calls: readonly ScriptedCall[]): StreamChunk[] {
  const chunks: StreamChunk[] = []
  calls.forEach((call, index) => {
    const callId = brandString<ToolCallId>(call.id)
    const args = JSON.stringify(call.args ?? {})
    chunks.push(
      { type: 'block-start', index, blockType: 'tool-call' },
      { type: 'tool-call-delta', index, id: callId, name: call.name, argumentsDelta: args },
      { type: 'block-end', index, block: { type: 'tool-call', id: callId, name: call.name, arguments: args } },
    )
  })
  chunks.push({ type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }, { type: 'finish', reason: { kind: 'tool-calls' } })
  return chunks
}

/** A model that answers from a script and remembers every request. */
/** One model step's chunks. */
type Step = readonly StreamChunk[];

/** A model that answers from a script and remembers every request. */
export class ScriptedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = [];
  readonly #script: Step[];

  constructor(script: readonly Step[], private readonly toolUpdate?: ToolUpdate) {
    super()
    this.#script = [...script]
  }

  enqueue(...steps: Step[]): void {
    this.#script.push(...steps)
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, toolUpdate: this.toolUpdate })
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const chunks = this.#script.shift()
    if (chunks === undefined) throw new Error('ScriptedAdapter: script exhausted')
    for (const chunk of chunks) {
      options.signal?.throwIfAborted()
      yield chunk
    }
  }

  /** Names of the tools each model call saw, in call order. */
  get toolLists(): readonly (readonly string[])[] {
    return this.requests.map(request => (request.tools ?? []).map(tool => tool.name))
  }
}
