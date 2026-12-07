/**
 * Browser-half tests that need no page: the number formats, how a record is
 * read, and what the surfaces render, through React's server renderer.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import type { DecisionRecord, DeciloopView, QuestionRecord } from '../src/shared/contract.ts'
import { DecisionBlocks, McpDecision, RiskDecision, ScaleDecision, SkillDecision, ToolDecision } from '../src/client/decisions.tsx'
import { count, decimal, duration, percent } from '../src/client/format.ts'
import { JsonCode, prettyJson } from '../src/client/json.tsx'
import type { SlotProps } from '../src/client/kit.ts'
import { en, zh, type DeciloopKey, type Translate, type TranslateParams } from '../src/client/locales.ts'
import { chipOf, groupByTurn, isNoneOption, latestScale, levelLabel, markOf, summaryOf, toolSetView } from '../src/client/record.ts'
import { DeciLoopSection } from '../src/client/section.tsx'
import { DeciLoopView } from '../src/client/view.tsx'

/** A translate function over one dictionary, interpolating `{name}` placeholders. */
const translator = (dictionary: Record<DeciloopKey, string>): Translate => (key, params: TranslateParams = {}) =>
  dictionary[key].replace(/\{(\w+)\}/gu, (_match, name: string) => String(params[name] ?? `{${name}}`))

const T = translator(en)

/** Session kit props over one projection value. */
function props(view: DeciloopView | undefined, running = false, t: Translate = T): SlotProps {
  return {
    sessionId: 's1',
    t,
    useSession: selector => selector({ running }),
    useProjection: <V, S>(_key: string, selector?: (value: V | undefined) => S): S =>
      (selector === undefined ? view as unknown as S : selector(view as V | undefined)),
  }
}

const HIDDEN = ['grep', 'web_search', 'subagent', 'edit', 'write']

const intent: DecisionRecord = {
  v: 1, id: 'i1', kind: 'intent', turn: 1, step: 1, seq: 3, time: 30, elapsedMs: 520, attempts: 1, inputTokens: 2100,
  model: 'decision-model', stateChars: 5000, relevanceOf: 'all', threshold: 0.4,
  relevance: [{ name: 'bash', pYes: 0.91 }, { name: 'read', pYes: 0.62 }, { name: 'grep', pYes: 0.28 }, { name: 'subagent', pYes: 0.04 }],
  questions: [
    {
      id: 'skill', domain: 'skills', type: 'choice', instructions: 'Which skill applies to task?', picked: 'dsh-doc',
      confidence: 0.42, confidenceSource: 'service', score: null,
      options: [{ key: 'dsh-doc', probability: 0.71 }, { key: '(no skill)', probability: 0.29 }], tail: 0,
    },
    {
      id: 'risk', domain: 'risk', type: 'score', instructions: 'What may the work change?', picked: 'edits inside the workspace',
      confidence: 0.3, confidenceSource: 'service', score: 1.4,
      options: [
        { key: '0', label: 'read-only inspection', probability: 0.1 },
        { key: '1', label: 'edits inside the workspace', probability: 0.5 },
        { key: '2', label: 'runs commands or installs', probability: 0.3 },
        { key: '3', label: 'acts on outside systems', probability: 0.08 },
        { key: '4', label: 'deletes or rewrites data', probability: 0.02 },
      ],
      tail: 0,
    },
  ],
  effects: [
    { kind: 'skill-preloaded', text: '', names: ['dsh-doc'] },
    { kind: 'tools-kept', text: '', names: ['bash', 'read'] },
  ],
  toolSet: { total: 7, kept: ['bash', 'read', 'todo_write'], hidden: HIDDEN, pinned: ['todo_write'] },
  error: null,
}

