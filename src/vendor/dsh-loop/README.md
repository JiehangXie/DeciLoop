# Upstream loop

MIT-licensed DeepSeek Harness loop, vendored at version `0.2.2-rc.5`,
copied from `packages/core/agent-loop/src` at
[`9c2670d3bc`](https://github.com/deepseek-ai/deepseek-harness/tree/9c2670d3bce5275e0d1610272958121af87787bb/packages/core/agent-loop/src).
The adjacent LICENSE is the
upstream copyright and license notice.

## Why this copy exists

The upstream package exports only its root entry, so the loop's internal
modules cannot be imported individually; and every request is assembled from
the session log *after* the scoped tools are captured, which upstream offers
no plugin seam for. DeciLoop needs one decision exactly there — which of the
captured tools this step declares — so it ships the loop with a single,
narrow patch instead of re-implementing it.

## The patch

The patch is declared, not hand-maintained: [`scripts/vendor.patch.mjs`](../../scripts/vendor.patch.mjs)
holds the ten text substitutions, split between `agent.ts` and `index.ts`.
Everything else must stay byte-identical to the installed
`@deepseek-ai/dsh-agent-loop` package.

| File | Change |
| --- | --- |
| `agent.ts` | Resolve the step's scoped tools, consult `prepareDecisionStep` before assembly, narrow the admitted `ResolvedToolSet` to the decided names, suppress the runtime snapshot when no decidable tool remains, and retry an empty completion once. On the first prepared attempt, append the skill and guidance notes, bind the private router snapshot, and commit the audit. |
| `index.ts` | Keep the official `Context.agentLoop` declaration instead of re-declaring it under this copy's nominal class; spell the non-inlined `FiberState` const-enum members as values. |

Lifecycle, inbox claims and recovery, cancellation, assistant streaming,
header reconstruction, and tool scheduling use the upstream implementations
unchanged. The request itself is still built by the stock `buildRequest`, so
the main model's request prefix — and therefore its DeepSeek prefix-cache
reuse — is exactly what upstream produces: history is append-only, tool
declaration changes are expressed through the loop's existing `toolUpdate`
capabilities, and plugin notes are appended after the previous surface.

## Commands

```sh
npm run vendor    # regenerate src/vendor/dsh-loop from the installed package
npm run check     # tsc plus a byte-for-byte vendor drift check
npm test          # behavior: first-step filtering, request-prefix cache tests
```

To move to a new upstream pin, bump `version` and the package's
`devDependencies`, run `npm run vendor`, and review the resulting diff — the
check fails when the installed version and the pin disagree.
