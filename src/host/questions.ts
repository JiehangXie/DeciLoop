/**
 * The questions DeciLoop asks and how their answers change what the model can reach.
 *
 * Three domains are decided. Tools are scored one by one: for each tool a
 * yes/no question asks whether the agent will need it, which gives every tool
 * its own relevance instead of one peaked ranking. MCP servers and skills are
 * a single choice each, because a request rarely involves more than one. The
 * state is read once per request however many questions it carries, so the
 * per-tool questions cost little beyond their own text.
 * @module deciloop/host/questions
 */

import type { DecisionDomain, EffectRecord, ToolScore } from '../shared/contract.ts'
import { RISK_LEVELS } from '../shared/levels.ts'
import type { NormalizedAnswer, NormalizedChoice, NoulQuestion, SystemOneQuestion } from '../protocol/index.ts'
import { effect } from './record.ts'
import { summarize, type Catalog, type ServerEntry } from './catalog.ts'
import { PROTECTED_TOOLS, UNRESTRICTABLE_TOOLS, type Settings } from './settings.ts'

/** Option meaning "nothing of this domain is needed". */
export const NONE_SKILL = '(no skill)';
export const NONE_SERVER = '(no server)';

/** One question other than a per-tool score, with what it is about. */
export interface QuestionSpec {
  readonly id: string;
  readonly domain: DecisionDomain;
  readonly question: SystemOneQuestion;
  /** Display names for option keys. */
  readonly labels?: Readonly<Record<string, string>>;
}

/** The questions of one decision. */
export interface DecisionPlan {
  /** Every question of the request, keyed by question name. */
  readonly questions: Readonly<Record<string, SystemOneQuestion>>;
  /** The questions the record lists, in display order. */
  readonly specs: readonly QuestionSpec[];
  /** Tool and server names the yes/no questions score. */
  readonly scored: readonly string[];
  readonly targets: ReadonlyMap<string, { readonly name: string; readonly kind: 'tool' | 'server' }>;
}

/** What an intent decision changed. */
export interface IntentOutcome {
  /** Tools left visible: pinned tools, tools rated relevant, and the tools of chosen servers. */
  readonly kept: readonly string[];
  /** Scored tools, most relevant first. */
  readonly relevance: readonly ToolScore[];
  /** Skills to load before the model's first step. */
  readonly skills: readonly string[];
  /** On-demand MCP servers the model is told to load. */
  readonly steer: readonly string[];
  readonly effects: readonly EffectRecord[];
}

/** What a step-boundary decision changed. Reveal-only: tools never leave the list mid-turn. */
export interface FocusOutcome {
  /** Hidden tools that return to the list. */
  readonly reveal: readonly string[];
  readonly relevance: readonly ToolScore[];
  readonly skills: readonly string[];
  readonly steer: readonly string[];
  readonly effects: readonly EffectRecord[];
}

/** The answers of one request. */
export type Answers = Readonly<Record<string, NormalizedAnswer | undefined>>;

const levelLabels = (levels: readonly string[]): Readonly<Record<string, string>> =>
  Object.fromEntries(levels.map((level, index) => [String(index), level]))

/** Names of the tools a decision may hide: harness tools that are neither pinned, unrestricted, nor an MCP loader. */
const decided = (catalog: Catalog, settings: Settings): readonly string[] =>
  catalog.tools
    .filter(tool => tool.server === undefined && tool.loader !== true
      && !PROTECTED_TOOLS.includes(tool.name) && !UNRESTRICTABLE_TOOLS.includes(tool.name))
    .map(tool => tool.name)

const reservedIds = new Set(['mcp', 'skill', 'risk', 'next_skill'])
const CHOICE_MARGIN = 0.10

function addScore(
  questions: Record<string, SystemOneQuestion>,
  targets: Map<string, { name: string; kind: 'tool' | 'server' }>,
  name: string,
  kind: 'tool' | 'server',
  question: NoulQuestion,
): void {
  let id = name
  while (reservedIds.has(id) || Object.hasOwn(questions, id)) id = `${kind}:${id}`
  questions[id] = question
  targets.set(id, { name, kind })
}

