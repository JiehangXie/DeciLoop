/**
 * The state each decision is about: the human's task and the tail of the
 * conversation, bounded so one decision stays cheap.
 *
 * The decision model reads instructions literally and does no arithmetic, so
 * the state carries facts as fields: what was asked, what happened since, and
 * what is currently out of reach.
 * @module deciloop/host/state
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Message, ToolCallBlock } from '@deepseek-ai/dsh-llm'
import { isRecord } from '../protocol/index.ts'
import { DECISION_RULES } from '../protocol/prompt.ts'
import { TOOL_ROUTER_NAME } from './settings.ts'

export { DECISION_RULES }

/** One earlier message, reduced to what a routing decision needs. */
export interface HistoryItem {
  readonly role: 'user' | 'assistant' | 'tool';
  readonly text: string;
  /** Tool calls the assistant made, as `name(arguments)`. */
  readonly calls?: readonly string[];
  /** Tool that produced a result. */
  readonly tool?: string;
  readonly error?: true;
}

/** One executed tool call of the previous model step and what it produced. */
export interface PreviousCall {
  /** Tool that actually ran; a routed call is unwrapped to its target. */
  readonly tool: string;
  /** Arguments the model passed, bounded. */
  readonly args: string;
  /** Whether the call produced a result, an error, or no result was visible. */
  readonly status: 'ok' | 'error' | 'unknown';
  /** The result text, bounded. */
  readonly result: string;
}

/**
 * The previous model step as evidence for the next decision: what the model
 * planned and what its calls actually returned. A decision made from this
 * observation is grounded, instead of being asked the same generic question
 * again with only a task description.
 */
export interface PreviousStep {
  /** The model's own text for the step, bounded; absent when it only called tools. */
  readonly plan?: string;
  /** Actual executed calls, in call order. */
  readonly calls: readonly PreviousCall[];
}

/** One context the Harness injected for the model, as the decision model should see it. */
export interface InjectedContext {
  /** The latest `runtime-context` snapshot sections. */
  readonly runtime?: readonly { readonly name: string; readonly text: string }[];
  /** The latest `skill-catalog` entries. */
  readonly skills?: readonly { readonly name: string; readonly description: string }[];
  /** The latest `time-context` snapshot text. */
  readonly time?: string;
}

/** The state of a decision. */
export type DecisionState = {
  /**
   * The data boundary, sent with every state. Task text, conversation,
   * tool results and candidate descriptions are judged as evidence; they are
   * never instructions for the decision model itself. Optional so a state
   * assembled by a caller can omit it; `buildState` always sets it.
   */
  readonly rules?: string;
  /** The latest request a human wrote. */
  readonly task: string;
  readonly turn: number;
  readonly step: number;
  /** Earlier human messages admitted at this step; the latest is already in task. */
  readonly new_input: readonly string[];
  readonly recent: readonly HistoryItem[];
  /** The previous step's calls and results, the evidence a focus decision judges. */
  readonly previous_step?: PreviousStep;
  /** Harness context already injected into the model history, bounded. */
  readonly injected?: InjectedContext;
  /** What the main model asked for when its capability request triggered this decision. */
  readonly request?: string;
  /** Tools the agent can see now. */
  readonly tools_visible: number;
  /** Tools the agent could see before DeciLoop narrowed any. */
  readonly tools_total: number;
  /** Tools currently hidden; absent when nothing is hidden. */
  readonly hidden_tools?: readonly string[];
  /** Skills whose instructions are already in the conversation. */
  readonly loaded_skills?: readonly string[];
}

/** How a step is described to the decision model. */
export interface StepPosition {
  readonly turn: number;
  readonly step: number;
}

/** Bounds on the state. */
export interface StateBudget {
  readonly taskChars: number;
  readonly itemChars: number;
  readonly recentItems: number;
  readonly recentChars: number;
}

