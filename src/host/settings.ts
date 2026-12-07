/**
 * Resolved configuration: what the plugin's Config says once defaults are applied.
 * @module deciloop/host/settings
 */

import { DEFAULT_THRESHOLDS } from '../shared/thresholds.ts';
import type { StateBudget } from './state.ts';

/** How the tool set of the following steps is chosen. */
export interface ToolPolicy {
  /** Cache-aware routing, or per-turn filtering on all model routes. */
  readonly surface: 'cache' | 'filter';
  /** A tool stays in the tool list when the decision model gives it at least this probability of being needed. */
  readonly keepAt: number;
  /** A step-boundary decision selects or restores a tool from this probability. */
  readonly revealAt: number;
  /** Tools scored per decision at most, in catalog order; the service answers 64 questions per request. */
  readonly maxQuestions: number;
}

/** Whether skills are preloaded. */
export interface SkillPolicy {
  readonly enabled: boolean;
  /** A skill is preloaded when the decision model gives it at least this probability. */
  readonly minProbability: number;
  /** Skills offered to the decision model at most, in catalog order. */
  readonly maxCandidates: number;
}

/** Whether MCP servers are chosen per turn. */
export interface McpPolicy {
  readonly enabled: boolean;
  /** A server stays in the tool list when the decision model gives it at least this probability. */
  readonly minProbability: number;
}

/** Bounds on the state sent for each decision. */
export interface StatePolicy extends StateBudget {
  /** Hard cap on the serialized state; the conversation tail shrinks to fit. */
  readonly maxChars: number;
  /** Length of each tool or skill description offered to the decision model. */
  readonly descriptionChars: number;
}

/** The configuration with defaults applied. */
export interface Settings {
  readonly enabled: boolean;
  /** `adaptive` considers fresh tool evidence; `turn` decides once per human input. */
  readonly mode: 'turn' | 'adaptive';
  readonly tools: ToolPolicy;
  readonly skills: SkillPolicy;
  readonly mcp: McpPolicy;
  /** Ask how consequential the requested work is. */
  readonly askRisk: boolean;
  readonly state: StatePolicy;
}

/**
 * Tools a decision never hides — fixed, not configurable: the model must
 * always be able to ask, exit plan mode, load a skill, and collect work it
 * started.
 */
export const PROTECTED_TOOLS: readonly string[] = [
  'ask_user_question',
  'exit_plan_mode',
  'skill',
  'todo_write',
  'wait_agent',
  'send_message',
  // The job reader travels with its discovery tool: a protected job_output
  // over a hidden job_list leaves the model no source of ids but guessing.
  'job_output',
  'job_list',
]

/** Fixed model-facing dispatcher for the native registry. */
export { TOOL_ROUTER_NAME } from '../shared/contract.ts'

/** The PTC program entry; the registry refuses to restrict it and programs call the other tools through it. */
export const UNRESTRICTABLE_TOOLS: readonly string[] = ['run_code']

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  mode: 'adaptive',
  tools: {
    surface: 'cache', keepAt: DEFAULT_THRESHOLDS['tools.keepAt'], revealAt: DEFAULT_THRESHOLDS['tools.revealAt'], maxQuestions: 48,
  },
  skills: { enabled: true, minProbability: DEFAULT_THRESHOLDS['skills.minProbability'], maxCandidates: 40 },
  mcp: { enabled: true, minProbability: DEFAULT_THRESHOLDS['mcp.minProbability'] },
  askRisk: true,
  state: { taskChars: 1500, itemChars: 500, recentItems: 12, recentChars: 7000, maxChars: 20000, descriptionChars: 200 },
}

/** Clamp a number into a range. */
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Largest state a step-boundary decision sends. */
export const FOCUS_MAX_CHARS = 6000;

/**
 * Bounds for a step-boundary decision, which follows what the last tool results changed; a short tail of the conversation is enough.
 * @param policy - the configured bounds.
 * @returns bounds no wider than the configured ones.
 */
export function focusBudget(policy: StatePolicy): StateBudget {
  return {
    taskChars: Math.min(policy.taskChars, 800),
    itemChars: policy.itemChars,
    recentItems: Math.min(policy.recentItems, 6),
    recentChars: Math.min(policy.recentChars, 3000),
  };
}