/** The choice question over every skill, when skills are enabled and any are offered. */
function skillQuestion(id: string, instructions: string, skills: readonly { name: string; description: string }[], settings: Settings): readonly QuestionSpec[] {
  if (!settings.skills.enabled || skills.length === 0) return []
  return [{
    id,
    domain: 'skills',
    question: {
      type: 'choice',
      instructions,
      criteria: {
        ...boundedCriteria(skills.map(skill => [skill.name, summarize(skill.description, settings.state.descriptionChars)]),
          settings.skills.maxCandidates, 26_000),
        [NONE_SKILL]: 'No skill matches the task',
      },
    },
  }]
}

/**
 * The questions of an intent decision, which runs before the first step of a turn.
 * @param catalog - what the agent can reach.
 * @param settings - the configuration.
 * @returns one yes/no question per decided tool, then the server, skill, and risk questions.
 */
export function intentPlan(catalog: Catalog, settings: Settings): DecisionPlan {
  const questions: Record<string, SystemOneQuestion> = Object.create(null)
  const targets = new Map<string, { name: string; kind: 'tool' | 'server' }>()
  const specs: QuestionSpec[] = []
  const scored = decided(catalog, settings).slice(0, settings.tools.maxQuestions)
  for (const name of scored) {
    const tool = catalog.tools.find(entry => entry.name === name)
    const description = summarize(tool?.description ?? '', settings.state.descriptionChars)
    addScore(questions, targets, name, 'tool', {
      type: 'noul', instructions: `Need tool \`${name}\` to complete the task? ${description}`,
    })
  }
  const servers = catalog.servers.filter(server => server.toolNames.length > 0 || server.onDemand)
  if (settings.mcp.enabled && servers.length > 0) {
    specs.push({
      id: 'mcp',
      domain: 'mcp',
      question: {
        type: 'choice',
        instructions: `Which MCP server has tools needed for \`task\`? Use ${NONE_SERVER} if none apply.`,
        criteria: {
          ...boundedCriteria(servers.map(server => [server.name, describeServer(server, settings.state.descriptionChars)]), 254, 18_000),
          [NONE_SERVER]: 'The task uses none of these servers',
        },
      },
    })
  }
  specs.push(...skillQuestion('skill',
    `Which skill applies to \`task\`? Use ${NONE_SKILL} if none apply.`,
    catalog.skills, settings))
  if (settings.askRisk) {
    specs.push({
      id: 'risk',
      domain: 'risk',
      question: {
        type: 'score',
        instructions: 'What is the most consequential effect the work in `task` may have?',
        criteria: [...RISK_LEVELS],
      },
      labels: levelLabels(RISK_LEVELS),
    })
  }
  for (const spec of specs) questions[spec.id] = spec.question
  return { questions, specs, scored, targets }
}

function boundedCriteria(entries: readonly (readonly [string, string])[], limit: number, maxChars: number): Record<string, string> {
  const result: [string, string][] = []
  let chars = 0
  for (const [key, description] of entries) {
    if (result.length >= limit) break
    const size = JSON.stringify(key).length + JSON.stringify(description).length + 2
    if (chars + size > maxChars) continue
    result.push([key, description])
    chars += size
  }
  return Object.fromEntries(result)
}

/** Describe a server for its option. */
function describeServer(server: ServerEntry, descriptionChars: number): string {
  if (server.onDemand) return `On-demand tools of MCP server ${server.name}; the model loads them by name`;
  const names = server.toolNames.map(name => name.slice(`mcp__${server.name}__`.length))
  const shown = names.slice(0, 8).join(', ');
  return `${names.length} tool${names.length === 1 ? '' : 's'}: ${shown}${names.length > 8 ? ', …' : ''}`.slice(0, descriptionChars);
}

/** The probability of yes a yes/no question received. */
function pYesOf(answer: NormalizedAnswer | undefined): number | undefined {
  return answer?.type === 'noul' ? answer.pYes : undefined
}

