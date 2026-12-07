/**
 * The DeciLoop patch over @deepseek-ai/dsh-agent-loop sources.
 *
 * The plugin vendors six upstream files because the package exports only its
 * root entry, and because the loop needs one seam upstream does not offer: a
 * policy consulted after the scoped tools are resolved and before the step is
 * assembled. Keeping the patch as text replacements makes the vendored tree
 * derived rather than hand-maintained: `npm run vendor` regenerates it from
 * the pinned package, and `npm run check` fails when it drifted.
 *
 * Rules for edits:
 * - `find` must occur exactly once in that upstream file;
 * - `replace` must be the only difference the vendored file carries;
 * - comment-only edits explain why the copy differs, so the delta stays legible.
 */

/** One exact text substitution over an upstream source file. */
/** @typedef {{ find: string, replace: string }} Edit */

export const VENDOR = {
  /** Package whose installed `src/` is the upstream for this vendor. */
  package: '@deepseek-ai/dsh-agent-loop',
  /** Pinned version; the installed package must match it before syncing. */
  version: '0.2.2-rc.5',
  /** Files copied verbatim plus the patched ones. */
  files: ['agent.ts', 'assistant-stream.ts', 'constants.ts', 'inbox.ts', 'index.ts', 'runtime-context.ts'],
  /** Files the patch edits; every other file must be byte-identical upstream. */
  /** @type {Readonly<Record<string, readonly Edit[]>>} */
  edits: {
    'agent.ts': [
      {
        find: ` * @module dsh-agent-loop/agent
 */`,
        replace: ` *
 * DeciLoop modification (this file is vendored from
 * @deepseek-ai/dsh-agent-loop 0.2.2-rc.5, MIT): the driver consults the
 * decision policy before assembling the surface and commits its audit when
 * the request is admitted.
 * @module deciloop/vendor/dsh-loop/agent
 */`,
      },
      {
        find: `import { AssistantStreamAttempt } from './assistant-stream.ts'
`,
        replace: `import { AssistantStreamAttempt } from './assistant-stream.ts'
import { captureDecisionTools, narrowToolSet, prepareDecisionStep, type StepPolicy } from '../../host/step-policy.ts'
`,
      },
      {
        find: `    selection: Readonly<ModelSelection>
    /** Admission shared by the step's declarations and dispatch; the turn disposes it after the step. */
    toolSet: ResolvedToolSet
  }`,
        replace: `    selection: Readonly<ModelSelection>
    /** Admission shared by the step's declarations and dispatch; the turn disposes it after the step. */
    toolSet: ResolvedToolSet
    policy?: StepPolicy
  }`,
      },
      {
        find: `    const toolSet = await this.loopCtx.tools.resolve({ agent: this, modelSelection: selection, signal })
    try {
      const assembly = await this.loopCtx.systemPrompt.assemble({ ...assembleContextFor(this, signal), modelSelection: selection, toolSet })
      signal.throwIfAborted()
      const decision = await this.dispatch.waterfall(
        'agent/pre-step', { messages: claimed, ...position, signal, modelSelection: selection },
        (): Promise<PreStepDecision> => {
          const sections = renderContextSections(assembly)
          const context = this.runtimeContext.project(sections)
          return Promise.resolve<PreStepDecision>({
            kind: 'enter',
            messages: context === undefined ? claimed : [...claimed, context],
          })
        },
      )
      signal.throwIfAborted()
      if (decision.kind === 'reject') {
        toolSet.dispose()
        return decision
      }
      return { ...decision, assembly, selection, toolSet }
    } catch (error: unknown) {
      toolSet.dispose()
      throw error
    }`,
        replace: `    const captured = await this.loopCtx.tools.resolve({ agent: this, modelSelection: selection, signal })
    try {
      // DeciLoop decides before the surface is assembled: a kept list shapes this
      // step's prompt, request, and batch alike.
      const capture = captureDecisionTools(captured, this, claimed)
      const policy = capture.skipDecision ? undefined : await prepareDecisionStep(this, claimed, position, signal, capture.step, selection)
      signal.throwIfAborted()
      const toolSet = narrowToolSet(capture.step, this, policy?.keep)
      const assembly = await this.loopCtx.systemPrompt.assemble({ ...assembleContextFor(this, signal), modelSelection: selection, toolSet })
      signal.throwIfAborted()
      const decision = await this.dispatch.waterfall(
        'agent/pre-step', { messages: claimed, ...position, signal, modelSelection: selection },
        (): Promise<PreStepDecision> => {
          const sections = renderContextSections(assembly)
          const context = policy?.suppressRuntimeContext === true ? undefined : this.runtimeContext.project(sections)
          return Promise.resolve<PreStepDecision>({
            kind: 'enter',
            messages: context === undefined ? claimed : [...claimed, context],
          })
        },
      )
      signal.throwIfAborted()
      if (decision.kind === 'reject') {
        toolSet.dispose()
        return decision
      }
      return {
        ...decision,
        ...policy === undefined ? {} : { policy },
        ...policy?.startsRequestSeries === true ? { startsRequestSeries: true } : {},
        assembly,
        selection,
        toolSet,
      }
    } catch (error: unknown) {
      captured.dispose()
      throw error
    }`,
      },
      {
        find: `      const sections = renderContextSections(currentContext)
      const context = this.runtimeContext.project(sections)
      signal.throwIfAborted()`,
        replace: `      const sections = renderContextSections(currentContext)
      // DeciLoop modification: a step with no decidable tool suppresses the
      // runtime snapshot, so sandbox/approval prose cannot tax a step that
      // cannot act.
      const context = decision.policy?.suppressRuntimeContext === true ? undefined : this.runtimeContext.project(sections)
      signal.throwIfAborted()`,
      },
      {
        find: `      if (context !== undefined && !contextAdmitted) {
        this.session.append('user/message', context, { surfaceOp: 'append' })
      }
      firstAttempt = false`,
        replace: `      if (context !== undefined && !contextAdmitted) {
        this.session.append('user/message', context, { surfaceOp: 'append' })
      }
      if (firstAttempt && decision.policy !== undefined) {
        for (const message of decision.policy.notes) {
          this.session.append('user/message', message, { surfaceOp: 'append' })
        }
        decision.policy.commit(decision.toolSet)
      }
      firstAttempt = false`,
      },
      {
        find: `    let firstAttempt = true
    while (true) {`,
        replace: `    let firstAttempt = true
    // DeciLoop modification: one immediate retry for a completion that carried
    // neither visible text nor a tool call. Upstream treats such a message as a
    // completed step, which silently ends the turn after one round.
    let emptyResponses = 0
    while (true) {`,
      },
      {
        find: `        const message = createAssistantMessage({
          content: live.blocks(),
          source: {
            provider: request.provider,
            model: request.model,
            ...live.replayState !== undefined ? { replayState: live.replayState } : {},
          },
        })
        live.settle(
          'assistant/message',
          () => this.session.append('assistant/message', {
            turn,
            step,
            message,
            ...live.usage === undefined ? {} : { usage: live.usage },
            stream: live.stream,
          }, { surfaceOp: 'append' }).seq,
        )
        if (finish.kind === 'max-tokens') return { kind: 'max-tokens' }

        const toolCalls = message.content.filter(block => block.type === 'tool-call')
        if (toolCalls.length === 0) return { kind: 'completed' }`,
        replace: `        const message = createAssistantMessage({
          content: live.blocks(),
          source: {
            provider: request.provider,
            model: request.model,
            ...live.replayState !== undefined ? { replayState: live.replayState } : {},
          },
        })
        const toolCalls = message.content.filter(block => block.type === 'tool-call')
        const visible = message.content.some(block => block.type === 'text' && block.text.trim() !== '')
        // DeciLoop modification: an empty completion is a failed attempt, not a
        // completed turn. Retry once without committing the empty message, then
        // surface the failure instead of silently stopping after one step.
        if (finish.kind !== 'max-tokens' && toolCalls.length === 0 && !visible) {
          live.abandon()
          if (emptyResponses++ === 0) continue
          throw new Error('the main model returned an empty response')
        }
        live.settle(
          'assistant/message',
          () => this.session.append('assistant/message', {
            turn,
            step,
            message,
            ...live.usage === undefined ? {} : { usage: live.usage },
            stream: live.stream,
          }, { surfaceOp: 'append' }).seq,
        )
        if (finish.kind === 'max-tokens') return { kind: 'max-tokens' }

        if (toolCalls.length === 0) return { kind: 'completed' }`,
      },
    ],
    'index.ts': [
      {
        find: `import { Context, FiberState, Service } from '@deepseek-ai/cordis'`,
        replace: `import { Context, Service } from '@deepseek-ai/cordis'
import type { FiberState } from '@deepseek-ai/cordis'`,
      },
      {
        find: `/** Fiber states that cannot own or serve a new lifecycle. */
const INACTIVE_STATES: ReadonlySet<FiberState> = new Set([
  FiberState.UNLOADING,
  FiberState.DISPOSED,
  FiberState.FAILED,
])`,
        replace: `/**
 * Fiber states that cannot own or serve a new lifecycle. Spelled as the
 * members' values — \`FiberState\` is an ambient const enum, which this
 * package's bundler does not inline.
 */
const INACTIVE_STATES: ReadonlySet<FiberState> = new Set([5, 4, 3])`,
      },
      {
        find: `declare module '@deepseek-ai/cordis' {
  interface Context {
    agentLoop: AgentLoop`,
        replace: `declare module '@deepseek-ai/cordis' {
  interface Context {
    // \`agentLoop\` itself stays declared by the official @deepseek-ai/dsh-agent-loop
    // types this package also carries, so the vendored service does not re-declare
    // it under its own nominal class type.`,
      },
    ],
  },
}