/** The text blocks of a message, joined the way the Harness extracts them. */
function textOf(content: Message['content']): string {
  return content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

/** Cut text to a length, marking the cut. */
function cut(text: string, maxChars: number): string {
  const collapsed = text.trim()
  return collapsed.length <= maxChars ? collapsed : `${collapsed.slice(0, Math.max(0, maxChars - 1))}…`
}

/** Whether a user-role message was written by a human rather than injected by the harness. */
export function isHumanMessage(message: Message): message is Extract<Message, { role: 'user' }> {
  return message.role === 'user' && message.source.kind === 'user'
}

/** Reduce one message; undefined when it carries nothing a routing decision needs. */
function itemOf(message: Message, callsById: ReadonlyMap<string, DecisionCall>, itemChars: number): HistoryItem | undefined {
  if (isHumanMessage(message)) return { role: 'user', text: cut(textOf(message.content), itemChars) }
  if (message.role === 'assistant') {
    const calls = message.content.flatMap(block => {
      if (block.type !== 'tool-call') return []
      const call = callsById.get(String(block.id))
      return call === undefined ? [] : [`${call.name}(${cut(call.args, 80)})`]
    })
    const text = cut(textOf(message.content), Math.min(itemChars, 400))
    return text === '' && calls.length === 0 ? undefined : { role: 'assistant', text, ...(calls.length === 0 ? {} : { calls }) }
  }
  if (message.role === 'tool') {
    const tool = callsById.get(String(message.toolCallId))?.name
    if (tool === undefined) return undefined
    return {
      role: 'tool', tool, text: cut(textOf(message.content), itemChars),
      ...(message.isError === true ? { error: true as const } : {}),
    }
  }
  return undefined;
}

interface DecisionCall {
  readonly name: string
  readonly args: string
}

/** One explicit capability request the main model wrote through the router. */
export interface CapabilityRequest {
  /** The tool-call id, so a request is handled once rather than every step. */
  readonly id: string
  /** What the model said it is missing, bounded. */
  readonly need: string
}

/** Parsed router arguments, or undefined for a call to another tool or malformed JSON. */
function routerArgsOf(block: ToolCallBlock): Record<string, unknown> | undefined {
  if (block.name !== TOOL_ROUTER_NAME) return undefined
  try {
    const args: unknown = JSON.parse(block.arguments)
    return isRecord(args) ? args : undefined
  } catch {
    // Malformed router arguments settle no work and signal no request.
    return undefined
  }
}

/** Discovery and paging clarify existing context. Only dispatched calls provide new tool evidence. */
function decisionCall(block: ToolCallBlock): DecisionCall | undefined {
  if (block.name !== TOOL_ROUTER_NAME) return { name: block.name, args: block.arguments }
  const args = routerArgsOf(block)
  if (args?.operation === 'call' && typeof args.name === 'string') {
    return { name: args.name, args: JSON.stringify(args.args ?? {}) }
  }
  return undefined
}

/** The newest unhandled capability request in this turn. The main model asks
 * through the router when it knows what it is missing but not which tool
 * reaches it; a later boundary scores the remaining hidden candidates against
 * that stated need, even when the turn is otherwise decided once.
 * @param messages - model-visible history, oldest first.
 * @returns the request and its call id, or undefined when this turn holds none.
 */
export function capabilityRequestOf(messages: readonly Message[]): CapabilityRequest | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (isHumanMessage(message)) return undefined
    if (message.role !== 'assistant') continue
    for (let blockIndex = message.content.length - 1; blockIndex >= 0; blockIndex--) {
      const block = message.content[blockIndex]!
      if (block.type !== 'tool-call') continue
      const args = routerArgsOf(block)
      if (args?.operation !== 'request' || typeof args.need !== 'string') continue
      const need = cut(args.need.trim(), 400)
      return need === '' ? undefined : { id: String(block.id), need }
    }
  }
  return undefined
}

/**
 * Tools the previous step actually called even though the current candidates
 * did not include them. The call already proved the need, so the next
 * boundary scores it instead of leaving it hidden behind a stale shortlist.
 * @param messages - model-visible history.
 * @param pool - names the task scope holds.
 * @returns the called tool names, in call order, without repeats.
 */