/** Scores of the items a plan asked about, most relevant first; items that received no answer are left out. */
function scoresOf(answers: Answers, targets: DecisionPlan['targets']): readonly (ToolScore & { readonly kind: 'tool' | 'server' })[] {
  return [...targets].flatMap(([id, target]) => {
    const pYes = pYesOf(answers[id])
    return pYes === undefined ? [] : [{ ...target, pYes }]
  }).sort((left, right) => right.pYes - left.pYes)
}

/** Options sorted by probability, highest first, without the named keys. */
function ranked(answer: NormalizedChoice, exclude: readonly string[]): readonly { key: string; probability: number }[] {
  return answer.options
    .filter(option => !exclude.includes(option.key))
    .sort((left, right) => right.probability - left.probability)
}

/** The option the answer settles on, when it is not a "none" option and clears a probability. */
function settled(answer: NormalizedChoice | undefined, none: string, minProbability: number): string | undefined {
  if (answer === undefined) return undefined
  const [top, runnerUp] = ranked(answer, [])
  return top !== undefined && top.key !== none && top.key === answer.choice
    && top.probability >= minProbability && top.probability - (runnerUp?.probability ?? 0) >= CHOICE_MARGIN ? top.key : undefined
}

/** Every option that is not the named "none" key and clears a probability. */
function settledAll(answer: NormalizedChoice, none: string, minProbability: number): readonly string[] {
  return ranked(answer, [none]).filter(option => option.probability >= minProbability).map(option => option.key)
}

/** The choice answer of one question, when it is a choice. */
function choiceOf(answers: Answers, id: string): NormalizedChoice | undefined {
  const answer = answers[id]
  return answer?.type === 'choice' ? answer : undefined
}

/**
 * Turn the answers of an intent decision into what stays in reach.
 * @param answers - the normalized answers, keyed by question name.
 * @param plan - the plan the answers belong to.
 * @param catalog - the catalog the plan was built from.
 * @param settings - the configuration.
 * @returns the tools left visible, their scores, the skills to load, and the servers to steer toward.
 */
export function applyIntent(answers: Answers, plan: DecisionPlan, catalog: Catalog, settings: Settings): IntentOutcome {
  const relevance = scoresOf(answers, plan.targets)
  const visible = new Set(catalog.tools.map(tool => tool.name))
  const kept = new Set(catalog.tools
    .filter(tool => PROTECTED_TOOLS.includes(tool.name) || tool.loader === true || UNRESTRICTABLE_TOOLS.includes(tool.name))
    .map(tool => tool.name))
  const effects: EffectRecord[] = []
  const rated = relevance.filter(score => score.pYes >= settings.tools.keepAt).map(score => score.name)
  for (const name of rated) if (visible.has(name)) kept.add(name)
  const answered = new Set(relevance.map(score => score.name))
  for (const name of decided(catalog, settings)) if (!answered.has(name)) kept.add(name)
  const mcp = choiceOf(answers, 'mcp')
  const [top, runnerUp] = mcp === undefined ? [] : ranked(mcp, [])
  const confident = top !== undefined && top.key === mcp?.choice
    && top.probability >= settings.mcp.minProbability && top.probability - (runnerUp?.probability ?? 0) >= CHOICE_MARGIN
  const chosenServers = !confident || mcp === undefined
    ? catalog.servers.filter(server => !server.onDemand).map(server => server.name)
    : top.key === NONE_SERVER ? [] : settledAll(mcp, NONE_SERVER, settings.mcp.minProbability)
  const offeredServers = new Set(mcp?.options.map(option => option.key))
  for (const server of catalog.servers) {
    if (!offeredServers.has(server.name)) for (const name of server.toolNames) kept.add(name)
  }
  const steer: string[] = []
  const activated: string[] = []
  for (const name of chosenServers) {
    const server = catalog.servers.find(entry => entry.name === name)
    if (server === undefined) continue
    if (server.onDemand) steer.push(name)
    else {
      activated.push(name)
      for (const tool of server.toolNames) kept.add(tool)
    }
  }
  if (steer.length > 0) effects.push(effect('mcp-steered', `Asked the model to load the on-demand tools of MCP server ${steer.join(', ')}`, steer))
  if (activated.length > 0) effects.push(effect('mcp-activated', `Kept the tools of MCP server ${activated.join(', ')}`, activated))
  const skill = settings.skills.enabled ? settled(choiceOf(answers, 'skill'), NONE_SKILL, settings.skills.minProbability) : undefined
  if (skill !== undefined) effects.push(effect('skill-preloaded', `Loaded skill ${skill}`, [skill]))
  effects.push(effect('tools-kept', rated.length === 0 ? 'No tool rated relevant' : `Kept ${rated.join(', ')}`, rated))
  return { kept: [...kept], relevance, skills: skill === undefined ? [] : [skill], steer, effects }
}

