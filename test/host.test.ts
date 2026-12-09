/**
 * Host tests that need no agent: the plans and their outcomes, the record
 * fold that feeds the browser, the state each decision is about, the shared
 * request gate, and the configuration bounds.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createToolResultMessage, createUserMessage, type Message, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { NormalizedAnswer } from '../src/protocol/index.ts'
import type { Catalog } from '../src/host/catalog.ts'
import { DecisionGate } from '../src/host/gate.ts'
import {
  NONE_SERVER, NONE_SKILL, applyFocus, applyIntent, focusPlan, intentPlan, requestPlan,
} from '../src/host/questions.ts'
import { MAX_OPTIONS, type DecisionRecord } from '../src/shared/contract.ts'
import {
  EMPTY_VIEW, compactOptions, effect, foldView, questionRecord, recordOf, viewSchema, withRecord,
  type UnplacedRecord,
} from '../src/host/record.ts'
import { FOCUS_MAX_CHARS, DEFAULT_SETTINGS, focusBudget, resolveSettings } from '../src/host/settings.ts'
import { buildState, fitState, injectedContextOf, latestTask, previousStepOf, recentHistory, stateChars, capabilityRequestOf, directlyCalledTools, DECISION_RULES } from '../src/host/state.ts'
import { parameterHint, reconcileToolArguments } from '../src/host/tool-args.ts'

const catalog: Catalog = {
  tools: [
    { name: 'bash', description: 'Run a shell command' },
    { name: 'read', description: 'Read a file' },
    { name: 'grep', description: 'Search file contents' },
    { name: 'web_search', description: 'Search the web' },
    { name: 'subagent', description: 'Delegate a task' },
    { name: 'run_code', description: 'Program entry' },
    { name: 'todo_write', description: 'Record the task list' },
    { name: 'mcp__github__create_issue', description: 'Create an issue', server: 'github' },
    { name: 'mcp__linear__list_teams', description: 'List teams', server: 'linear' },
    { name: 'mcp__notion__load_tools', description: 'Load the tools of Notion', server: 'notion', loader: true },
  ],
  servers: [
    { name: 'github', toolNames: ['mcp__github__create_issue'], onDemand: false, state: 'connected' },
    { name: 'linear', toolNames: ['mcp__linear__list_teams'], onDemand: false, state: 'connected' },
    { name: 'notion', toolNames: [], onDemand: true, state: 'on-demand' },
  ],
  skills: [{ name: 'dsh-doc', description: 'Facts about the harness' }],
}

const noul = (pYes: number): NormalizedAnswer => ({
  type: 'noul', answer: pYes >= 0.5 ? 'yes' : 'no', pYes, pNo: 1 - pYes,
  confidence: Math.abs(2 * pYes - 1), confidenceSource: 'derived',
})

const chosen = (choice: string, probabilities: Record<string, number>): NormalizedAnswer => ({
  type: 'choice', choice, confidence: 0.5, confidenceSource: 'service',
  options: Object.entries(probabilities).map(([key, probability]) => ({ key, probability })),
})

const LEVELS = ['a', 'b', 'c', 'd', 'e'] as const

const scored = (score: number): NormalizedAnswer => {
  const nearest = Math.min(LEVELS.length - 1, Math.round(score * (LEVELS.length - 1)))
  return {
    type: 'score', score, nearest, labels: [...LEVELS], confidence: 0.5, confidenceSource: 'service',
    levels: LEVELS.map((key, index) => ({ key, probability: index === nearest ? 1 : 0 })),
  }
}

test('an intent plan scores each harness tool that is neither protected nor unrestricted, once', () => {
  const plan = intentPlan(catalog, DEFAULT_SETTINGS)
  assert.deepEqual(plan.scored, ['bash', 'read', 'grep', 'web_search', 'subagent'])
  for (const name of plan.scored) {
    const question = plan.questions[name]
    assert.equal(question?.type, 'noul')
    if (question?.type === 'noul') {
      assert.ok(question.instructions.includes(`\`${name}\``))
      assert.equal(question.criteria, undefined)
    }
  }
  assert.equal(plan.questions['run_code'], undefined)
  assert.equal(plan.questions['todo_write'], undefined)
  assert.equal(plan.questions['mcp__github__create_issue'], undefined)
  assert.deepEqual(plan.specs.map(spec => spec.id), ['mcp', 'skill', 'risk'])
  const mcp = plan.questions['mcp']
  if (mcp?.type !== 'choice') throw new Error('the server question is a choice')
  assert.deepEqual(Object.keys(mcp.criteria), ['github', 'linear', 'notion', NONE_SERVER])
  const skill = plan.questions['skill']
  if (skill?.type !== 'choice') throw new Error('the skill question is a choice')
  assert.deepEqual(Object.keys(skill.criteria), ['dsh-doc', NONE_SKILL])
  const risk = plan.questions['risk']
  if (risk?.type !== 'score') throw new Error('the risk question is a score')
  assert.equal(risk.criteria.length, 5)
})

test('the question budget keeps a tool visible when it leaves the tool out', () => {
  const settings = resolveSettings({ tools: { maxQuestions: 2 } })
  const plan = intentPlan(catalog, settings)
  assert.deepEqual(plan.scored, ['bash', 'read'])
  const outcome = applyIntent({ bash: noul(0.01), read: noul(0.01) }, plan, catalog, settings)
  // No server answer is no decision: every server stays in reach.
  assert.deepEqual(outcome.kept, ['run_code', 'todo_write', 'mcp__notion__load_tools', 'grep', 'web_search', 'subagent', 'mcp__github__create_issue', 'mcp__linear__list_teams'])
  assert.deepEqual(outcome.relevance.map(score => score.name), ['bash', 'read'])
})

test('an intent keeps the tools rated relevant, the protected ones, and nothing else', () => {
  const plan = intentPlan(catalog, DEFAULT_SETTINGS)
  const outcome = applyIntent({
    bash: noul(0.9), read: noul(0.6), grep: noul(0.3), web_search: noul(0.05), subagent: noul(0.02),
    mcp: chosen(NONE_SERVER, { github: 0.1, linear: 0.05, notion: 0.05, [NONE_SERVER]: 0.8 }),
    skill: chosen(NONE_SKILL, { 'dsh-doc': 0.3, [NONE_SKILL]: 0.7 }),
    risk: scored(0.2),
  }, plan, catalog, DEFAULT_SETTINGS)
  assert.deepEqual(outcome.kept, ['run_code', 'todo_write', 'mcp__notion__load_tools', 'bash', 'read'])
  assert.deepEqual(outcome.relevance.map(score => score.name), ['bash', 'read', 'grep', 'web_search', 'subagent'])
  assert.deepEqual(outcome.skills, [])
  assert.deepEqual(outcome.steer, [])
  assert.deepEqual(outcome.effects.map(item => item.kind), ['tools-kept'])
  assert.deepEqual(outcome.effects[0]?.names, ['bash', 'read'])
})

test('a server that clears its probability keeps its tools; an on-demand one is steered toward', () => {
  const plan = intentPlan(catalog, DEFAULT_SETTINGS)
  const outcome = applyIntent({
    bash: noul(0), read: noul(0), grep: noul(0), web_search: noul(0), subagent: noul(0),
    mcp: chosen('github', { github: 0.5, linear: 0.25, notion: 0.2, [NONE_SERVER]: 0.05 }),
    skill: chosen('dsh-doc', { 'dsh-doc': 0.7, [NONE_SKILL]: 0.3 }),
    risk: scored(0.5),
  }, plan, catalog, DEFAULT_SETTINGS)
  assert.ok(outcome.kept.includes('mcp__github__create_issue'))
  assert.ok(outcome.kept.includes('mcp__linear__list_teams'))
  assert.ok(!outcome.kept.includes('bash'))
  assert.deepEqual(outcome.steer, ['notion'])
  assert.deepEqual(outcome.skills, ['dsh-doc'])
  assert.deepEqual(outcome.effects.map(item => item.kind), ['mcp-steered', 'mcp-activated', 'skill-preloaded', 'tools-kept'])
  assert.deepEqual(outcome.effects[1]?.names, ['github', 'linear'])
})

test('with MCP decisions off, every server stays in reach and no server is asked about', () => {
  const settings = resolveSettings({ mcp: { enabled: false }, skills: { enabled: false }, askRisk: false })
  const plan = intentPlan(catalog, settings)
  assert.deepEqual(plan.specs, [])
  const outcome = applyIntent({ bash: noul(1) }, plan, catalog, settings)
  assert.ok(outcome.kept.includes('mcp__github__create_issue'))
  assert.ok(outcome.kept.includes('mcp__linear__list_teams'))
})

test('a step-boundary plan asks only about what is hidden', () => {
  const hidden = new Set(['grep', 'web_search', 'subagent', 'mcp__github__create_issue'])
  const plan = focusPlan(catalog, DEFAULT_SETTINGS, hidden, new Set(), new Set())
  assert.deepEqual(plan.scored, ['grep', 'web_search', 'subagent', 'github', 'notion'])
  assert.deepEqual(plan.specs.map(spec => spec.id), ['next_skill'])
  const outcome = applyFocus({
    grep: noul(0.8), 'web_search': noul(0.1), subagent: noul(0.36), github: noul(0.9), notion: noul(0.2),
    next_skill: chosen(NONE_SKILL, { 'dsh-doc': 0.2, [NONE_SKILL]: 0.8 }),
  }, plan, catalog, DEFAULT_SETTINGS, hidden)
  assert.deepEqual(outcome.reveal, ['mcp__github__create_issue', 'grep', 'subagent'])
  assert.deepEqual(outcome.steer, [])
  assert.deepEqual(outcome.skills, [])
  assert.deepEqual(outcome.effects.map(item => item.kind), ['tools-revealed'])
})

test('a replace-mode focus asks only about the very next step', () => {
  const hidden = new Set(catalog.tools.map(tool => tool.name))
  const plan = focusPlan(catalog, DEFAULT_SETTINGS, hidden, new Set(), new Set(), true)
  const question = plan.questions['grep']
  assert.ok(question?.type === 'noul')
  assert.match(question.instructions, /very next step/u)
  // Reveal-only mode still judges a coming step, because it can only add tools.
  const reveal = focusPlan(catalog, DEFAULT_SETTINGS, hidden, new Set(), new Set())
  const broader = reveal.questions['grep']
  assert.ok(broader?.type === 'noul')
  assert.match(broader.instructions, /a coming step/u)
})

test('a step-boundary decision that reveals nothing says so, and steers an on-demand server', () => {
  const hidden = new Set(['grep'])
  const plan = focusPlan(catalog, DEFAULT_SETTINGS, hidden, new Set(), new Set())
  const quiet = applyFocus({ grep: noul(0.1), next_skill: chosen(NONE_SKILL, { [NONE_SKILL]: 1 }) },
    plan, catalog, DEFAULT_SETTINGS, hidden)
  assert.deepEqual(quiet.effects.map(item => item.kind), ['unchanged'])
  assert.deepEqual(quiet.reveal, [])
  const steered = applyFocus({ grep: noul(0), github: noul(0), notion: noul(0.9) },
    plan, catalog, DEFAULT_SETTINGS, hidden)
  assert.deepEqual(steered.steer, ['notion'])
  assert.deepEqual(steered.effects.map(item => item.kind), ['mcp-steered'])
})

test('a capability-request plan scores hidden candidates against the shared request', () => {
  const hidden = new Set(['bash', 'grep', 'mcp__github__create_issue'])
  const plan = requestPlan(catalog, DEFAULT_SETTINGS, hidden, new Set(), new Set(['notion']))
  // Only hidden tools, plus the server behind a hidden tool; a visible tool
  // and an already-steered on-demand server are not asked about again.
  assert.deepEqual(plan.scored, ['bash', 'grep', 'github'])
  assert.deepEqual(Object.keys(plan.questions).sort(), ['bash', 'github', 'grep', 'next_skill'])
  assert.match(plan.questions['bash']?.instructions ?? '', /very next step.*`request`/u)
  assert.deepEqual(plan.specs.map(spec => spec.id), ['next_skill'])

  const outcome = applyFocus({
    bash: noul(0.9), grep: noul(0.1), github: noul(0.2),
    next_skill: chosen(NONE_SKILL, { [NONE_SKILL]: 1 }),
  }, plan, catalog, DEFAULT_SETTINGS, hidden)
  assert.deepEqual(outcome.reveal, ['bash'])
  assert.equal(outcome.effects[0]?.kind, 'tools-revealed')
})

test('an explicit request keeps a skill question only while unloaded skills remain', () => {
  const loaded = requestPlan(catalog, DEFAULT_SETTINGS, new Set(['bash']), new Set(['dsh-doc']), new Set())
  assert.deepEqual(loaded.specs, [])
  const unmet = applyFocus(
    { bash: noul(0.1), next_skill: chosen(NONE_SKILL, { [NONE_SKILL]: 1 }) },
    loaded, catalog, DEFAULT_SETTINGS, new Set(['bash']),
  )
  assert.deepEqual(unmet.reveal, [])
  assert.deepEqual(unmet.effects.map(item => item.kind), ['unchanged'])
})

test('nothing hidden and every skill loaded leaves a step-boundary plan with no tool question', () => {
  const plan = focusPlan(catalog, DEFAULT_SETTINGS, new Set(), new Set(['dsh-doc']), new Set(['notion']))
  assert.deepEqual(plan.scored, [])
  assert.deepEqual(plan.specs, [])
  assert.deepEqual(plan.questions, {})
})

test('a focus plan gives a tool and MCP server with the same name separate answers', () => {
  const sameName: Catalog = { ...catalog, tools: [...catalog.tools, { name: 'github', description: 'Native GitHub helper' }] }
  const hidden = new Set(['github', 'mcp__github__create_issue'])
  const plan = focusPlan(sameName, DEFAULT_SETTINGS, hidden, new Set(), new Set())
  const outcome = applyFocus({ github: noul(0.05), 'server:github': noul(0.9) }, plan, sameName, DEFAULT_SETTINGS, hidden)
  assert.deepEqual(outcome.reveal, ['mcp__github__create_issue'])
  assert.deepEqual(outcome.relevance.map(score => score.kind), ['server', 'tool'])
})

test('close choices keep MCP tools available and defer skill selection', () => {
  const settings = resolveSettings({ skills: { minProbability: 0.4 } })
  const outcome = applyIntent({
    mcp: chosen(NONE_SERVER, { [NONE_SERVER]: 0.38, github: 0.34, linear: 0.18, notion: 0.10 }),
    skill: chosen('dsh-doc', { 'dsh-doc': 0.53, [NONE_SKILL]: 0.47 }),
  }, intentPlan(catalog, settings), catalog, settings)
  assert.ok(outcome.kept.includes('mcp__github__create_issue'))
  assert.ok(outcome.kept.includes('mcp__linear__list_teams'))
  assert.deepEqual(outcome.steer, [])
  assert.deepEqual(outcome.skills, [])
})

test('question records carry the answer of each type', () => {
  const noulQuestion = { type: 'noul', instructions: 'Need bash?', criteria: { true: 'yes', false: 'no' } } as const
  const yes = questionRecord('bash', 'mcp', noulQuestion, noul(0.8))
  assert.equal(yes.type, 'noul')
  assert.equal(yes.picked, 'yes')
  assert.equal(yes.options[0]?.probability, 0.8)
  assert.ok(Math.abs((yes.options[1]?.probability ?? 0) - 0.2) < 1e-9)
  const choiceQuestion = { type: 'choice', instructions: 'Which?', criteria: { a: null, b: null } } as const
  const pick = questionRecord('mcp', 'mcp', choiceQuestion, chosen('a', { a: 0.7, b: 0.3 }), { a: 'Server A' })
  assert.equal(pick.picked, 'a')
  assert.equal(pick.options[0]?.label, 'Server A')
  assert.equal(pick.options[1]?.label, undefined)
  const scoreQuestion = { type: 'score', instructions: 'How risky?', criteria: [...LEVELS] } as const
  const level = questionRecord('risk', 'risk', scoreQuestion, scored(0.6), { '0': 'start', '4': 'done' })
  assert.equal(level.type, 'score')
  assert.equal(level.score, 0.6)
  assert.equal(level.picked, 'c')
  const absent = questionRecord('risk', 'risk', scoreQuestion, undefined)
  assert.equal(absent.picked, null)
  assert.deepEqual(absent.options, [])
  const retired = questionRecord('progress', 'progress', { type: 'score', instructions: 'How far?', criteria: [...LEVELS] } as const, scored(0.6))
  assert.equal(recordOf(noteEvent(record({ id: 'legacy', questions: [retired] }), 9))?.id, 'legacy')
})

test('the leading options are kept and the rest is summed', () => {
  const options = Array.from({ length: 30 }, (_, index) => ({ key: `t${index}`, probability: index === 0 ? 0.5 : 0.5 / 29 }))
  const { options: head, tail } = compactOptions(options, 3)
  assert.equal(head.length, 3)
  assert.equal(head[0]?.key, 't0')
  assert.ok(Math.abs(tail - (0.5 / 29) * 27) < 1e-9)
  assert.equal(compactOptions(options).options.length, MAX_OPTIONS)
})

const record = (overrides: Partial<UnplacedRecord> = {}): UnplacedRecord => ({
  v: 1, id: 'd1', kind: 'intent', turn: 1, step: 1, elapsedMs: 300, attempts: 1, inputTokens: 1200,
  model: 'decision-model', stateChars: 2400, relevance: [{ name: 'bash', pYes: 0.9 }], relevanceOf: 'all', threshold: 0.4,
  questions: [], effects: [effect('tools-kept', 'Kept bash', ['bash'])],
  toolSet: { total: 10, kept: ['bash'], hidden: ['grep'], pinned: ['todo_write'] }, error: null,
  ...overrides,
})

/** A record at its place in the log. */
const placedAt = (decision: UnplacedRecord, seq: number): DecisionRecord => ({ ...decision, seq, time: seq })

