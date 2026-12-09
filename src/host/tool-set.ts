/**
 * The step's declared tool set, as DSH 0.2.3 exposes it. A step owns one
 * `ToolStep`; DeciLoop narrows it to the entries the decision kept.
 * @module deciloop/host/tool-set
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'

/** One step's declared entries. */
export type ToolSet = ToolStep

/**
 * `ToolStep`'s constructor is private in its declarations because upstream only
 * builds one from a registry snapshot. DeciLoop builds the narrowed step from
 * the entries that snapshot just admitted, so it names that runtime shape once.
 */
const Step = ToolStep as unknown as new (agent: Agent, declarations: readonly ToolDefinition[]) => ToolStep

/** Entries this step declared, in registration order. */
export function declarationsOf(set: ToolSet, agent: Agent): readonly ToolDefinition[] {
  return set.agent === agent ? set.declarations : []
}

/** Whether the step declared an entry under this name. */
export function hasTool(set: ToolSet, agent: Agent, name: string): boolean {
  return set.agent === agent && set.declarations.some(tool => tool.name === name)
}

/** Build a step that declares only the kept names, preserving definition identity. */
export function narrowToolSet(set: ToolSet, agent: Agent, keep: ReadonlySet<string> | undefined): ToolSet {
  if (keep === undefined) return set
  return new Step(agent, set.declarations.filter(tool => keep.has(tool.name)))
}