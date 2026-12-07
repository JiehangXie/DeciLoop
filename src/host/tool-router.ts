import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError, type ContentBlock, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool, RUN_CODE_NAME, ToolArgsError, ToolNotFoundError, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { summarize } from './catalog.ts'
import { PROTECTED_TOOLS, TOOL_ROUTER_NAME } from './settings.ts'
import { compactToolResult, readToolResult, type ToolResults } from './tool-results.ts'
import { declarationsOf, hasTool, narrowToolSet, type ToolSet } from './tool-set.ts'

const PAGE_SIZE = 8
const GUIDANCE_SIZE = 5
// Routing must amortize the router declaration plus discovery and decision input.
const NATIVE_SCHEMA_RATIO = 2

const schemaChars = ({ name, description, parameters }: ToolDefinition): number =>
  JSON.stringify({ name, description, parameters }).length

/** A JSON object, or undefined for anything else. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** A compact type name for one argument schema. */
function typeHint(schema: unknown): string {
  const node = recordOf(schema)
  if (node === undefined) return 'any'
  if (Array.isArray(node.enum)) return node.enum.map(String).join('|')
  const type = node.type
  if (type === 'array') {
    const items = recordOf(node.items)
    return `array<${typeof items?.type === 'string' ? items.type : 'any'}>`
  }
  return typeof type === 'string' ? type : 'any'
}

/**
 * Argument names a tool accepts, with `*` marking a required one. The main
 * model reaches tools only through this router, so a list result must carry
 * enough shape to call one without guessing its argument names.
 */
function parameterHint(parameters: Record<string, unknown>): string {
  const properties = recordOf(parameters.properties)
  if (properties === undefined || Object.keys(properties).length === 0) return ''
  const required = new Set(Array.isArray(parameters.required)
    ? parameters.required.filter((name): name is string => typeof name === 'string')
    : [])
  return Object.entries(properties)
    .map(([name, schema]) => `${name}${required.has(name) ? '*' : ''}:${typeHint(schema)}`)
    .join(', ')
}

/** Give the main model enough of the selected tool schemas to call through the router directly. */
export function routedToolGuidance(declarations: readonly ToolDefinition[], ranked: readonly string[]): string {
  const byName = new Map(declarations.map(tool => [tool.name, tool]))
  const hints = ranked.slice(0, GUIDANCE_SIZE).flatMap(name => {
    const tool = byName.get(name)
    if (tool === undefined) return []
    return [{ name, args: parameterHint(tool.parameters).slice(0, 160), description: summarize(tool.description, 72) }]
  })
  return hints.length === 0 ? '' : `Suggested tools (\`*\` marks required args): ${JSON.stringify(hints)}. `
    + `Call a matching tool directly via ${TOOL_ROUTER_NAME} with operation "call", name and args. Search only when a needed capability is missing.`
}

interface RouteSnapshot {
  readonly captured: ToolSet
  readonly pool: ReadonlySet<string>
  readonly candidates: ReadonlySet<string> | undefined
  readonly partialSearch: boolean
}

/** Prefer complete matches, then rank partial matches for budgeted follow's discovery fallback. */
function searchTools(available: readonly ToolDefinition[], terms: readonly string[], partial: boolean): readonly ToolDefinition[] {
  const ranked = available.map(tool => {
    const name = tool.name.toLowerCase()
    const description = tool.description.toLowerCase()
    const matches = terms.filter(term => name.includes(term) || description.includes(term))
    return { tool, count: matches.length, inName: matches.filter(term => name.includes(term)).length }
  })
  const complete = ranked.filter(item => item.count === terms.length)
  const matches = complete.length > 0 || !partial || terms.length < 2 ? complete
    : ranked.filter(item => item.count > 0).sort((a, b) => b.count - a.count || b.inName - a.inName)
  return matches.map(item => item.tool)
}