/** A session event carrying a decision note. */
const noteEvent = (decision: UnplacedRecord, seq: number): SessionEvent => ({
  type: 'user/message', seq: seq as SessionSeq, time: 1_700_000_000_000 + seq, surfaceOp: 'append',
  data: createUserMessage({
    content: [{ type: 'text', text: 'DeciLoop decision note' }],
    source: { kind: 'deciloop-decision', form: 'notice', summary: 'Kept bash', decision },
  }),
})

test('only a decision note yields a record, placed at its event', () => {
  assert.equal(recordOf({ type: 'turn/start', seq: 1 as SessionSeq, time: 1, data: { turn: 1 } }), null)
  const human: SessionEvent = {
    type: 'user/message', seq: 2 as SessionSeq, time: 2, surfaceOp: 'append',
    data: createUserMessage({ content: [{ type: 'text', text: 'fix it' }], source: { kind: 'user' } }),
  }
  assert.equal(recordOf(human), null)
  const placed = recordOf(noteEvent(record(), 7))
  assert.equal(placed?.seq, 7)
  assert.equal(placed?.time, 1_700_000_000_000 + 7)
  assert.equal(placed?.id, 'd1')
  const broken = noteEvent(record({ v: 2 as 1 }), 8)
  assert.equal(recordOf(broken), null)
})

