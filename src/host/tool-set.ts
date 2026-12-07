/**
 * The step's admitted tool set, as DSH 0.2.2 exposes it. A step owns one
 * `ResolvedToolSet`; DeciLoop narrows it to the entries the decision kept.
 * @module deciloop/host/tool-set
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type { ResolvedToolSet, ToolDefinition } from '@deepseek-ai/dsh-tools'

/** One step's admitted registrations. */
export type ToolSet = ResolvedToolSet

/** Entries this step admitted, in registration order. */
export function declarationsOf(set: ToolSet, agent: Agent): readonly ToolDefinition[] {
  return [...set.view(agent).values()]
}

/** Whether the step admitted an entry under this name. */
export function hasTool(set: ToolSet, agent: Agent, name: string): boolean {
  return set.view(agent).has(name)
}

/**
 * Wrap an admitted set with a kept-name filter. The wrapper shares the
 * original's lifetime, so disposing it closes the same admission.
 */
export function narrowToolSet(set: ToolSet, agent: Agent, keep: ReadonlySet<string> | undefined): ToolSet {
  if (keep === undefined) return set
  const admitted = set.view(agent)
  return Object.freeze({
    dispose: () => set.dispose(),
    view: (scope: ScopeKey | undefined): ReadonlyMap<string, ToolDefinition> => {
      if (scope !== agent) return new Map()
      const visible = new Map<string, ToolDefinition>()
      for (const [name, definition] of admitted) {
        if (keep.has(name)) visible.set(name, definition)
      }
      return visible
    },
  })
}