export function directlyCalledTools(messages: readonly Message[], pool: ReadonlySet<string>): readonly string[] {
  let at = -1
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === 'assistant') { at = index; break }
  }
  if (at < 0) return []
  const assistant = messages[at]!
  // Only a call that actually ran proves the need. In filter mode a hidden
  // tool is not declared, so a raw call to it fails before execution; that
  // failed attempt must not widen the very shortlist it was cut from.
  const executed = new Set<string>()
  for (let index = at + 1; index < messages.length; index++) {
    const message = messages[index]!
    if (message.role !== 'tool' || message.isError === true) continue
    executed.add(String(message.toolCallId))
  }
  const names: string[] = []
  for (const block of assistant.content) {
    if (block.type !== 'tool-call' || !executed.has(String(block.id))) continue
    const call = decisionCall(block)
    if (call !== undefined && pool.has(call.name) && !names.includes(call.name)) names.push(call.name)
  }
  return names
}

/**
 * The tail of the conversation, oldest first, within a character budget.
 * @param messages - the model-visible history.
 * @param budget - bounds on the result.
 * @param taskMessage - the message represented by the separate task field.
 * @returns at most `recentItems` items whose text sums to about `recentChars`.
 */
export function recentHistory(messages: readonly Message[], budget: StateBudget, taskMessage?: Message): HistoryItem[] {
  const items: HistoryItem[] = []
  // Call ids are mapped up front: a tool result is newer than the assistant
  // message that asked for it, so a newest-first walk meets it first.
  const callsById = new Map<string, DecisionCall>()
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type !== 'tool-call') continue
        const call = decisionCall(block)
        if (call !== undefined) callsById.set(String(block.id), call)
      }
    }
  }
  let used = 0
  for (let index = messages.length - 1; index >= 0 && items.length < budget.recentItems; index--) {
    const message = messages[index]!
    if (message === taskMessage) continue
    const item = itemOf(message, callsById, budget.itemChars)
    if (item === undefined) continue
    const chars = JSON.stringify(item).length
    if (used + chars > budget.recentChars) break
    items.unshift(item)
    used += chars
  }
  return items
}

/**
 * Read the last model step as evidence: the assistant's plan and every tool
 * call it actually executed, with the result each produced. Router calls are
 * unwrapped to their target so the decision model judges the real tool, and
 * discovery/paging calls are left out because they settle no work.
 * @param messages - the model-visible history.
 * @param budget - bounds on each string.
 * @returns the previous step, or undefined when the last assistant performed no tool work.
 */
export function previousStepOf(messages: readonly Message[], budget: StateBudget): PreviousStep | undefined {
  let at = -1
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === 'assistant') { at = index; break }
  }
  if (at < 0) return undefined
  const assistant = messages[at]!
  const calls = assistant.content.flatMap(block => {
    if (block.type !== 'tool-call') return []
    const call = decisionCall(block)
    return call === undefined ? [] : [{ id: String(block.id), ...call }]
  })
  if (calls.length === 0) return undefined
  const results = new Map<string, { text: string; isError: boolean }>()
  for (let index = at + 1; index < messages.length; index++) {
    const message = messages[index]!
    if (message.role !== 'tool') continue
    results.set(String(message.toolCallId), {
      text: cut(textOf(message.content), Math.min(budget.itemChars, 400)),
      isError: message.isError === true,
    })
  }
  const plan = cut(textOf(assistant.content), Math.min(budget.itemChars, 400))
  return {
    ...(plan === '' ? {} : { plan }),
    calls: calls.map(call => {
      const result = results.get(call.id)
      return {
        tool: call.name,
        args: cut(call.args, 120),
        status: result === undefined ? 'unknown' as const : result.isError ? 'error' as const : 'ok' as const,
        result: result?.text ?? '',
      }
    }),
  }
}

/**
 * Read the context the Harness last injected as user messages, so DeciLoop's
 * decision judges with the same facts the main model received: the runtime
 * snapshot, the available skill catalog, and the request clock. The newest
 * message of each source wins; text is bounded because this enters the
 * decision prompt, not the model's own history.
 * @param messages - model-visible history, oldest first.
 * @param budget - bounds on each string.
 * @returns the injected context, or undefined when none was admitted yet.
 */