test('the fold adds records, ignores other events, and clears the active decision when a turn ends', () => {
  const first = noteEvent(record({ id: 'a', turn: 1 }), 3)
  const view = foldView(EMPTY_VIEW, first)
  assert.equal(view.decisions.length, 1)
  assert.equal(view.active?.id, 'a')
  assert.equal(view.stats.decisions, 1)
  // The fixed tool is excluded from the denominator: 1 hidden of 9 decidable.
  assert.equal(view.stats.hiddenShare, 1 / 9)
  const unrelated: SessionEvent = { type: 'step/start', seq: 4 as SessionSeq, time: 4, data: { turn: 1, step: 1 } }
  assert.equal(foldView(view, unrelated), view)
  const later = foldView(view, noteEvent(record({ id: 'b', kind: 'focus', step: 1, relevanceOf: 'hidden' }), 5))
  assert.deepEqual(later.decisions.map(item => item.id), ['a', 'b'])
  assert.equal(later.active?.id, 'b')
  const ended: SessionEvent = { type: 'turn/end', seq: 6 as SessionSeq, time: 6, data: { turn: 1, reason: { kind: 'completed' } } }
  assert.equal(foldView(later, ended).active, null)
  assert.equal(foldView(EMPTY_VIEW, ended), EMPTY_VIEW)
})

