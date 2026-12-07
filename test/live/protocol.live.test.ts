/**
 * Live checks against the real decision endpoint. Skipped unless `DECISION_API_KEY` is set.
 * Send three requests in total.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_ENDPOINT, DEFAULT_MODEL, DecisionError, SystemOneClient, type SystemOneRequest } from '../../src/protocol/index.ts'

const apiKey = process.env.DECISION_API_KEY ?? ''
const endpoint = process.env.DECISION_ENDPOINT ?? DEFAULT_ENDPOINT
const model = process.env.DECISION_MODEL ?? DEFAULT_MODEL
const options = { skip: apiKey === '' ? 'DECISION_API_KEY is not set' : false };

const REQUEST: SystemOneRequest = {
  state: 'The user asked to fix a failing unit test in the orders module and rerun the suite.',
  questions: {
    tool: { type: 'choice', instructions: 'Which tool does the agent need next?', criteria: { read_file: 'Read a file', bash: 'Run a shell command', web_search: 'Search the web' } },
    risky: { type: 'noul', instructions: 'Does the request ask for a destructive action?' },
    breadth: { type: 'score', instructions: 'How broad is the work the request needs?', criteria: ['one trivial action', 'one focused change', 'several files', 'a whole subsystem', 'open-ended'] },
  },
}

test('live: a three-type request answers on the real endpoint', options, async () => {
  const client = new SystemOneClient({ endpoint, model, apiKey })
  const result = await client.decide(REQUEST)
  assert.equal(result.model, model)
  assert.equal(result.attempts, 1)
  const tool = result.answers.tool!
  assert.ok(tool.type === 'choice')
  assert.ok(['read_file', 'bash', 'web_search'].includes(tool.choice))
  assert.equal(tool.confidenceSource, 'service')
  const risky = result.answers.risky!
  assert.ok(risky.type === 'noul')
  assert.equal(risky.confidenceSource, 'derived')
  const breadth = result.answers.breadth!
  assert.ok(breadth.type === 'score')
  assert.equal(breadth.levels.length, 5)
  assert.ok(breadth.score >= 0 && breadth.score <= 4)
  assert.ok((result.usage?.input_tokens ?? 0) > 0)
})

test('live: an oversized state is refused locally, without a request', options, async () => {
  const client = new SystemOneClient({ endpoint, model, apiKey })
  const error = await client.decide({ state: 'x'.repeat(200_000), questions: REQUEST.questions }).catch((error: unknown) => error)
  assert.ok(error instanceof DecisionError)
  assert.equal(error.code, 'INVALID_REQUEST')
  assert.equal(error.serviceCode, 'state_too_long')
})

test('live: probe lists the configured model', options, async () => {
  const result = await new SystemOneClient({ endpoint, model, apiKey }).probe()
  assert.ok(result.ok, result.ok ? '' : result.error.message)
  assert.ok(result.models.includes(model), `models: ${result.models.join(', ')}`)
})
