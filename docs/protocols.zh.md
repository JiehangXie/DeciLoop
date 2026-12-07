# 协议接入

DeciLoop 的决策端可以接四种后端：跟随主模型、System One 原生协议、Chat Completions、Responses。选哪个主要看手上有什么服务，以及愿不愿意额外部署一个决策模型。

如果不想多配一套地址和密钥，用默认的 `follow`。它直接走 Harness 的 LLM 服务，问当前选中的主模型，路由、端点、凭据、超时和重试都跟主模型一致。切换主模型后，下一次决策自动跟上。

如果本地或内网已经有一个 System One 服务，选 `systemone`。它用类型化协议，服务端直接返回每个选项的概率，不需要模型生成 JSON。请求体是 `{model, state, questions}`，响应是 `{answers, model?, usage?}`。默认地址是 `http://127.0.0.1:30000/v1/systemone`，默认模型是 `local-model`。

只有 Chat Completions 兼容网关时，选 `chat_completions`。插件会把问题和状态拼成一条 user 消息，system 消息放固定的 JSON 契约，模型返回的文本再按 System One 的格式解析。默认地址是 `http://127.0.0.1:30000/v1/chat/completions`。

服务支持 Responses 接口时，选 `responses`。请求走 `POST /v1/responses`，`input` 里放问题和状态，模型输出文本后同样按 JSON 解析。默认地址是 `http://127.0.0.1:30000/v1/responses`。

## 配置

插件设置页里，固定接口会显示地址、模型和密钥三个字段。地址和模型留空时用上面的默认值，输入框里显示的是当前生效值。密钥保存到凭据 `DECISION_API_KEY`，也可以直接在环境里设这个变量；两者都没有时，固定接口会保持空闲，不会拿空密钥去请求。本地服务如果不校验，填一个占位令牌即可。

`follow` 不需要单独的密钥，它用主模型自己的凭据。`decisionReasoning` 也只对 `follow` 生效，固定协议不会额外发推理参数。

## 请求长什么样

System One 的请求大致是这样：

```json
{
  "model": "local-model",
  "state": "用户要求把 README 里的安装步骤改短。",
  "questions": {
    "tool": {
      "type": "choice",
      "instructions": "下一步需要哪个工具？",
      "criteria": { "read": "读取文件", "edit": "修改文件" }
    }
  }
}
```

响应里每个问题都带 `answers`，choice 给 `choice` 和 `probabilities`，score 给 `score` 和 `probabilities`。插件只取这些字段，不要求模型额外输出解释。

Chat Completions 的请求会把上面的 `state` 和 `questions` 合成一条 user 消息：

```json
{
  "model": "local-model",
  "messages": [
    { "role": "system", "content": "你是决策模型……只输出一个 JSON 对象。" },
    { "role": "user", "content": "Questions:\n{...}\n\nContext:\n..." }
  ]
}
```

模型返回的 `choices[0].message.content` 应当是那个 JSON 对象。Responses 的请求把同样的内容放进 `input`，从 `output` 里取文本。两种兼容协议都会读 `usage` 里的 token 数，界面上的缓存命中率也来自这里。

## 超时和重试

每个固定接口自己发 HTTP 请求，所以保留自己的超时和退避。`timeoutMs` 是单次尝试的上限，`maxAttempts` 是最多请求几次，`maxConcurrent` 是所有 agent 共享的并发上限。服务返回 429 时，插件会读 `Retry-After`，在一段时间内跳过可选的步间决策。

## 本地起服务

如果只是想先跑通，可以在本机 30000 端口起一个兼容服务，然后按上面的默认地址配置。System One 服务需要实现 `POST /v1/systemone` 和 `GET /v1/models`；Chat Completions 和 Responses 服务按各自的请求体返回 JSON 即可。没有鉴权时，密钥随便填一个非空值。

接入过程中如果决策一直失败，先看会话页里的错误码：`AUTH` 是密钥问题，`TIMEOUT` 是服务没在时限内返回，`BAD_RESPONSE` 是返回的 JSON 不符合契约，`RATE_LIMITED` 是触发了限流。