const focus: DecisionRecord = {
  ...intent,
  id: 'f1', kind: 'focus', step: 1, seq: 9, time: 1900, elapsedMs: 380, inputTokens: 900, cacheReadTokens: 720, relevanceOf: 'hidden', threshold: 0.35,
  relevance: [{ name: 'grep', pYes: 0.88 }, { name: 'github', pYes: 0.6 }, { name: 'web_search', pYes: 0.12 }, { name: 'subagent', pYes: 0.3 }],
  questions: [
    {
      id: 'next_skill', domain: 'skills', type: 'choice', instructions: 'Which skill is needed now?', picked: '(no skill)',
      confidence: 0.8, confidenceSource: 'service', score: null,
      options: [{ key: '(no skill)', probability: 0.9 }, { key: 'office', probability: 0.1 }], tail: 0,
    },
    {
      id: 'progress', domain: 'progress', type: 'score', instructions: 'How far has the agent got?', picked: 'working through the changes',
      confidence: 0.3, confidenceSource: 'service', score: 1.6,
      options: [
        { key: '0', label: 'just starting', probability: 0.05 },
        { key: '1', label: 'exploring', probability: 0.35 },
        { key: '2', label: 'working through the changes', probability: 0.45 },
        { key: '3', label: 'verifying', probability: 0.1 },
        { key: '4', label: 'finished', probability: 0.05 },
      ],
      tail: 0,
    },
  ],
  effects: [
    { kind: 'tools-revealed', text: '', names: ['grep'] },
    { kind: 'mcp-steered', text: '', names: ['github'] },
  ],
  toolSet: { total: 7, kept: ['bash', 'read', 'todo_write', 'grep'], hidden: HIDDEN.filter(name => name !== 'grep'), pinned: ['todo_write'] },
  exchange: {
    wire: 'chat',
    request: { model: 'local-model', messages: [{ role: 'user', content: 'decide' }] },
    response: { choices: [{ message: { role: 'assistant', content: '{"answers":{}}' } }] },
  },
  error: null,
}

const failed: DecisionRecord = {
  ...intent, id: 'x1', kind: 'focus', step: 2, seq: 15, time: 3000, elapsedMs: 40, inputTokens: null, threshold: null,
  relevance: [], questions: [], effects: [{ kind: 'failed', text: '', names: [] }], toolSet: null,
  error: { code: 'AUTH', message: 'no bearer token' },
}

const view: DeciloopView = {
  decisions: [intent, focus, failed],
  active: null,
  stats: { decisions: 3, failures: 1, inputTokens: 3000, elapsedMs: 940, hiddenShare: 0.5, skillsPreloaded: 1, mcpActivated: 0, toolsRevealed: 1 },
}

/** The text of a server-rendered tree, tags dropped. */
function textOf(markup: string): string {
  return markup.replace(/<style[\s\S]*?<\/style>/gu, '').replace(/<[^>]+>/gu, ' ')
}

test('numbers read short and steady', () => {
  assert.equal(percent(0.913), '91%')
  assert.equal(percent(0.072), '7.2%')
  assert.equal(percent(0), '0%')
  assert.equal(percent(2), '100%')
  assert.equal(duration(410), '410 ms')
  assert.equal(duration(1234), '1.2 s')
  assert.equal(duration(75_000), '1m 15s')
  assert.equal(count(940), '940')
  assert.equal(count(1200), '1.2k')
  assert.equal(count(25_000), '25k')
  assert.equal(count(1_500_000), '1.5M')
  assert.equal(decimal(0.6), '0.60')
})

test('the exchange renders pretty JSON with typed tokens', () => {
  assert.equal(prettyJson({ a: [1, false, null] }), '{\n  "a": [\n    1,\n    false,\n    null\n  ]\n}')
  const markup = renderToStaticMarkup(<JsonCode data={{ state: { task: 'scan' }, count: 3, ok: true, none: null }} label="Sent JSON" />)
  assert.match(markup, /class="dlv-json"/u)
  assert.match(markup, /aria-label="Sent JSON"/u)
  assert.match(markup, /class="dlv-jsonKey">&quot;state&quot;/u)
  assert.match(markup, /class="dlv-jsonString">&quot;scan&quot;/u)
  assert.match(markup, /class="dlv-jsonNumber">3/u)
  assert.match(markup, /class="dlv-jsonBoolean">true/u)
  assert.match(markup, /class="dlv-jsonNull">null/u)
})

test('decisions group by turn in the order they ran', () => {
  const groups = groupByTurn([intent, focus, failed, { ...focus, id: 'f2', turn: 2 }])
  assert.deepEqual(groups.map(group => group.turn), [1, 2])
  assert.deepEqual(groups[0]?.records.map(record => record.id), ['i1', 'f1', 'x1'])
  assert.deepEqual(groups[1]?.records.map(record => record.id), ['f2'])
})