test('a view keeps a bounded number of records and still parses as what the browser receives', () => {
  let view = EMPTY_VIEW
  for (let index = 0; index < 205; index += 1) {
    view = withRecord(view, placedAt(record({ id: `d${index}`, turn: 1 + Math.floor(index / 5) }), index))
  }
  assert.equal(view.decisions.length, 200)
  assert.equal(view.decisions[0]?.id, 'd5')
  assert.equal(view.stats.decisions, 200)
  assert.equal(viewSchema.safeParse(view).success, true)
  assert.equal(viewSchema.safeParse(EMPTY_VIEW).success, true)
})

test('the state names the latest human request and the tail of the conversation', () => {
  const text = (role: 'user' | 'assistant', body: string, kind: 'user' | 'deciloop-decision' = 'user'): Message =>
    role === 'user'
      ? createUserMessage({ content: [{ type: 'text', text: body }], source: { kind, form: 'notice', summary: body } as never })
      : createAssistantMessage({ content: [{ type: 'text', text: body }], source: { provider: 'mock', model: 'mock' } })
  const messages = [text('user', 'first'), text('assistant', 'working'), text('user', 'a note', 'deciloop-decision')]
  assert.equal(latestTask(messages, [], 100), 'first')
  assert.equal(latestTask(messages, ['second'], 100), 'second')
  assert.equal(latestTask([text('assistant', 'x')], [], 100), '')
  const budget = { taskChars: 1500, itemChars: 500, recentItems: 12, recentChars: 7000 }
  assert.deepEqual(recentHistory(messages, budget).map(item => item.role), ['user', 'assistant'])
  assert.equal(recentHistory(messages, { ...budget, recentChars: 0 }).length, 0)
  const agent = { session: { deriveMessages: () => messages } } as unknown as Agent
  const current = text('user', 'fix the bug')
  const state = buildState(agent, { turn: 2, step: 3 }, [text('user', 'use this branch'), current],
    { visible: 6, total: 10 }, budget, [...messages, current])
  assert.equal(state.task, 'fix the bug')
  assert.equal(state.rules, DECISION_RULES)
  assert.equal(state.turn, 2)
  assert.deepEqual(state.new_input, ['use this branch'])
  assert.deepEqual(state.recent.map(item => item.text), ['first', 'working'])
  assert.equal(state.tools_visible, 6)
  assert.equal('hidden_tools' in state, false)
  const narrowed = buildState(agent, { turn: 2, step: 3 }, [], { visible: 6, total: 10, hidden: ['grep'], loadedSkills: [] }, budget)
  assert.deepEqual(narrowed.hidden_tools, ['grep'])
  assert.deepEqual(narrowed.recent.map(item => item.text), ['working'])
  assert.equal('loaded_skills' in narrowed, false)
})