export function createToolRouter(ctx: Context, results: ToolResults) {
  const tools = ctx.tools
  const snapshots = new WeakMap<ToolSet, RouteSnapshot>()
  const disabled = new WeakSet<object>()
  const childFailures = new WeakMap<object, import('@deepseek-ai/dsh-tools').ToolExecutionFailure>()
  const pipeline = new ToolExecutionPipeline(ctx, {
    get(name, agent, toolSet) {
      return toolSet === undefined ? undefined : tools.get(name, agent, toolSet)
    },
  })
  const entry = defineTool({
    name: TOOL_ROUTER_NAME,
    description: 'Access the tools available to this task. `list` without a query shows the current step candidates with their argument names (`*` marks required); `list` with a query searches the full task tool scope, including tools not currently selected. `describe` reads a tool\'s full JSON Schema. Any tool in that scope can be called by name, including one outside the current candidates, so plugin- and skill-provided tools remain reachable. When something is missing, `request` states the capability you need and the next step re-evaluates the hidden tools and skills against it. Use read_result to page an earlier large result.',
    parameters: {
      operation: { type: 'string', enum: ['list', 'describe', 'call', 'read_result', 'request'], required: true },
      name: { type: 'string', description: 'Exact tool name for describe or call.' },
      args: { type: 'object', additionalProperties: true, description: 'Target tool arguments for call.' },
      need: { type: 'string', description: 'For request, what capability the task is missing and why.' },
      query: { type: 'string', description: 'For list, search the initial task tool pool by name or keywords.' },
      fallback: { type: 'boolean', description: 'Accepted for compatibility; any tool in the task pool is callable.' },
      result_ref: { type: 'integer', description: 'Session-local reference shown in a large result.' },
      offset: { type: 'integer', description: 'Start index for list, or character offset for read_result. Defaults to zero.' },
    },
    output: { schema: { type: 'array', items: { type: 'json' } }, render: (_args, value) => value as unknown as ContentBlock[] },
    async execute(args, exec) {
      const snapshot = exec.toolSet === undefined ? undefined : snapshots.get(exec.toolSet)
      const agent = exec.agent
      if (agent === undefined || snapshot === undefined) throw new ToolNotFoundError(TOOL_ROUTER_NAME)
      const { captured, pool, candidates, partialSearch } = snapshot
      const offset = args.offset ?? 0
      if (!Number.isSafeInteger(offset) || offset < 0) throw new ToolArgsError(['offset must be a nonnegative safe integer'])
      if (args.operation === 'read_result') {
        const page = args.result_ref === undefined ? undefined : readToolResult(results, agent, args.result_ref, offset)
        if (page === undefined) throw new ToolArgsError(['result_ref must identify an archived result in this session'])
        return [{ type: 'text', text: page }]
      }

      if (args.operation === 'list') {
        const available = declarationsOf(captured, agent).filter(tool =>
          pool.has(tool.name) && !direct(tool.name) && tools.get(tool.name, agent, captured) === tool)
        const terms = [...new Set(args.query?.slice(0, 200).trim().toLowerCase().split(/\s+/u).filter(Boolean))]
        const matches = terms.length === 0
          ? available.filter(tool => candidates?.has(tool.name) ?? true)
          : searchTools(available, terms, partialSearch)
        const items = matches.slice(offset, offset + PAGE_SIZE).map(tool => {
          const args = parameterHint(tool.parameters)
          return { name: tool.name, description: summarize(tool.description, 180), ...(args === '' ? {} : { args }) }
        })
        // With no query the model sees the candidates only. Tell it how many
        // more tools the task scope holds — plugins and loaded skills register
        // there too — so they can be found with a query instead of being lost.
        const more = terms.length === 0 ? available.length - matches.length : 0
        return [{
          type: 'text',
          text: JSON.stringify({
            tools: items,
            total: matches.length,
            ...(more > 0 ? { scope_total: available.length, hint: `The task scope has ${more} more tools; use list with a query to search them.` } : {}),
            next_offset: offset + PAGE_SIZE < matches.length ? offset + PAGE_SIZE : null,
          }),
        }]
      }

      if (args.operation === 'request') {
        const need = typeof args.need === 'string' ? args.need.trim() : ''
        if (need === '') throw new ToolArgsError(['need must describe the capability or information the task is missing'])
        // The request does not block this call. The next prepared step sees it
        // in the conversation and scores the hidden tools and skills against
        // the stated need, so the model can continue with what it has now.
        return [{
          type: 'text',
          text: JSON.stringify({
            requested: need.slice(0, 400),
            note: 'The next step re-evaluates tools and skills outside the current candidates against this request. Continue with the current capabilities if the request yields nothing new; do not repeat the same request.',
          }),
        }]
      }

      const name = args.name ?? ''
      const tool = pool.has(name) && !direct(name) ? tools.get(name, agent, captured) : undefined
      if (tool === undefined) throw new ToolNotFoundError(name)
      // Task-pool membership, not the current candidate list, is the capability
      // boundary. The candidates only shape what `list` shows by default; a
      // hidden pool tool the model still remembers must run instead of failing.
      if (args.operation === 'describe') {
        return [{ type: 'text', text: JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }) }]
      }

      const prepared = await pipeline.prepare({
        name: tool.name,
        arguments: args.args ?? {},
        callId: brandString<ToolCallId>(`deciloop-${randomUUID()}`),
        rootCallId: exec.rootCallId,
        parent: exec.token,
        agent,
        toolSet: captured,
        signal: exec.signal,
      })
      const result = await pipeline.complete(prepared.exec, prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared)
      for (const context of result.additionalContexts ?? []) exec.deferContext(context)
      if (result.isError) {
        childFailures.set(exec, result)
        const error = new HarnessError(result.error.message, result.error.info?.code ?? 'DECILOOP_TOOL_FAILED')
        error.name = result.error.info?.name ?? error.name
        throw error
      }
      if (result.concludesTurn) exec.concludeTurn()
      return result.content as unknown as JsonValue[]
    },
    projectContent(exec, result) {
      const failure = childFailures.get(exec)
      if (result.isError && failure !== undefined && result.error.message === failure.error.message) return failure.content
      return undefined
    },
    finalizeContent(exec, result) {
      if (exec.agent === undefined || result.isError || (exec.arguments as { operation?: string } | null)?.operation !== 'call') return undefined
      try {
        return compactToolResult(exec.agent, result.content)
      } catch {
        // If the full result cannot be retained, send the complete original.
        return undefined
      }
    },
  })

  ctx.effect(() => tools.register(entry), 'deciloop: tool router')

  function direct(name: string): boolean {
    return name === TOOL_ROUTER_NAME || PROTECTED_TOOLS.includes(name)
  }

  return {
    capture(set: ToolSet, agent: Agent, mode: 'off' | 'filter' | 'cache', budget?: { readonly needsSkillTool: boolean }, freshTurn = false, retryNative = false): { step: ToolSet; skipDecision: boolean } {
      if (freshTurn) disabled.delete(agent)
      const declarations = declarationsOf(set, agent)
      const present = hasTool(set, agent, TOOL_ROUTER_NAME)
      const withoutRouter = (skipDecision: boolean): { step: ToolSet; skipDecision: boolean } => ({
        step: present
          ? narrowToolSet(set, agent, new Set(declarations.filter(tool => tool.name !== TOOL_ROUTER_NAME).map(tool => tool.name)))
          : set,
        skipDecision,
      })
      if (mode === 'off' || disabled.has(agent)) return withoutRouter(true)
      if (!present) return { step: set, skipDecision: false }
      if (mode === 'filter') return withoutRouter(false)
      if (declarations.some(tool => tool.name === RUN_CODE_NAME)) return withoutRouter(false)
      if (budget !== undefined) {
        const header = agent.session.requestHeader()
        const cheap = (!budget.needsSkillTool || declarations.some(tool => tool.name === 'skill'))
          && declarations.filter(tool => !direct(tool.name)).reduce((size, tool) => size + schemaChars(tool), 0)
            <= NATIVE_SCHEMA_RATIO * schemaChars(entry)
        // Keep the established surface within one request series, including
        // archived result references on resume. A new human turn re-evaluates
        // the catalog: a failed or native first turn must not latch the whole
        // session out of decisions forever, while a cheap catalog still stays
        // native on its own merits.
        const useNative = header === undefined
          ? cheap
          : header.tools?.some(tool => tool.name === TOOL_ROUTER_NAME) ? false
            : freshTurn && retryNative ? cheap
              : true
        if (useNative) return withoutRouter(true)
      }
      return { step: set, skipDecision: false }
    },
    hasEntry(set: ToolSet, agent: Agent): boolean { return hasTool(set, agent, TOOL_ROUTER_NAME) },
    disable(agent: Agent): void { disabled.add(agent) },
    directNames(set: ToolSet, agent: Agent): ReadonlySet<string> {
      return new Set(declarationsOf(set, agent).filter(tool => direct(tool.name)).map(tool => tool.name))
    },
    bind(step: ToolSet, captured: ToolSet, pool: ReadonlySet<string>, candidates: ReadonlySet<string> | undefined, partialSearch: boolean): void {
      snapshots.set(step, { captured, pool, candidates, partialSearch })
    },
  }
}

export type ToolRouter = ReturnType<typeof createToolRouter>