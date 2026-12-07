# Third-party notices

DeciLoop's browser half bundles none of its dependencies: `dist/client.js`
contains only this package's own code. Everything else is an npm dependency
declared in `package.json`, each under its own license:

| Package | Role | License |
| --- | --- | --- |
| `@deepseek-ai/cordis`, `@deepseek-ai/dsh-*` | The Harness services this plugin plugs into; resolved from the running installation | MIT |
| `@deepseek-ai/schemastery` | The configuration schema | MIT |
| `zod` | Schemas of the records and of the published view | MIT |
| `react`, `react-dom` | Development only: type-checks and tests of the browser half; at run time React comes from the page | MIT |

## Vendored code

`src/vendor/dsh-loop/` is the stock agent loop of
[`@deepseek-ai/dsh-agent-loop`][1] 0.2.2-rc.5 (MIT), copied from
`packages/core/agent-loop/src` of the same repository and modified in two
files: `agent.ts` consults DeciLoop's decision policy in `preStep` (before the
step's surface is assembled), narrows the step's admitted `ResolvedToolSet` to
the decided names, suppresses the runtime snapshot when no decidable tool
remains, and retries an empty completion once; `index.ts` spells the ambient
`FiberState` const-enum members as literals, because this package's bundler
does not inline them, and leaves the `Context.agentLoop` declaration to the
official package's types instead of re-declaring it under the vendored class.
The bundled `dist/index.js` carries these files; their license is
`src/vendor/dsh-loop/LICENSE`.

The visual design follows the look of the Harness's own views and copies no
assets from them. The icon is original to this package.

[1]: https://github.com/deepseek-ai/deepseek-harness