test('the previous step records the calls and results a focus decision judges', () => {
  const searchId = brandString<ToolCallId>('call-search')
  const fetchId = brandString<ToolCallId>('call-fetch')
  const discoveryId = brandString<ToolCallId>('call-list')
  const messages: Message[] = [
    createUserMessage({ content: [{ type: 'text', text: 'sort the widgets' }], source: { kind: 'user' } }),
    createAssistantMessage({
      content: [
        { type: 'text', text: 'I will search first.' },
        {
          type: 'tool-call', id: searchId, name: 'deciloop_tools',
          arguments: JSON.stringify({ operation: 'call', name: 'web_search', args: { queries: ['widgets'] } }),
        },
        {
          type: 'tool-call', id: fetchId, name: 'web_fetch',
          arguments: JSON.stringify({ url: 'https://example.invalid/widgets' }),
        },
        {
          type: 'tool-call', id: discoveryId, name: 'deciloop_tools',
          arguments: JSON.stringify({ operation: 'list' }),
        },
      ],
      source: { provider: 'mock', model: 'mock' },
    }),
    createToolResultMessage({ callId: searchId, content: [{ type: 'text', text: 'three results' }], isError: false }),
    createToolResultMessage({ callId: fetchId, content: [{ type: 'text', text: 'fetch refused' }], isError: true }),
    createToolResultMessage({ callId: discoveryId, content: [{ type: 'text', text: '{"tools":[]}' }], isError: false }),
  ]
  const budget = { taskChars: 1500, itemChars: 500, recentItems: 12, recentChars: 7000 }
  const previous = previousStepOf(messages, budget)
  assert.equal(previous?.plan, 'I will search first.')
  // Routed calls are unwrapped to the tool that ran; discovery carries no work.
  assert.deepEqual(previous?.calls, [
    { tool: 'web_search', args: '{"queries":["widgets"]}', status: 'ok', result: 'three results' },
    { tool: 'web_fetch', args: '{"url":"https://example.invalid/widgets"}', status: 'error', result: 'fetch refused' },
  ])
  assert.equal(previousStepOf([messages[0]!], budget), undefined)
})

