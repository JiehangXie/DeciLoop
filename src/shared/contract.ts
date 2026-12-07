/**
 * Decision records DeciLoop writes to the session log and the browser reads.
 *
 * Records replay from the session log through the DeciLoop projection.
 * @module deciloop/shared/contract
 */

/** What a question is about. Tool relevance is not a question record; see `relevance`. */
export type DecisionDomain = 'mcp' | 'skills' | 'risk' | 'progress';

/** How relevant the decision model judged one tool or MCP server. */
export interface ToolScore {
  /** Tool name, or MCP server name. */
  readonly name: string;
  readonly kind?: 'tool' | 'server';
  /** Probability the decision model gave to “the agent needs this”. */
  readonly pYes: number;
}

/** Which tools a decision scored. */
export type RelevanceScope =
  /** Every tool a decision could hide. */
  | 'all'
  /** Only the tools hidden at that moment. */
  | 'hidden';

/** The System One question types. */
export type QuestionType = 'choice' | 'noul' | 'score';

/** One option of a question with its probability. */
export interface OptionRecord {
  /** Option name as sent to the decision model. */
  readonly key: string;
  /** Display name; absent when the key reads well itself. */
  readonly label?: string;
  readonly probability: number;
}

/** One question and its answer. */
export interface QuestionRecord {
  /** Question name as sent. */
  readonly id: string;
  readonly domain: DecisionDomain;
  readonly type: QuestionType;
  /** Instructions as sent. */
  readonly instructions: string;
  /** The picked option; for a score, the level nearest the score; for a failed decision, null. */
  readonly picked: string | null;
  readonly confidence: number;
  readonly confidenceSource: 'service' | 'derived';
  /** Probability-weighted level index; scores only. */
  readonly score: number | null;
  /** The leading options by probability. */
  readonly options: readonly OptionRecord[];
  /** Probability mass of the options beyond `options`. */
  readonly tail: number;
}

/** What DeciLoop did with a decision. */
export type EffectKind =
  /** Kept the tools rated relevant and hid the rest. */
  | 'tools-kept'
  /** Made hidden tools visible again. */
  | 'tools-revealed'
  /** Tool suggestions for a route with stable leading declarations. */
  | 'tools-recommended'
  /** Loaded a skill's instructions into the conversation. */
  | 'skill-preloaded'
  /** Kept one MCP server's tools visible. */
  | 'mcp-activated'
  /** Asked the model to load an on-demand MCP server's tools. */
  | 'mcp-steered'
  /** The decision changed nothing. */
  | 'unchanged'
  /** The decision failed; the full tool set stays visible. */
  | 'failed';

/** One applied outcome. */
export interface EffectRecord {
  readonly kind: EffectKind;
  /** English description of the outcome. */
  readonly text: string;
  /** Tool, skill, or server names the outcome concerns. */
  readonly names: readonly string[];
}

/** The tool set in force after a decision. */
export interface ToolSetSnapshot {
  /** Tools the agent could see before DeciLoop narrowed them. */
  readonly total: number;
  readonly kept: readonly string[];
  readonly hidden: readonly string[];
  /** Tools the configuration never hides. */
  readonly pinned: readonly string[];
}

/** When a decision ran: at a turn's first step, or at a step boundary. */
export type DecisionKind = 'intent' | 'focus';

/**
 * What prompted a step-boundary decision. Absent on intent decisions and on
 * records written before requests existed; `request` means the main model
 * explicitly asked for a capability through the fixed router.
 */
export type DecisionTrigger = 'request';

/** The wire protocol that carried a decision. */
export type DecisionWire = 'systemone' | 'chat' | 'responses' | 'harness';

/** The JSON documents exchanged with the decision backend, kept for the audit view. */
export interface DecisionExchange {
  readonly wire: DecisionWire;
  /** The JSON document sent: the exact body, or the route call for the main model. */
  readonly request: unknown;
  /** The JSON document received; null when the attempt produced none. */
  readonly response: unknown | null;
}

/** One decision. */
export interface DecisionRecord {
  readonly v: 1;
  readonly id: string;
  readonly kind: DecisionKind;
  /** Present when the main model's explicit capability request triggered this decision. */
  readonly trigger?: DecisionTrigger;
  /** The capability need the main model stated, bounded; present with `trigger`. */
  readonly request?: string;
  readonly turn: number;
  readonly step: number;
  /** Session sequence number of the event carrying the record. */
  readonly seq: number;
  /** Session time of the event, in milliseconds. */
  readonly time: number;
  readonly elapsedMs: number;
  readonly attempts: number;
  readonly inputTokens: number | null;
  /** Decision backend prefix-cache reads, when reported. */
  readonly cacheReadTokens?: number;
  /** Tool routing used by this step. Absent on older records. */
  readonly toolRouting?: 'filter' | 'additions' | 'advice' | 'router';
  readonly model: string;
  /** Length of the state sent, in characters. */
  readonly stateChars: number;
  /** Scored tools and servers, most relevant first. */
  readonly relevance: readonly ToolScore[];
  readonly relevanceOf: RelevanceScope;
  /** Probability a scored tool had to clear: `keepAt` for an intent decision, `revealAt` for a step-boundary one; null when the decision failed. */
  readonly threshold: number | null;
  readonly questions: readonly QuestionRecord[];
  readonly effects: readonly EffectRecord[];
  /** The tool set after the decision; null when the decision failed. */
  readonly toolSet: ToolSetSnapshot | null;
  /** The raw JSON exchanged with the decision backend, when the record kept it. */
  readonly exchange?: DecisionExchange;
  readonly error: { readonly code: string; readonly message: string } | null;
}

/** Totals over every recorded decision of a session. */
export interface DecisionStats {
  readonly decisions: number;
  readonly failures: number;
  readonly inputTokens: number;
  /** Sum of decision wall time. */
  readonly elapsedMs: number;
  /** Mean share of the tools a decision with a tool set hid, from 0 to 1. */
  readonly hiddenShare: number;
  readonly skillsPreloaded: number;
  readonly mcpActivated: number;
  readonly toolsRevealed: number;
}

/** The value the browser receives. */
export interface DeciloopView {
  /** Oldest first. */
  readonly decisions: readonly DecisionRecord[];
  /** The latest decision of the running turn; null once the turn ends. */
  readonly active: DecisionRecord | null;
  readonly stats: DecisionStats;
}

/** Source kind of a legacy DeciLoop note. */
export const DECISION_SOURCE_KIND = 'deciloop-decision';
/** Wire name of the fixed DeCiLoop router tool. */
export const TOOL_ROUTER_NAME = 'deciloop_tools';
/** Ignorable session record carrying the audit trail outside the model surface. */
export const DECISION_RECORD_TYPE = 'plugin:deciloop/decision';
/** Session projection key. */
export const PROJECTION_KEY = 'deciloop';
/** Records a projection keeps; older ones are dropped. */
export const MAX_RECORDS = 200;
/** Options stored per question; the rest is summed into `tail`. */
export const MAX_OPTIONS = 24;