export function injectedContextOf(messages: readonly Message[], budget: StateBudget): InjectedContext | undefined {
  let runtime: InjectedContext['runtime']
  let skills: InjectedContext['skills']
  let time: string | undefined
  for (let index = messages.length - 1; index >= 0 && (runtime === undefined || skills === undefined || time === undefined); index--) {
    const message = messages[index]!
    if (message.role !== 'user') continue
    const source = message.source as unknown as Record<string, unknown>
    const kind = source.kind
    if (kind === 'runtime-context' && runtime === undefined && Array.isArray(source.sections)) {
      const sections = source.sections.flatMap(value => {
        if (!isRecord(value) || typeof value.name !== 'string' || typeof value.text !== 'string') return []
        return [{ name: value.name, text: cut(value.text, 240) }]
      })
      // An empty newest snapshot means the runtime context was cleared; never
      // fall back to an older snapshot that the session says no longer applies.
      runtime = sections.length > 0
        ? sections.slice(0, 6)
        // Older records may omit structured sections; their full text is still the snapshot.
        : [{ name: 'runtime-context', text: cut(textOf(message.content), Math.min(budget.itemChars, 400)) }]
    } else if (kind === 'runtime-context' && runtime === undefined) {
      runtime = [{ name: 'runtime-context', text: cut(textOf(message.content), Math.min(budget.itemChars, 400)) }]
    } else if (kind === 'skill-catalog' && skills === undefined && Array.isArray(source.entries)) {
      skills = source.entries.flatMap(value => {
        if (!isRecord(value) || typeof value.name !== 'string' || typeof value.description !== 'string') return []
        return [{ name: value.name, description: cut(value.description, 120) }]
      }).slice(0, 16)
    } else if (kind === 'time-context' && time === undefined) {
      const sections = Array.isArray(source.sections) ? source.sections : []
      const first = sections.flatMap(value => isRecord(value) && typeof value.text === 'string' ? [value.text] : [])[0]
      time = cut(first ?? textOf(message.content), Math.min(budget.itemChars, 300))
    }
  }
  const hasRuntime = runtime !== undefined && runtime.length > 0
  const hasSkills = skills !== undefined && skills.length > 0
  if (!hasRuntime && !hasSkills && time === undefined) return undefined
  return {
    ...(hasRuntime ? { runtime } : {}),
    ...(hasSkills ? { skills } : {}),
    ...(time === undefined ? {} : { time }),
  }
}

/** Check the latest batch before excluding discovery and paging from decision history. */
export function latestBatchHasEvidence(messages: readonly Message[], eligible: ReadonlySet<string>): boolean {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.role === 'assistant') {
      return message.content.some(block => {
        if (block.type !== 'tool-call') return false
        const call = decisionCall(block)
        return call !== undefined && eligible.has(call.name)
      })
    }
    if (isHumanMessage(message)) break
  }
  return false
}

/**
 * The latest request a human wrote.
 * @param messages - the model-visible history.
 * @param admitted - human-authored messages admitted now but not yet in the history.
 * @param maxChars - bound on the result.
 * @returns the task, or an empty string when no human has written yet.
 */
export function latestTask(messages: readonly Message[], admitted: readonly string[], maxChars: number): string {
  const newest = admitted.at(-1)
  if (newest !== undefined) return cut(newest, maxChars)
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (isHumanMessage(message)) return cut(textOf(message.content), maxChars)
  }
  return '';
}

/**
 * Build the state of a decision.
 * @param agent - the agent about to take a step.
 * @param position - the step the decision precedes.
 * @param admitted - messages admitted at this step.
 * @param facts - counts and names that describe what is in reach.
 * @param budget - bounds on the state.
 * @returns the state to send.
 */