test('a request names the need it carries, and a direct call names the hidden tool it used', () => {
  const requestId = brandString<ToolCallId>('call-request')
  const callId = brandString<ToolCallId>('call-beta')
  const messages: Message[] = [
    createUserMessage({ content: [{ type: 'text', text: 'find the invoice' }], source: { kind: 'user' } }),
    createAssistantMessage({
      content: [
        {
          type: 'tool-call', id: requestId, name: 'deciloop_tools',
          arguments: JSON.stringify({ operation: 'request', need: 'a reader for PDF invoices' }),
        },
        {
          type: 'tool-call', id: callId, name: 'deciloop_tools',
          arguments: JSON.stringify({ operation: 'call', name: 'beta', args: {} }),
        },
      ],
      source: { provider: 'mock', model: 'mock' },
    }),
    createToolResultMessage({ callId, content: [{ type: 'text', text: 'beta says hi' }], isError: false }),
  ]
  assert.deepEqual(capabilityRequestOf(messages), { id: requestId, need: 'a reader for PDF invoices' })
  // Only the dispatched target counts; the request itself is not tool evidence.
  assert.deepEqual(directlyCalledTools(messages, new Set(['alpha', 'beta'])), ['beta'])
  assert.deepEqual(directlyCalledTools(messages, new Set(['alpha'])), [])
  // A newer human message starts a new turn; a request from the old one is spent.
  const nextTurn = [...messages, createUserMessage({ content: [{ type: 'text', text: 'continue' }], source: { kind: 'user' } })]
  assert.equal(capabilityRequestOf(nextTurn), undefined)
})

test('a focus plan refers to the shared previous step', () => {
  const hidden = new Set(['grep'])
  const plan = focusPlan(catalog, DEFAULT_SETTINGS, hidden, new Set(), new Set())
  const question = plan.questions['grep']
  assert.ok(question?.type === 'noul')
  assert.match(question.instructions, /previous_step/u)
})

test('the state carries the harness context that was injected for the model', () => {
  const budget = { taskChars: 1500, itemChars: 500, recentItems: 12, recentChars: 7000 }
  const context = (source: unknown, text = ''): Message =>
    createUserMessage({ content: [{ type: 'text', text }], source: source as never })
  const messages: Message[] = [
    context({ kind: 'user' }, 'search the news'),
    context({
      kind: 'runtime-context', form: 'snapshot',
      sections: [{ name: 'working-directory:current', text: 'Current working directory: D:\\TradeAgentData' }],
    }, '<system-reminder>runtime</system-reminder>'),
    context({
      kind: 'skill-catalog', form: 'catalog',
      entries: [{ name: 'dsh-doc', description: 'd'.repeat(400) }],
    }, '<system-reminder>skills</system-reminder>'),
    context({
      kind: 'time-context', form: 'snapshot',
      sections: [{ name: 'time-context', text: 'Time sampled while preparing turn 1, step 1: 2026-12-06T18:35:18+08:00' }],
    }, '<system-reminder>time</system-reminder>'),
  ]
  const injected = injectedContextOf(messages, budget)
  assert.deepEqual(injected?.runtime, [{ name: 'working-directory:current', text: 'Current working directory: D:\\TradeAgentData' }])
  assert.equal(injected?.skills?.[0]?.name, 'dsh-doc')
  // Long catalog descriptions are bounded like every other state string.
  assert.equal(injected?.skills?.[0]?.description.length, 120)
  assert.match(injected?.time ?? '', /2026-12-06T18:35:18/u)
  const agent = { session: { deriveMessages: () => messages } } as unknown as Agent
  const state = buildState(agent, { turn: 1, step: 2 }, [], { visible: 1, total: 2, injected }, budget)
  assert.deepEqual(state.injected, injected)
})