/**
 * The questions of a step-boundary decision: only what is out of reach is asked about.
 * @param catalog - what the agent could reach.
 * @param settings - the configuration.
 * @param hidden - tools currently hidden.
 * @param loadedSkills - skills whose instructions are already in the conversation.
 * @param steered - on-demand servers the model was already told to load.
 * @param replace - whether this decision selects the next step's candidates.
 * @returns one yes/no question per hidden tool and server, then the skill question.
 */
export function focusPlan(
  catalog: Catalog,
  settings: Settings,
  hidden: ReadonlySet<string>,
  loadedSkills: ReadonlySet<string>,
  steered: ReadonlySet<string>,
  replace = false,
): DecisionPlan {
  const questions: Record<string, SystemOneQuestion> = Object.create(null)
  const targets = new Map<string, { name: string; kind: 'tool' | 'server' }>()
  const specs: QuestionSpec[] = []
  const timeframe = replace ? 'the very next step' : 'a coming step'
  const question = (candidate: string, description: string): NoulQuestion => ({
    type: 'noul', instructions: `Given \`task\` and \`previous_step\`, will ${timeframe} call ${candidate}? ${description}`,
  })
  const hiddenTools = catalog.tools.filter(tool => hidden.has(tool.name) && tool.server === undefined && tool.loader !== true)
  const servers = settings.mcp.enabled ? catalog.servers.filter(server => server.onDemand
    ? !steered.has(server.name)
    : server.toolNames.some(name => hidden.has(name))) : []
  for (const tool of hiddenTools.slice(0, settings.tools.maxQuestions)) {
    addScore(questions, targets, tool.name, 'tool',
      question(`tool \`${tool.name}\``, summarize(tool.description, settings.state.descriptionChars)))
  }
  for (const server of servers.slice(0, settings.tools.maxQuestions - targets.size)) {
    addScore(questions, targets, server.name, 'server',
      question(`tools from MCP server \`${server.name}\``, describeServer(server, settings.state.descriptionChars)))
  }
  if (!replace) {
    specs.push(...skillQuestion('next_skill',
      `Which unloaded skill is needed now, given \`task\` and recent work? Use ${NONE_SKILL} if none apply.`,
      catalog.skills.filter(skill => !loadedSkills.has(skill.name)), settings))
  }
  for (const spec of specs) questions[spec.id] = spec.question
  return { questions: { ...questions }, specs, scored: [...targets.values()].map(target => target.name), targets }
}

/**
 * The questions of an explicit capability request: what is still out of reach
 * that the agent just said it needs. Unlike a step-boundary plan this does not
 * depend on new tool evidence, and it scores hidden candidates only, so the
 * request opens what it asks for without re-scoring the whole task.
 * @param catalog - what the agent could reach.
 * @param settings - the configuration.
 * @param hidden - tools currently out of reach.
 * @param loadedSkills - skills whose instructions are already in the conversation.
 * @param steered - on-demand servers the model was already told to load.
 * @returns one yes/no question per hidden tool and server, then the skill question.
 */