test('each scored tool is marked by what its decision did with it', () => {
  assert.deepEqual(markOf(intent, 'bash'), { tone: 'accent', dim: false, server: false, status: 'status.kept' })
  assert.deepEqual(markOf(intent, 'grep'), { tone: 'neutral', dim: true, server: false, status: 'status.cut' })
  assert.deepEqual(markOf(focus, 'grep'), { tone: 'success', dim: false, server: false, status: 'status.revealed' })
  assert.deepEqual(markOf(focus, 'github'), { tone: 'accent', dim: false, server: true, status: 'status.steered' })
  // A hidden tool that stayed hidden: faint, with nothing after its percentage.
  assert.deepEqual(markOf(focus, 'web_search'), { tone: 'neutral', dim: true, server: false, status: null })
  // A server that stayed out of reach reads as a server.
  assert.deepEqual(markOf({ ...focus, effects: [], relevance: [{ name: 'github', pYes: 0.1 }] }, 'github'), { tone: 'neutral', dim: true, server: true, status: null })
  assert.equal(markOf(failed, 'bash').dim, true)
})

test("outcomes and levels are named in the reader's language", () => {
  assert.deepEqual(chipOf(intent.effects[0]!, T), { icon: 'book', tone: 'accent', text: 'Loaded skill dsh-doc' })
  assert.equal(chipOf({ kind: 'tools-kept', text: '', names: [] }, T).text, 'No relevant tools matched')
  assert.equal(chipOf(focus.effects[1]!, T).text, 'On-demand MCP: github')
  assert.equal(chipOf(focus.effects[0]!, translator(zh)).text, '恢复 grep')
  assert.equal(summaryOf(intent, T), '2 / 6 active · Loaded skill dsh-doc')
  assert.equal(summaryOf(focus, T), 'Restored grep · On-demand MCP: github')
  assert.equal(summaryOf(failed, T), 'Decision failed · full toolset retained')
  assert.equal(summaryOf({ ...focus, effects: [{ kind: 'unchanged', text: '', names: [] }] }, T), 'Toolset unchanged')
  // A router focus that selected the same candidates reads as unchanged...
  const keptSame: DecisionRecord = {
    ...focus,
    effects: [{ kind: 'tools-kept', text: '', names: ['bash', 'read'] }],
    toolSet: { total: 7, kept: ['bash', 'read', 'todo_write'], hidden: HIDDEN, pinned: ['todo_write'] },
  }
  assert.equal(summaryOf(keptSame, T, intent), 'Toolset unchanged')
  // ...and one that narrowed the candidates names what it kept.
  const narrowed: DecisionRecord = {
    ...keptSame,
    effects: [{ kind: 'tools-kept', text: '', names: ['bash'] }],
    toolSet: { total: 7, kept: ['bash', 'todo_write'], hidden: ['read', ...HIDDEN], pinned: ['todo_write'] },
  }
  assert.equal(summaryOf(narrowed, T, intent), 'Kept bash')
  assert.deepEqual(toolSetView(intent.toolSet!), { kept: ['bash', 'read'], hidden: HIDDEN, total: 6 })
  assert.equal(levelLabel('risk', '1', 'fallback', translator(zh)), '修改工作区文件')
  assert.equal(levelLabel('progress', '4', 'fallback', T), 'almost done')
  assert.equal(levelLabel('risk', '9', 'fallback', T), 'fallback')
  assert.equal(isNoneOption('(no skill)'), true)
  assert.equal(isNoneOption('dsh-doc'), false)
  assert.equal(latestScale(view.decisions, 'progress')?.id, 'progress')
  assert.equal(latestScale(view.decisions, 'risk')?.id, 'risk')
  assert.equal(latestScale([failed], 'risk'), undefined)
})