test('the gate caps concurrent requests and sets optional decisions aside while throttled', () => {
  const gate = new DecisionGate(2)
  assert.equal(gate.spare, true)
  let inFlight = 0
  let peak = 0
  const started: string[] = []
  const task = (name: string) => async (): Promise<string> => {
    started.push(name)
    inFlight += 1
    peak = Math.max(peak, inFlight)
    await new Promise<void>(resolve => setTimeout(resolve, 5))
    inFlight -= 1
    return name
  }
  return Promise.all(['a', 'b', 'c', 'd'].map(name => gate.run(task(name)))).then(results => {
    assert.deepEqual(results, ['a', 'b', 'c', 'd'])
    assert.equal(peak, 2)
    // A rate-limit refusal suspends optional decisions until its retry-after passes.
    gate.throttle(60_000)
    assert.equal(gate.spare, false)
    assert.deepEqual(started, ['a', 'b', 'c', 'd'])
  })
})

test('an aborted queued decision leaves room for the next waiter', async () => {
  const gate = new DecisionGate(1)
  const first = Promise.withResolvers<void>()
  const running = gate.run(() => first.promise)
  const controller = new AbortController()
  const queued = gate.run(async () => { assert.fail('cancelled request ran') }, controller.signal)
  const next = gate.run(async () => 'next')
  controller.abort()
  await assert.rejects(queued, { name: 'AbortError' })
  first.resolve()
  assert.deepEqual(await Promise.all([running, next]), [undefined, 'next'])
  assert.equal(gate.spare, true)
})

test('a live cap is read on every use, so a settings save applies without a restart', async () => {
  let cap = 1
  const gate = new DecisionGate(() => cap)
  assert.equal(gate.maxConcurrent, 1)
  cap = 3
  assert.equal(gate.maxConcurrent, 3)
  // A non-finite reference keeps the built-in cap rather than deadlocking.
  cap = Number.NaN
  assert.equal(gate.maxConcurrent, 4)
})

test('a live settings read re-inherits defaults when a reference reads empty', () => {
  // The Host resolves live fields on every read; an unset reference must fall back to
  // the built-in default rather than erasing it with an explicit undefined.
  const settings = resolveSettings({ mode: undefined, tools: { keepAt: undefined, surface: undefined }, skills: { enabled: undefined } })
  assert.deepEqual(settings, resolveSettings())
})

test('state fitting enforces the serialized cap even with escaped task text and large metadata', () => {
  const task = 'scan this input '.concat('\"'.repeat(3000))
  const original = {
    task, turn: 1, step: 1, new_input: [task, task], recent: [],
    tools_visible: 1, tools_total: 2, hidden_tools: ['x'.repeat(2500)], loaded_skills: ['y'.repeat(2500)],
  }
  const fitted = fitState(original, 2_000)
  assert.ok(stateChars(fitted) <= 2_000)
  assert.ok(fitted.task.startsWith('scan this input '))
  assert.ok(original.new_input.length === 2)
})

test('state fitting shrinks injected context before the task', () => {
  const state = {
    task: 'keep this task',
    turn: 1,
    step: 2,
    new_input: [],
    recent: [],
    injected: {
      runtime: [{ name: 'sandbox:policy', text: 'r'.repeat(2000) }],
      skills: [{ name: 'dsh-doc', description: 's'.repeat(2000) }],
      time: 't'.repeat(1000),
    },
    tools_visible: 1,
    tools_total: 2,
  }
  const fitted = fitState(state, 1_200)
  assert.ok(stateChars(fitted) <= 1_200)
  assert.equal(fitted.task, 'keep this task')
  if (fitted.injected !== undefined) {
    assert.ok(fitted.injected.runtime?.every(section => section.text.length <= 160) ?? true)
    assert.ok(fitted.injected.skills?.every(skill => skill.description.length <= 80) ?? true)
  }
})

test('settings clamp their bounds and a step-boundary state is the smaller one', () => {
  const settings = resolveSettings({
    tools: { keepAt: 5, revealAt: -1, maxQuestions: 999.7 },
    skills: { minProbability: 2, maxCandidates: 0 },
    state: { taskChars: 10, recentItems: 900, maxChars: 1, descriptionChars: 5000 },
  })
  assert.equal(settings.tools.keepAt, 1)
  assert.equal(settings.tools.revealAt, 0)
  assert.equal(settings.tools.maxQuestions, 56)
  assert.equal(settings.skills.minProbability, 1)
  assert.equal(settings.skills.maxCandidates, 1)
  assert.equal(settings.state.taskChars, 200)
  assert.equal(settings.state.recentItems, 40)
  assert.equal(settings.state.maxChars, 2000)
  assert.equal(settings.state.descriptionChars, 1000)
  assert.deepEqual(resolveSettings(), {
    ...DEFAULT_SETTINGS,
    tools: { ...DEFAULT_SETTINGS.tools },
    skills: { ...DEFAULT_SETTINGS.skills },
    mcp: { ...DEFAULT_SETTINGS.mcp },
    state: { ...DEFAULT_SETTINGS.state },
  })
  assert.ok(FOCUS_MAX_CHARS < DEFAULT_SETTINGS.state.maxChars)
  assert.deepEqual(focusBudget(settings.state), { taskChars: 200, itemChars: 500, recentItems: 6, recentChars: 3000 })
})