export function requestPlan(
  catalog: Catalog,
  settings: Settings,
  hidden: ReadonlySet<string>,
  loadedSkills: ReadonlySet<string>,
  steered: ReadonlySet<string>,
): DecisionPlan {
  const questions: Record<string, SystemOneQuestion> = Object.create(null)
  const targets = new Map<string, { readonly name: string; readonly kind: 'tool' | 'server' }>()
  const specs: QuestionSpec[] = []
  const question = (candidate: string, description: string): NoulQuestion => ({
    type: 'noul', instructions: `Does the very next step need ${candidate} to satisfy \`request\`? ${description}`,
  })
  const hiddenTools = catalog.tools.filter(tool => hidden.has(tool.name) && tool.server === undefined
    && tool.loader !== true && !PROTECTED_TOOLS.includes(tool.name) && !UNRESTRICTABLE_TOOLS.includes(tool.name))
  const servers = settings.mcp.enabled ? catalog.servers.filter(server => server.onDemand
    ? !steered.has(server.name)
    : server.toolNames.some(name => hidden.has(name))) : []
  for (const tool of hiddenTools.slice(0, settings.tools.maxQuestions)) {
    addScore(questions, targets, tool.name, 'tool',
      question(`tool \`${tool.name}\``, summarize(tool.description, settings.state.descriptionChars)))
  }
  for (const server of servers.slice(0, settings.tools.maxQuestions - targets.size)) {
    addScore(questions, targets, server.name, 'server',
      question(`tools from MCP server \`${server.name}\``, describeServer(server, settings.state.descriptionChars)))
  }
  specs.push(...skillQuestion('next_skill',
    `Which unloaded skill is needed now for \`request\`? Use ${NONE_SKILL} if none apply.`,
    catalog.skills.filter(skill => !loadedSkills.has(skill.name)), settings))
  for (const spec of specs) questions[spec.id] = spec.question
  return { questions: { ...questions }, specs, scored: [...targets.values()].map(target => target.name), targets }
}

/**
 * Turn the answers of a step-boundary decision into reveals.
 * @param answers - the normalized answers, keyed by question name.
 * @param plan - the plan the answers belong to.
 * @param catalog - the catalog the plan was built from.
 * @param settings - the configuration.
 * @param hidden - tools currently hidden.
 * @returns the tools that return to the list, their scores, skills to load, and servers to steer toward.
 */
export function applyFocus(answers: Answers, plan: DecisionPlan, catalog: Catalog, settings: Settings, hidden: ReadonlySet<string>, replace = false): FocusOutcome {
  const effects: EffectRecord[] = []
  const relevance = scoresOf(answers, plan.targets)
  const reveal = new Set<string>()
  const steer: string[] = []
  for (const score of relevance) {
    if (score.pYes < settings.tools.revealAt) break
    if (score.kind === 'tool') {
      if (hidden.has(score.name)) reveal.add(score.name)
      continue
    }
    const server = catalog.servers.find(entry => entry.name === score.name)
    if (server === undefined) continue
    if (server.onDemand) steer.push(server.name)
    else for (const name of server.toolNames) if (hidden.has(name)) reveal.add(name)
  }
  if (replace) effects.push(effect('tools-kept', `Selected for the next step: ${[...reveal].join(', ')}`, [...reveal]))
  else if (reveal.size > 0) effects.push(effect('tools-revealed', `Revealed ${[...reveal].join(', ')}`, [...reveal]))
  if (steer.length > 0) effects.push(effect('mcp-steered', `Asked the model to load the on-demand tools of MCP server ${steer.join(', ')}`, steer))
  const skill = settings.skills.enabled ? settled(choiceOf(answers, 'next_skill'), NONE_SKILL, settings.skills.minProbability) : undefined
  if (skill !== undefined) effects.push(effect('skill-preloaded', `Loaded skill ${skill}`, [skill]))
  if (effects.length === 0) effects.push(effect('unchanged', 'No change'))
  return { reveal: [...reveal], relevance, skills: skill === undefined ? [] : [skill], steer, effects }
}