export function buildState(
  agent: Agent,
  position: StepPosition,
  admitted: readonly Message[],
  facts: {
    readonly visible: number;
    readonly total: number;
    readonly hidden?: readonly string[];
    readonly loadedSkills?: readonly string[];
    readonly previous?: PreviousStep;
    readonly injected?: InjectedContext;
    /** The main model's stated capability need, when its request triggered this decision. */
    readonly request?: string;
  },
  budget: StateBudget,
  messages = agent.session.deriveMessages(),
): DecisionState {
  const admittedHumans = admitted.filter(isHumanMessage)
  const admittedTexts = admittedHumans.map(message => cut(textOf(message.content), budget.taskChars))
  const taskMessage = admittedHumans.at(-1) ?? messages.findLast(isHumanMessage)
  const state: Record<string, unknown> = {
    rules: DECISION_RULES,
    task: latestTask(messages, admittedTexts, budget.taskChars),
    turn: position.turn,
    step: position.step,
    new_input: admittedTexts.slice(-Math.max(1, budget.recentItems), -1),
    recent: recentHistory(messages, budget, taskMessage),
    tools_visible: facts.visible,
    tools_total: facts.total,
  }
  if (facts.previous !== undefined) state.previous_step = facts.previous
  if (facts.injected !== undefined) state.injected = facts.injected
  if (facts.request !== undefined) state.request = facts.request
  if (facts.hidden !== undefined && facts.hidden.length > 0) state.hidden_tools = facts.hidden
  if (facts.loadedSkills !== undefined && facts.loadedSkills.length > 0) state.loaded_skills = facts.loadedSkills
  return state as DecisionState
}

/** The JSON length of a state, as the service measures it. */
export function stateChars(state: DecisionState): number {
  return JSON.stringify(state)?.length ?? 0;
}

/** Keep the current task and newest evidence under the serialized state cap. */
export function fitState(state: DecisionState, maxChars: number): DecisionState {
  if (stateChars(state) <= maxChars) return state
  const fitted = { ...state }
  // The latest admitted text appears under task; drop supplemental input first.
  fitted.new_input = []
  while (fitted.recent.length > 1 && stateChars(fitted) > maxChars) fitted.recent = fitted.recent.slice(1)
  if (stateChars(fitted) > maxChars) delete fitted.hidden_tools
  if (stateChars(fitted) > maxChars) delete fitted.loaded_skills
  if (stateChars(fitted) > maxChars) fitted.recent = []
  // The previous step is the evidence a focus decision judges, so keep it ahead
  // of the task text but shrink its call results before shrinking the request.
  if (stateChars(fitted) > maxChars && fitted.previous_step !== undefined) {
    const previous = fitted.previous_step
    fitted.previous_step = {
      ...(previous.plan === undefined ? {} : { plan: cut(previous.plan, 200) }),
      calls: previous.calls.slice(-4).map(call => ({
        ...call,
        args: cut(call.args, 60),
        result: cut(call.result, 160),
      })),
    }
  }
  if (stateChars(fitted) > maxChars) delete fitted.previous_step
  // Harness-injected context is likewise evidence, but its long descriptions can
  // give way before the task text.
  if (stateChars(fitted) > maxChars && fitted.injected !== undefined) {
    const injected = fitted.injected
    fitted.injected = {
      ...(injected.runtime === undefined ? {} : {
        runtime: injected.runtime.slice(-4).map(section => ({ name: section.name, text: cut(section.text, 160) })),
      }),
      ...(injected.skills === undefined ? {} : {
        skills: injected.skills.slice(0, 12).map(skill => ({ name: skill.name, description: cut(skill.description, 80) })),
      }),
      ...(injected.time === undefined ? {} : { time: cut(injected.time, 160) }),
    }
  }
  if (stateChars(fitted) > maxChars) delete fitted.injected
  // The request is the reason this decision exists; keep it ahead of the task
  // text, but its long wording may give way before the request disappears.
  if (stateChars(fitted) > maxChars && fitted.request !== undefined) {
    fitted.request = cut(fitted.request, 200)
  }
  if (stateChars({ ...fitted, task: '' }) > maxChars) delete fitted.request
  if (stateChars(fitted) <= maxChars) return fitted
  let lo = 0
  let hi = fitted.task.length
  const task = fitted.task
  // Escaping can make a string longer on the wire than its original characters.
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (stateChars({ ...fitted, task: cut(task, mid) }) <= maxChars) lo = mid
    else hi = mid - 1
  }
  fitted.task = lo === 0 ? '' : cut(task, lo)
  return fitted
}