test('a plural or natural-language key lands on the required property', () => {
  const schema = {
    type: 'object',
    properties: {
      symbol: { type: 'string' },
      keyword: { type: 'string' },
    },
    required: ['symbol', 'keyword'],
  }
  // `symbols` supplies the singular `symbol`; the unmatched `query` fills the
  // one remaining required slot. No tool-specific name table is involved.
  assert.deepEqual(reconcileToolArguments(schema, { symbols: ['ADBE'], query: 'ADBE AI' }), {
    symbol: 'ADBE',
    keyword: 'ADBE AI',
  })
})

test('separator and casing spellings unite on one declared property', () => {
  const schema = {
    type: 'object',
    properties: { max_tokens: { type: 'integer' } },
    required: ['max_tokens'],
  }
  assert.deepEqual(reconcileToolArguments(schema, { maxTokens: '128' }), { max_tokens: 128 })
})

test('nested objects and arrays follow the declared shapes', () => {
  const schema = {
    type: 'object',
    properties: {
      options: {
        type: 'object',
        properties: { limit: { type: 'integer' } },
        required: ['limit'],
      },
      tags: { type: 'array', items: { type: 'string' } },
    },
    required: ['options'],
  }
  assert.deepEqual(reconcileToolArguments(schema, { options: { limit: '5' }, tags: 'one' }), {
    options: { limit: 5 },
    tags: ['one'],
  })
})

test('a JSON string or one bare value is accepted for a single-argument tool', () => {
  const schema = {
    type: 'object',
    properties: { query: { type: 'string' } },
    required: ['query'],
  }
  assert.deepEqual(reconcileToolArguments(schema, '{"query":"widgets"}'), { query: 'widgets' })
  assert.deepEqual(reconcileToolArguments(schema, 'widgets'), { query: 'widgets' })
})

test('ambiguous misses are left to validation, whose hint names the expected arguments', () => {
  const schema = {
    type: 'object',
    properties: {
      queries: { type: 'array', items: { type: 'string' } },
      limit: { type: 'integer' },
    },
    required: ['queries', 'limit'],
  }
  // Two required names are missing and two surplus names arrive: guessing
  // which belongs where would be worse than reporting the schema.
  assert.deepEqual(reconcileToolArguments(schema, { foo: 1, bar: 2 }), { foo: 1, bar: 2 })
  assert.equal(parameterHint(schema), 'queries*:array<string>, limit*:integer')
})

test('a budgeted schema hint keeps required arguments ahead of optional ones', () => {
  const schema = {
    type: 'object',
    properties: {
      optional: { type: 'string' },
      symbol: { type: 'string' },
      keyword: { type: 'string' },
    },
    required: ['symbol', 'keyword'],
  }
  // Guidance trims long hints; required names must survive that trim.
  assert.equal(parameterHint(schema), 'symbol*:string, keyword*:string, optional:string')
})

test('a non-candidate surplus value does not block the one usable value', () => {
  const schema = {
    type: 'object',
    properties: {
      keyword: { type: 'string' },
      page: { type: 'number' },
      limit: { type: 'number' },
    },
    required: ['keyword'],
  }
  // A paging value cannot satisfy the string keyword, so the search term is
  // the only candidate even though two surplus values are present.
  assert.deepEqual(
    reconcileToolArguments(schema, { page: 0, limit: 20, query: 'ADBE OR ADOBE' }),
    { page: 0, limit: 20, keyword: 'ADBE OR ADOBE' },
  )
})

test('a prose option list repairs a mistyped closed-vocabulary value', () => {
  const schema = {
    type: 'object',
    properties: {
      timeframe: { type: 'string', description: 'One of 1m 5m 15m 30m 1h 1d 1w 1M (default 1d).' },
    },
  }
  // A tool that validates the list in its body publishes it only in prose;
  // one edit from a declared option is a repair, an unrelated value is not.
  assert.deepEqual(reconcileToolArguments(schema, { timeframe: '1wk' }), { timeframe: '1w' })
  assert.deepEqual(reconcileToolArguments(schema, { timeframe: '1M' }), { timeframe: '1M' })
  assert.deepEqual(reconcileToolArguments(schema, { timeframe: 'banana' }), { timeframe: 'banana' })
})

