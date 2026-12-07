/**
 * Checks the decision-model configuration without an agent: reads the key,
 * lists the models the endpoint serves, and sends one small decision.
 * Run with `npm run doctor`.
 */
import { DEFAULT_ENDPOINT, DEFAULT_MODEL, SystemOneClient, isDecisionError } from '../src/protocol/index.ts'

const endpoint = process.env.DECISION_ENDPOINT || DEFAULT_ENDPOINT
const model = process.env.DECISION_MODEL || DEFAULT_MODEL
const apiKeyEnv = process.env.DECISION_API_KEY_ENV || 'DECISION_API_KEY'
const apiKey = process.env[apiKeyEnv] || ''

const ms = (value: number): string => `${Math.round(value)} ms`

console.log(`endpoint  ${endpoint}`)
console.log(`model     ${model}`)
console.log(`key       ${apiKey === '' ? `missing (${apiKeyEnv} is not set)` : `set (${apiKey.length} characters)`}`)

if (apiKey === '') {
  console.error(`\nSet ${apiKeyEnv} to the decision model API key, then run again.`)
  process.exit(1)
}

const client = new SystemOneClient({ endpoint, model, apiKey, apiKeyEnv })
const probe = await client.probe()
if (!probe.ok) {
  console.error(`\nprobe failed: ${probe.error.message}`)
  process.exitCode = 1
} else {
  console.log(`\nprobe     ok in ${ms(probe.elapsedMs)}; served models:`)
  for (const id of probe.models) console.log(`  - ${id}`)
  if (!probe.models.includes(model)) {
    console.error(`\nthe configured model "${model}" is not in that list`)
    process.exitCode = 1
  }
}

try {
  const result = await client.decide({
    state: 'The user said hello.',
    questions: { reply: { type: 'noul', instructions: 'Is a greeting an adequate reply?' } },
  })
  console.log(`\ndecision  ok in ${ms(result.elapsedMs)}; ${result.usage?.input_tokens ?? '?'} input tokens; request ${result.requestId ?? '-'}`)
  console.log(`          answer: ${JSON.stringify(result.answers.reply)}`)
} catch (error: unknown) {
  const detail = isDecisionError(error) ? `${error.code}${error.serviceCode === undefined ? '' : ` (${error.serviceCode})`}: ${error.message}` : String(error)
  console.error(`\ndecision failed: ${detail}`)
  process.exitCode = 1
}