test('the View renders the feed with the latest decision open', () => {
  const markup = renderToStaticMarkup(<DeciLoopView {...props(view, true)} />)
  const text = textOf(markup)
  assert.match(markup, /class="dlv-root"/u)
  assert.match(markup, /data-conversation-composer-overlay=""/u)
  assert.match(markup, /class="dlv-kpis"/u)
  assert.match(text, /Running · auto-routing steps/u)
  assert.match(text, /3 decisions/u)
  assert.match(text, /313 ms/u)
  assert.match(text, /1 failed/u)
  assert.match(text, /Turn 1/u)
  // The first card is folded to one line; the last is open with its fault.
  assert.equal((markup.match(/class="dlv-toggle" aria-expanded="true"/gu) ?? []).length, 1)
  assert.match(text, /Initial decision/u)
  assert.match(text, /2 \/ 6 active · Loaded skill dsh-doc/u)
  assert.match(text, /Step re-evaluation/u)
  assert.match(text, /Decision request failed · AUTH/u)
  assert.match(text, /no bearer token/u)
  // Styles ride inside the root.
  assert.equal((markup.match(/<style>/gu) ?? []).length, 2)
})

test('an older decision opens when it is the one selected', () => {
  // A selected id that no longer exists falls back to following the latest.
  const markup = renderToStaticMarkup(<DeciLoopView {...props({ ...view, decisions: [focus] })} />)
  const text = textOf(markup)
  assert.match(text, /Restored grep/u)
  assert.match(text, /91%|88%/u)
  // Cache reads show as a share of the decision's input, not a token count.
  assert.match(text, /80% cache hit/u)
  assert.match(text, /Restore threshold 35%/u)
  assert.match(text, /Hidden tools re-scored/u)
  assert.match(text, /3 \/ 6 active/u)
  assert.match(text, /Skill selection/u)
  assert.match(text, /confidence 0\.80/u)
  assert.match(text, /Progress/u)
  assert.match(text, /implementing changes/u)
  // The JSON exchange replaces the old question list, and opens on demand.
  assert.match(text, /View request \/ response JSON/u)
})

/** An MCP choice as a decision record carries it. */
const mcpQuestion: QuestionRecord = {
  id: 'mcp', domain: 'mcp', type: 'choice', instructions: 'Which server holds the tools the task needs?', picked: 'github',
  confidence: 0.66, confidenceSource: 'service', score: null,
  options: [{ key: 'github', label: 'github', probability: 0.72 }, { key: '(no server)', probability: 0.28 }], tail: 0,
}

test('each decision domain renders as its own block', () => {
  const tool = renderToStaticMarkup(<ToolDecision record={intent} t={T} />)
  assert.match(textOf(tool), /Tool filtering/u)
  assert.match(textOf(tool), /Keep threshold 40%/u)
  assert.match(textOf(tool), /Active toolset/u)
  assert.match(textOf(tool), /bash/u)
  // The fixed/protected tool stays out of what the reader sees.
  assert.doesNotMatch(textOf(tool), /todo_write/u)
  const skill = renderToStaticMarkup(<SkillDecision record={intent} question={intent.questions[0]!} t={T} />)
  assert.match(textOf(skill), /Skill selection/u)
  assert.match(textOf(skill), /confidence 0\.42/u)
  assert.match(textOf(skill), /Loaded: dsh-doc/u)
  const mcp = renderToStaticMarkup(<McpDecision record={{ ...intent, effects: [...intent.effects, { kind: 'mcp-activated', text: '', names: ['github'] }] }} question={mcpQuestion} t={T} />)
  assert.match(textOf(mcp), /MCP selection/u)
  assert.match(textOf(mcp), /github/u)
  assert.match(textOf(mcp), /kept/u)
  const risk = renderToStaticMarkup(<RiskDecision question={intent.questions[1]!} t={T} />)
  assert.match(textOf(risk), /Risk level/u)
  assert.match(textOf(risk), /edits inside workspace/u)
  // A question that is not a scale leaves the dispatcher empty-handed.
  assert.equal(renderToStaticMarkup(<ScaleDecision question={intent.questions[0]!} t={T} />), '')
  // A skill nobody settled on says so instead of naming a load that never happened.
  const quiet = renderToStaticMarkup(<SkillDecision record={focus} question={focus.questions[0]!} t={T} />)
  assert.match(textOf(quiet), /Not needed/u)
})

