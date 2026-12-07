# DeciLoop

DeciLoop 是 DeepSeek Harness 的 System One 决策插件。它把“这一步该用哪些工具、要不要加载技能、MCP 服务选哪个”从主模型手里拿出来，交给一个更小的决策模型。主模型只负责推理、生成和工具调用，执行、审批、取消、恢复、压缩与回放仍由 Harness 负责。

DeciLoop 的起点很具体：工具表太长了。插件一多，主模型每次请求都要背上几十条用不上的工具声明，既费 token，也分散注意力。DeciLoop 保留一张固定的小入口，长尾工具按需发现，候选在步骤边界更新。

## 工作方式

默认的 `tools.surface: cache` 会在原生工具注册表上固定声明 `deciloop_tools` 和当前作用域允许的核心工具。长尾工具不进入前置声明，模型可以搜索、读取参数，也可以按名直接调用。候选保存在 Harness 的步骤快照里，主模型的前置声明和系统提示不会因为候选变化而抖动。

新任务的第一步由决策模型选出候选和技能。之后只有在出现新的工具结果时，才针对“下一步是否调用工具”做一次 focus 决策，同样的证据不会重复问。模型如果觉得能力不够，可以用 `request` 说明缺口，下一步只重新评估仍然隐藏的工具和技能。

路由入口除了 `request`，还有四个操作：`list` 搜索任务作用域，`describe` 读取完整 JSON Schema，`call` 调用工具，`read_result` 分页读取较早的大结果。作用域内的工具都可以按名直接调用，实际执行仍走 Harness 的执行管线，审批、守卫、取消和延迟上下文都继承原有行为。

决策端拿到的是裁剪后的状态，包括任务、最近的真实工具调用和结果。任务文本、会话内容和工具结果只作为判断依据，不会被当成决策模型的指令。决策记录写入会话审计，不进入任何模型请求。

不提供固定入口的注册表沿用 Harness 的工具更新能力，PTC 的 `run_code` 保持原生行为。`tools.surface: filter` 则回到逐回合裁剪声明，代价是前缀复用变差。

固定入口产生的成功纯文本结果超过 6,000 字符时，首次入模只保留首尾。完整文本保存在会话中，之后可以用 `read_result` 分页读取，恢复会话后同样可读。

## 安装

在 DSH 网页端打开 **Plugins > Add plugin**，填入本仓库的本地路径，重启对应的 profile。命令行也可以：

```sh
pnpm dsh plugin --profile <name> add <本仓库路径>
```

要启动网页端，profile 里需要有 `@deepseek-ai/dsh-web-app` bundle。

DeciLoop 的 bundle 会替换 AgentLoop。如果 profile 里已经有针对原 `agent-loop` 行的配置覆写，需要改成 DeciLoop 对应的行。本包以 DeepSeek Harness `0.2.2-rc.5` 为基准，`engines.dsh` 和 peer 依赖都固定在这个版本。

## 决策端点

在插件设置里选接口类型。固定接口的地址和模型留空时会用默认值，输入框里显示的是当前生效值；已经保存的 API Key 用 `*` 表示。选「跟随模型」时，地址、模型和密钥三个表单会隐藏。

`follow` 是默认选项。它通过 Harness 的 LLM 服务，用当前选中的主模型完成决策，复用主模型的 provider 路由、端点、凭据、wire 协议、超时和重试策略，不需要单独配 `DECISION_API_KEY`。切换主模型后，下一次决策会立即跟上。

| 接口 | 默认端点 | 默认模型 |
| --- | --- | --- |
| `follow` | 主模型路由 | 主模型（`provider/model`） |
| `systemone` | `http://127.0.0.1:30000/v1/systemone` | `local-model` |
| `chat_completions` | `http://127.0.0.1:30000/v1/chat/completions` | `local-model` |
| `responses` | `http://127.0.0.1:30000/v1/responses` | `local-model` |

System One 原生接口使用类型化协议，可以指向本地或自托管的兼容服务。固定接口读取 `apiKey`，为空时读取 `DECISION_API_KEY` 引用的凭据；没有配置密钥时，这个接口会保持空闲。本地无鉴权服务可以用占位令牌。

## 策略配置

配置页里的字段保存后立即生效。`enabled`、`followPolicy` 和 `state` 预算在插件挂载时从 profile 读取，`decisionReasoning` 由 profile 控制，不在设置页暴露。

`follow` 会复制主模型的路由、模型、凭据和协议，默认关掉 thinking，用更低的延迟给出候选；主模型自己的过程推理不受影响。`decisionReasoning` 只作用于决策请求。

| 配置 | 默认 | 行为 |
| --- | --- | --- |
| `enabled` | `true` | 运行决策。关闭时仍可回放历史记录。 |
| `mode` | `adaptive` | 常规策略遇到新工具证据时更新候选。`turn` 保留首步和显式请求的决策。 |
| `followPolicy` | `budgeted` | `follow` 与 `cache` 组合下按声明规模选择原生工具表或固定入口。`always` 沿用 `mode`。 |
| `decisionReasoning` | `"off"` | 决策请求的推理级别；路由未声明该级别时自动省略。 |
| `followDecisionReasoning` | 已弃用 | `decisionReasoning` 的旧别名，仅在 `decisionReasoning` 为空时读取。 |
| `tools.surface` | `cache` | 原生注册表支持固定入口，其他注册表兼容 Harness 的工具更新能力。`filter` 强制裁剪声明。 |
| `tools.keepAt` / `tools.revealAt` | 0.4 / 0.35 | 首步保留和步间放行阈值。 |
| `tools.maxQuestions` | 48 | 每次请求中工具和逐项 MCP 评分的问题预算。 |
| `skills.enabled` / `minProbability` / `maxCandidates` | true / 0.5 / 40 | 技能预加载及其候选预算。 |
| `mcp.enabled` / `minProbability` | true / 0.2 | MCP 路由及最低保留概率。 |
| `askRisk` | true | 在已触发的首步决策中加入风险问题，评分供审计查看。 |
| `timeoutMs` / `maxAttempts` / `maxConcurrent` | 20000 / 3 / 4 | 每次尝试的时限、重试总次数上限及插件共享并发上限。 |
| `state.*` | 见配置模式 | 限制任务、消息、描述及序列化状态大小。 |

会话页会显示实际工具表、概率、技能与 MCP 决策、耗时和用量。决策服务返回 429 后，插件会在一段时间内跳过可选的步间决策。

## 开发

```sh
npm run build
npm run check
npm test
npm run test:live
```

集成测试跑的是真实 Harness 循环，覆盖三种工具路由、会话恢复和取消；在线协议测试读取环境变量里的决策服务配置。`src/vendor/dsh-loop/README.md` 记着同步上游的步骤，`scripts/vendor.patch.mjs` 是唯一的补丁来源，`npm run vendor` 会从已安装的 `@deepseek-ai/dsh-agent-loop` 重新生成副本。