/** The configuration before defaults are applied; every field is optional, those of nested objects included. */
export interface SettingsInput {
  enabled?: boolean;
  mode?: Settings['mode'];
  /** Live callers pass a key whose reference read `undefined`; the field then re-inherits its default. */
  tools?: { readonly [K in keyof ToolPolicy]?: ToolPolicy[K] | undefined };
  skills?: { readonly [K in keyof SkillPolicy]?: SkillPolicy[K] | undefined };
  mcp?: { readonly [K in keyof McpPolicy]?: McpPolicy[K] | undefined };
  askRisk?: boolean;
  state?: { readonly [K in keyof StatePolicy]?: StatePolicy[K] | undefined };
}

/** Apply defaults and bounds to a partially specified settings object. */
export function resolveSettings(input: SettingsInput = {}): Settings {
  // Field-wise fallbacks, not object spreads: a live caller passes keys whose
  // volatile references may read `undefined`, and spreading one would erase the
  // default instead of letting the field re-inherit it.
  const merged: Settings = {
    enabled: input.enabled ?? DEFAULT_SETTINGS.enabled,
    mode: input.mode ?? DEFAULT_SETTINGS.mode,
    askRisk: input.askRisk ?? DEFAULT_SETTINGS.askRisk,
    tools: {
      surface: input.tools?.surface ?? DEFAULT_SETTINGS.tools.surface,
      keepAt: input.tools?.keepAt ?? DEFAULT_SETTINGS.tools.keepAt,
      revealAt: input.tools?.revealAt ?? DEFAULT_SETTINGS.tools.revealAt,
      maxQuestions: input.tools?.maxQuestions ?? DEFAULT_SETTINGS.tools.maxQuestions,
    },
    skills: {
      enabled: input.skills?.enabled ?? DEFAULT_SETTINGS.skills.enabled,
      minProbability: input.skills?.minProbability ?? DEFAULT_SETTINGS.skills.minProbability,
      maxCandidates: input.skills?.maxCandidates ?? DEFAULT_SETTINGS.skills.maxCandidates,
    },
    mcp: {
      enabled: input.mcp?.enabled ?? DEFAULT_SETTINGS.mcp.enabled,
      minProbability: input.mcp?.minProbability ?? DEFAULT_SETTINGS.mcp.minProbability,
    },
    state: {
      taskChars: input.state?.taskChars ?? DEFAULT_SETTINGS.state.taskChars,
      itemChars: input.state?.itemChars ?? DEFAULT_SETTINGS.state.itemChars,
      recentItems: input.state?.recentItems ?? DEFAULT_SETTINGS.state.recentItems,
      recentChars: input.state?.recentChars ?? DEFAULT_SETTINGS.state.recentChars,
      maxChars: input.state?.maxChars ?? DEFAULT_SETTINGS.state.maxChars,
      descriptionChars: input.state?.descriptionChars ?? DEFAULT_SETTINGS.state.descriptionChars,
    },
  }
  return {
    ...merged,
    tools: {
      ...merged.tools,
      keepAt: clamp(merged.tools.keepAt, 0, 1),
      revealAt: clamp(merged.tools.revealAt, 0, 1),
      maxQuestions: clamp(Math.trunc(merged.tools.maxQuestions), 1, 56),
    },
    skills: {
      ...merged.skills,
      minProbability: clamp(merged.skills.minProbability, 0, 1),
      maxCandidates: clamp(Math.trunc(merged.skills.maxCandidates), 1, 200),
    },
    mcp: { ...merged.mcp, minProbability: clamp(merged.mcp.minProbability, 0, 1) },
    state: {
      ...merged.state,
      taskChars: clamp(Math.trunc(merged.state.taskChars), 200, 8000),
      itemChars: clamp(Math.trunc(merged.state.itemChars), 100, 2000),
      recentItems: clamp(Math.trunc(merged.state.recentItems), 0, 40),
      recentChars: clamp(Math.trunc(merged.state.recentChars), 0, 60000),
      maxChars: clamp(Math.trunc(merged.state.maxChars), 2000, 120000),
      descriptionChars: clamp(Math.trunc(merged.state.descriptionChars), 40, 1000),
    },
  }
}