test('the tool decision highlights selected rows without repeating candidates', () => {
  const markup = renderToStaticMarkup(<ToolDecision record={intent} t={T} />)
  // The ratio ring frames the toolset; the scored rows are the one place the
  // candidates are drawn, and the selected rows carry the highlight.
  assert.match(markup, /class="dl-ring"/u)
  assert.match(markup, /class="dl-ringVal">2\/6</u)
  assert.doesNotMatch(markup, /class="dl-picks"/u)
  assert.doesNotMatch(markup, /class="dl-toolRank"/u)
  assert.equal((markup.match(/class="dl-tool"/gu) ?? []).length, 0)
  assert.equal((markup.match(/data-selected="true"/gu) ?? []).length, 2)
  assert.match(markup, /data-selected="false"/u)
  // Probability bars carry no threshold line at the start or in the middle.
  assert.doesNotMatch(markup, /class="dl-cut"/u)
  const skill = renderToStaticMarkup(<SkillDecision record={intent} question={intent.questions[0]!} t={T} />)
  assert.doesNotMatch(skill, /class="dl-cut"/u)
  const progress = renderToStaticMarkup(<ScaleDecision question={focus.questions[1]!} t={T} />)
  assert.doesNotMatch(progress, /class="dl-knob"/u)
  // A folded card previews the tools its decision selected.
  const feed = renderToStaticMarkup(<DeciLoopView {...props(view, true)} />)
  assert.match(feed, /class="dlv-picks"/u)
  assert.match(feed, /class="dlv-pick"/u)
  assert.match(textOf(feed), /Selected tools/u)
})

test('the blocks of one decision lay out with the tool decision spanning the row', () => {
  const rich: DecisionRecord = { ...intent, questions: [intent.questions[0]!, mcpQuestion, intent.questions[1]!] }
  const markup = renderToStaticMarkup(<DecisionBlocks record={rich} t={T} />)
  const text = textOf(markup)
  assert.match(text, /Tool filtering/u)
  assert.match(text, /Skill selection/u)
  assert.match(text, /MCP selection/u)
  assert.match(text, /Risk level/u)
  assert.equal((markup.match(/class="dl-block"/gu) ?? []).length, 4)
  assert.equal((markup.match(/data-span="full"/gu) ?? []).length, 1)
})

test('a request-triggered decision names the need the main model stated', () => {
  const requested: DecisionRecord = { ...focus, id: 'r1', trigger: 'request', request: 'read PDF invoices' }
  const asked: DeciloopView = {
    decisions: [requested],
    active: requested,
    stats: { ...view.stats, decisions: 1, failures: 0 },
  }
  const text = textOf(renderToStaticMarkup(<DeciLoopView {...props(asked, true)} />))
  assert.match(text, /On request/u)
  assert.match(text, /Model request/u)
  assert.match(text, /read PDF invoices/u)
})

test('the View explains an empty session', () => {
  const empty: DeciloopView = { decisions: [], active: null, stats: { decisions: 0, failures: 0, inputTokens: 0, elapsedMs: 0, hiddenShare: 0, skillsPreloaded: 0, mcpActivated: 0, toolsRevealed: 0 } }
  assert.match(textOf(renderToStaticMarkup(<DeciLoopView {...props(empty)} />)), /Send a message to trace tool filtering/u)
  assert.match(textOf(renderToStaticMarkup(<DeciLoopView {...props(undefined)} />)), /holds no DeciLoop records/u)
  const chinese = textOf(renderToStaticMarkup(<DeciLoopView {...props(view, false, translator(zh))} />))
  assert.match(chinese, /首步决策/u)
  assert.match(chinese, /步后重评/u)
  assert.match(chinese, /已启用 2 \/ 6 · 加载技能 dsh-doc/u)
  assert.match(chinese, /平均精简工具/u)
  assert.match(chinese, /空闲/u)
})

test('the panel section summarizes the latest decision and stays away when there is none', () => {
  assert.equal(renderToStaticMarkup(<DeciLoopSection {...props(undefined)} />), '')
  const text = textOf(renderToStaticMarkup(<DeciLoopSection {...props(view)} />))
  assert.match(text, /Toolset/u)
  assert.match(text, /3 \/ 6 active/u)
  assert.match(text, /edits inside workspace/u)
  // The model now in force names itself; an idle turn falls back to the last decision.
  assert.match(text, /Decision model/u)
  assert.match(text, /decision-model/u)
  // The panel keeps no scale row of its own.
  assert.doesNotMatch(text, /implementing changes/u)
  // The latest decision failed: the line says so, in the error color.
  assert.match(text, /Decision failed · full toolset retained/u)
  assert.match(text, /3 decisions/u)
  assert.match(text, /3\.0k tokens · 313 ms avg/u)
})
