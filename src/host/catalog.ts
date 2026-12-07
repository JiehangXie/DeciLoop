/**
 * What DeciLoop can decide about: the tools an agent can see, the MCP servers
 * behind them, and the skills it may load.
 *
 * Tools are read through the agent's own scope, so the catalog is exactly what
 * the model would see without DeciLoop. MCP tools carry no marker beyond their
 * name, so a tool belongs to a server when its name starts with that server's
 * `mcp__<server>__` prefix.
 * @module deciloop/host/catalog
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/** One visible tool. */
export interface ToolEntry {
  readonly name: string;
  readonly description: string;
  /** MCP server that serves the tool; absent for harness tools. */
  readonly server?: string;
  /** The on-demand loader tool of an MCP server. */
  readonly loader?: true;
}

/** One MCP server. */
export interface ServerEntry {
  readonly name: string;
  /** Tools registered for the agent; empty while the server is on demand. */
  readonly toolNames: readonly string[];
  /** Whether the model loads the server's tools by name instead of seeing them. */
  readonly onDemand: boolean;
  /** Connection state as the MCP manager reports it, or `unknown` without a manager. */
  readonly state: string;
}

/** One skill the model may load. */
export interface SkillEntry {
  readonly name: string;
  readonly description: string;
}

/** Everything a decision can choose from. */
export interface Catalog {
  readonly tools: readonly ToolEntry[];
  readonly servers: readonly ServerEntry[];
  readonly skills: readonly SkillEntry[];
}

/** The part of the MCP manager DeciLoop reads. */
interface McpManagerLike {
  list(): readonly { readonly name: string; readonly status: { readonly state: string } }[];
}

/** The part of the skill registry DeciLoop reads. */
interface SkillsLike {
  snapshot(options: { cwd?: string; signal?: AbortSignal; scope?: unknown }): Promise<{
    readonly skills: readonly {
      readonly name: string;
      readonly description: string;
      readonly invocation: { readonly modelInvocable: boolean };
    }[];
  }>;
}

/** The part of the working-directory service DeciLoop reads. */
interface WorkingDirectoryLike {
  ensure(agent: Agent, signal?: AbortSignal): Promise<string>;
}

/** Raw name of the on-demand loader tool inside a server's namespace. */
const LOADER_RAW_NAME = 'load_tools'

/** Collapse whitespace and cut to a length, marking the cut. */
export function summarize(text: string, maxChars: number): string {
  // The first paragraph is the summary; what follows is usually detail and examples.
  const paragraph = text.split(/\n\s*\n/u, 1)[0] ?? '';
  const collapsed = paragraph.replace(/\s+/gu, ' ').trim();
  return collapsed.length <= maxChars ? collapsed : `${collapsed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/** Read an optional service without waiting for it. */
function optional<T>(ctx: Context, name: string): T | undefined {
  try {
    return ctx.get(name) as T | undefined;
  } catch {
    return undefined;
  }
}

/** Group visible tools by the MCP server whose name prefix they carry. */
function serverOf(name: string, serverNames: readonly string[]): string | undefined {
  let longest: string | undefined;
  for (const server of serverNames) {
    if (name.startsWith(`mcp__${server}__`) && (longest === undefined || server.length > longest.length)) longest = server;
  }
  if (longest !== undefined) return longest;
  // Without a manager, the conventional shape still tells the server name.
  return /^mcp__[A-Za-z0-9_-]+?__/.test(name) ? name.slice('mcp__'.length).split('__', 1)[0] : undefined;
}

/**
 * Read everything the agent can currently choose from.
 * @param ctx - plugin context, used to reach the optional MCP and skill services.
 * @param agent - the agent whose scope decides visibility.
 * @param declarations - the actual captured step declarations.
 * @param signal - cancels the skill lookup.
 * @param includeSkills - whether this decision can preload a skill.
 * @returns the catalog; skills are empty when no skill registry is mounted or the lookup fails.
 */
export async function readCatalog(
  ctx: Context, agent: Agent, declarations: readonly ToolDefinition[], signal: AbortSignal, includeSkills = true,
): Promise<Catalog> {
  const manager = optional<McpManagerLike>(ctx, 'mcpManager');
  let views: readonly { readonly name: string; readonly status: { readonly state: string } }[] = []
  try {
    views = manager?.list() ?? []
  } catch {
    views = [];
  }
  const serverNames = views.map(view => view.name)
  const tools: ToolEntry[] = declarations.map(definition => {
    const server = serverOf(definition.name, serverNames)
    if (server === undefined) return { name: definition.name, description: definition.description }
    return {
      name: definition.name,
      description: definition.description,
      server,
      ...(definition.name === `mcp__${server}__${LOADER_RAW_NAME}` ? { loader: true as const } : {}),
    }
  })
  const seen = new Set<string>()
  const servers: ServerEntry[] = []
  const addServer = (name: string): void => {
    if (seen.has(name)) return
    seen.add(name)
    const own = tools.filter(tool => tool.server === name)
    const onDemand = own.some(tool => tool.loader === true) && own.every(tool => tool.loader === true)
    servers.push({
      name,
      toolNames: own.filter(tool => tool.loader !== true).map(tool => tool.name),
      onDemand,
      state: views.find(view => view.name === name)?.status.state ?? (onDemand ? 'on-demand' : 'unknown'),
    })
  }
  for (const tool of tools) if (tool.server !== undefined) addServer(tool.server)
  // A server the manager knows but whose tools are not visible is still a candidate to steer toward.
  for (const view of views) addServer(view.name)
  let skills: SkillEntry[] = []
  const registry = includeSkills ? optional<SkillsLike>(ctx, 'skills') : undefined
  if (registry !== undefined) {
    try {
      const directory = optional<WorkingDirectoryLike>(ctx, 'workingDirectory')
      const cwd = await directory?.ensure(agent, signal)
      const snapshot = await registry.snapshot({ cwd, signal, scope: agent })
      skills = snapshot.skills
        .filter(skill => skill.invocation.modelInvocable)
        .map(skill => ({ name: skill.name, description: skill.description }))
    } catch (error: unknown) {
      if (signal.aborted) throw error
      skills = [];
    }
  }
  return { tools, servers, skills }
}
